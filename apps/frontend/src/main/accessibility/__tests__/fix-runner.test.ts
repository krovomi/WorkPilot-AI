// @vitest-environment node
/**
 * The accessibility fixer process: the runner it starts with the fix list,
 * what it reads back from its output, how it fails, and the list file it
 * leaves nowhere. The process is a fake child.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	packaged: false,
	envError: null as Error | null,
	spawned: [] as Array<{ exe: string; args: string[]; options: { cwd: string; env: unknown }; fixes: unknown }>,
	child: null as unknown,
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return world.packaged;
		},
		getAppPath: () => path.join(path.sep, "app", "frontend"),
	},
}));
vi.mock("../../app-language", () => ({ getAppLanguage: () => "en" }));
vi.mock("../../generated-review/review-run", () => ({ openReviewRun: vi.fn() }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "python3" }));
vi.mock("../../utils/python-runner-env", () => ({
	pythonRunnerEnv: async () => {
		if (world.envError) throw world.envError;
		return { RUNNER: "1" };
	},
}));
vi.mock("node:child_process", async () => {
	const { EventEmitter } = await vi.importActual<typeof import("node:events")>("node:events");
	const fs = await vi.importActual<typeof import("node:fs")>("node:fs");
	return {
		spawn: (exe: string, args: string[], options: { cwd: string; env: unknown }) => {
			const list = args[args.indexOf("--fix") + 1];
			world.spawned.push({ exe, args, options, fixes: JSON.parse(fs.readFileSync(list, "utf-8")) });
			const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() });
			world.child = child;
			return child;
		},
	};
});

import { openReviewRun } from "../../generated-review/review-run";
import { fixOnReviewCard, readFixRequest, runFixer } from "../fix-run";

type Child = { stdout: NodeJS.EventEmitter; stderr: NodeJS.EventEmitter; kill: ReturnType<typeof vi.fn>; emit(e: string, ...a: unknown[]): boolean };
const child = () => world.child as Child;

/** The fixer's time limit (fix-run.ts). */
const RUN_TIMEOUT_MS = 5 * 60_000;

const REQUEST = { projectPath: "/p", fixIds: ["img-alt:src/App.tsx:4:1"], pageLang: "fr", aiAlt: false };
const OUTPUT = { applied: [{ fixId: "img-alt:src/App.tsx:4:1", ruleId: "img-alt", file: "src/App.tsx", line: 4, attribute: "alt", value: "" }], missing: [], aiAlt: 0 };

beforeEach(() => {
	world.packaged = false;
	world.envError = null;
	world.spawned = [];
	world.child = null;
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

async function started(): Promise<void> {
	await vi.waitFor(() => expect(world.spawned).toHaveLength(1));
}

describe("runFixer", () => {
	it("runs the accessibility runner on the worktree with the fix list, and reads what it made", async () => {
		const run = runFixer("/worktrees/003", { ...REQUEST, aiAlt: true });
		await started();
		const backend = path.resolve(path.sep, "app", "backend");
		const { exe, args, options, fixes } = world.spawned[0];
		expect(exe).toBe("python3");
		expect(args).toEqual([
			path.resolve(backend, "runners", "accessibility_runner.py"),
			"--project-path",
			"/worktrees/003",
			"--fix",
			expect.stringMatching(/fixes\.json$/),
			"--page-lang",
			"fr",
			"--ai-alt",
		]);
		expect(options).toEqual({ cwd: backend, env: { RUNNER: "1" } });
		expect(fixes).toEqual(REQUEST.fixIds);

		child().stderr.emit("data", Buffer.from("scanning"));
		child().stdout.emit("data", Buffer.from(`noise\n  A11Y_FIX:${JSON.stringify(OUTPUT)}  \n`));
		child().emit("close", 0);
		expect(await run).toEqual(OUTPUT);
		expect(existsSync(args[4])).toBe(false);
		expect(console.error).toHaveBeenCalledWith("[Accessibility fix]", "scanning");
	});

	it("runs the packaged backend without the AI alternative texts", async () => {
		world.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: path.join(path.sep, "res"), configurable: true });
		const run = runFixer("/w", REQUEST);
		await started();
		expect(world.spawned[0].options.cwd).toBe(path.resolve(path.sep, "res", "backend"));
		expect(world.spawned[0].args).not.toContain("--ai-alt");
		child().stdout.emit("data", Buffer.from(`A11Y_FIX:${JSON.stringify(OUTPUT)}\n`));
		child().emit("close", 0);
		await expect(run).resolves.toEqual(OUTPUT);
	});

	it("names the runner's own error", async () => {
		const run = runFixer("/w", REQUEST);
		await started();
		child().stdout.emit("data", Buffer.from("A11Y_ERROR:No such project\n"));
		child().emit("close", 1);
		await expect(run).rejects.toThrow("No such project");
	});

	it("names the exit code when the runner says nothing", async () => {
		const run = runFixer("/w", REQUEST);
		await started();
		child().emit("close", 0);
		await expect(run).rejects.toThrow("accessibility fixer exited with code 0");
	});

	it("fails on an answer that is not JSON", async () => {
		const run = runFixer("/w", REQUEST);
		await started();
		child().stdout.emit("data", Buffer.from("A11Y_FIX:{oops\n"));
		child().emit("close", 0);
		await expect(run).rejects.toThrow(SyntaxError);
	});

	it("stops a runner that does not finish in time", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const run = runFixer("/w", REQUEST);
			await started();
			await vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS);
			expect(child().kill).toHaveBeenCalledWith("SIGTERM");
			child().emit("close", null);
			await expect(run).rejects.toThrow("accessibility fixer exited with code null");
		} finally {
			vi.useRealTimers();
		}
	});

	it("fails when the process cannot start, and when its environment cannot be built", async () => {
		const run = runFixer("/w", REQUEST);
		await started();
		const list = world.spawned[0].args[4];
		child().emit("error", new Error("ENOENT"));
		await expect(run).rejects.toThrow("ENOENT");
		expect(existsSync(list)).toBe(false);

		world.envError = new Error("no backend");
		await expect(runFixer("/w", REQUEST)).rejects.toThrow("no backend");
		expect(world.spawned).toHaveLength(1);
	});
});

describe("readFixRequest", () => {
	it("refuses what is not an object", () => {
		expect(readFixRequest(null)).toBeNull();
		expect(readFixRequest("fix everything")).toBeNull();
	});
});

describe("fixOnReviewCard", () => {
	it("passes on the fixer's failure even when the card cannot be taken away", async () => {
		const run = {
			root: "/w",
			finish: vi.fn(),
			abandon: vi.fn().mockRejectedValue(new Error("locked")),
		};
		await expect(
			fixOnReviewCard(REQUEST, async () => run as never, async () => {
				throw new Error("fixer crashed");
			}),
		).rejects.toThrow("fixer crashed");
		expect(run.abandon).toHaveBeenCalledOnce();
		expect(run.finish).not.toHaveBeenCalled();
	});

	it("opens its review card on the project by default", async () => {
		const run = { root: "/w", finish: vi.fn().mockResolvedValue({ committed: false }), abandon: vi.fn() };
		vi.mocked(openReviewRun).mockResolvedValue(run as never);
		await fixOnReviewCard(REQUEST, undefined, async () => ({ applied: [], missing: [], aiAlt: 0 }));
		expect(openReviewRun).toHaveBeenCalledWith("/p", "accessibility", "1 WCAG fix");
	});

	it("reads a malformed fixer answer as nothing fixed", async () => {
		const run = { root: "/w", finish: vi.fn(), abandon: vi.fn().mockResolvedValue(undefined) };
		expect(await fixOnReviewCard(REQUEST, async () => run as never, async () => ({ applied: null, missing: "x" }) as never)).toEqual({
			applied: [],
			missing: [],
			review: null,
			aiAlt: 0,
		});
	});

	it("leaves no review when the commit did not happen, and counts no AI text when none is said", async () => {
		const run = {
			root: "/w",
			finish: vi.fn().mockResolvedValue({ committed: false }),
			abandon: vi.fn(),
		};
		const outcome = await fixOnReviewCard(REQUEST, async () => run as never, async () => ({ applied: OUTPUT.applied, missing: [] }) as never);
		expect(outcome).toEqual({ applied: OUTPUT.applied, missing: [], review: null, aiAlt: 0 });
		expect(run.finish).toHaveBeenCalledWith({
			message: "fix(a11y): 1 WCAG fix (img-alt)",
			summary: "1 accessibility fix from the Accessibility page.",
		});
	});
});
