// @vitest-environment node
/**
 * The documentation drift fixer process: the runner it starts with the fix
 * list, what it reads back from its output, how it fails, and the list file
 * it leaves nowhere. The process is a fake child.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	packaged: false,
	envError: null as Error | null,
	spawned: [] as Array<{ exe: string; args: string[]; options: { cwd: string; env: unknown }; fixes: unknown }>,
	child: null as unknown,
	language: "fr",
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return world.packaged;
		},
		getAppPath: () => path.join(path.sep, "app", "frontend"),
	},
}));
vi.mock("../../app-language", () => ({ getAppLanguage: () => world.language }));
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
import { fixOnReviewCard, runFixer } from "../fix-run";

type Child = {
	stdout: NodeJS.EventEmitter;
	stderr: NodeJS.EventEmitter;
	kill: ReturnType<typeof vi.fn>;
	emit(e: string, ...a: unknown[]): boolean;
};
const child = () => world.child as Child;

/** The fixer's time limit (fix-run.ts). */
const RUN_TIMEOUT_MS = 5 * 60_000;
const FIX_IDS = ["rename:src/a.ts:3:old:new"];
const OUTPUT = { applied: [{ fixId: FIX_IDS[0], kind: "rename", file: "src/a.ts", line: 3 }], missing: [] as string[] };

beforeEach(() => {
	world.packaged = false;
	world.envError = null;
	world.spawned = [];
	world.child = null;
	world.language = "fr";
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

async function started(): Promise<void> {
	await vi.waitFor(() => expect(world.spawned).toHaveLength(1));
}

describe("runFixer", () => {
	it("runs the drift runner on the worktree with the fix list, and reads what it made", async () => {
		const run = runFixer("/worktrees/007", FIX_IDS);
		await started();
		const backend = path.resolve(path.sep, "app", "backend");
		const { exe, args, options, fixes } = world.spawned[0];
		expect(exe).toBe("python3");
		expect(args).toEqual([
			path.resolve(backend, "runners", "doc_drift_runner.py"),
			"--project-path",
			"/worktrees/007",
			"--fix",
			expect.stringMatching(/fixes\.json$/),
		]);
		expect(options).toEqual({ cwd: backend, env: { RUNNER: "1" } });
		expect(fixes).toEqual(FIX_IDS);

		child().stderr.emit("data", Buffer.from("reading"));
		child().stdout.emit("data", Buffer.from(`noise\n  DOC_DRIFT_FIX:${JSON.stringify(OUTPUT)}  \n`));
		child().emit("close", 0);
		expect(await run).toEqual(OUTPUT);
		expect(existsSync(args[4])).toBe(false);
		expect(console.error).toHaveBeenCalledWith("[DocDrift fix]", "reading");
	});

	it("runs the packaged backend", async () => {
		world.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: path.join(path.sep, "res"), configurable: true });
		const run = runFixer("/w", FIX_IDS);
		await started();
		expect(world.spawned[0].options.cwd).toBe(path.resolve(path.sep, "res", "backend"));
		child().stdout.emit("data", Buffer.from(`DOC_DRIFT_FIX:${JSON.stringify(OUTPUT)}\n`));
		child().emit("close", 0);
		await expect(run).resolves.toEqual(OUTPUT);
	});

	it("names the runner's own error, or the exit code when it says nothing", async () => {
		let run = runFixer("/w", FIX_IDS);
		await started();
		child().stdout.emit("data", Buffer.from("DOC_DRIFT_ERROR:Not a git repository\n"));
		child().emit("close", 1);
		await expect(run).rejects.toThrow("Not a git repository");

		world.spawned = [];
		run = runFixer("/w", FIX_IDS);
		await started();
		child().emit("close", 0);
		await expect(run).rejects.toThrow("doc drift fixer exited with code 0");
	});

	it("fails on an answer that is not JSON", async () => {
		const run = runFixer("/w", FIX_IDS);
		await started();
		child().stdout.emit("data", Buffer.from("DOC_DRIFT_FIX:{oops\n"));
		child().emit("close", 0);
		await expect(run).rejects.toThrow(SyntaxError);
	});

	it("stops a runner that does not finish in time", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const run = runFixer("/w", FIX_IDS);
			await started();
			await vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS);
			expect(child().kill).toHaveBeenCalledWith("SIGTERM");
			child().emit("close", null);
			await expect(run).rejects.toThrow("doc drift fixer exited with code null");
		} finally {
			vi.useRealTimers();
		}
	});

	it("fails when the process cannot start, and when its environment cannot be built", async () => {
		const run = runFixer("/w", FIX_IDS);
		await started();
		const list = world.spawned[0].args[4];
		child().emit("error", new Error("ENOENT"));
		await expect(run).rejects.toThrow("ENOENT");
		expect(existsSync(list)).toBe(false);

		world.envError = new Error("no backend");
		await expect(runFixer("/w", FIX_IDS)).rejects.toThrow("no backend");
		expect(world.spawned).toHaveLength(1);
	});
});

describe("fixOnReviewCard", () => {
	it("opens its card on the project by default, and writes the summary in the app's language", async () => {
		const run = { root: "/w", finish: vi.fn().mockResolvedValue({ committed: true, taskId: "t" }), abandon: vi.fn() };
		vi.mocked(openReviewRun).mockResolvedValue(run as never);
		const outcome = await fixOnReviewCard({ projectPath: "/p", fixIds: FIX_IDS }, undefined, async () => OUTPUT as never);
		expect(openReviewRun).toHaveBeenCalledWith("/p", "doc-drift", "1 doc fix");
		expect(run.finish).toHaveBeenCalledWith({
			message: "docs: 1 drift fix (doc comments, paths)",
			summary: "1 correction de documentation depuis le détecteur de dérive.",
		});
		expect(outcome.review).toEqual({ committed: true, taskId: "t" });
	});

	it("writes the summary in English otherwise, and counts several fixes", async () => {
		world.language = "de";
		const run = { root: "/w", finish: vi.fn().mockResolvedValue({ committed: false }), abandon: vi.fn() };
		const applied = [...OUTPUT.applied, { ...OUTPUT.applied[0], line: 9 }];
		const outcome = await fixOnReviewCard({ projectPath: "/p", fixIds: FIX_IDS }, async () => run as never, async () => ({ applied, missing: [] }));
		expect(run.finish).toHaveBeenCalledWith({
			message: "docs: 2 drift fixes (doc comments, paths)",
			summary: "2 documentation fixes from the drift detector.",
		});
		expect(outcome.review).toBeNull();
	});

	it("reads a malformed answer as nothing fixed, and passes on a failure even when the card cannot be taken away", async () => {
		const run = { root: "/w", finish: vi.fn(), abandon: vi.fn().mockResolvedValue(undefined) };
		const open = async () => run as never;
		expect(await fixOnReviewCard({ projectPath: "/p", fixIds: FIX_IDS }, open, async () => ({ applied: null, missing: "x" }) as never)).toEqual({
			applied: [],
			missing: [],
			review: null,
		});

		run.abandon.mockRejectedValue(new Error("locked"));
		await expect(
			fixOnReviewCard({ projectPath: "/p", fixIds: FIX_IDS }, open, async () => {
				throw new Error("fixer crashed");
			}),
		).rejects.toThrow("fixer crashed");
		expect(run.finish).not.toHaveBeenCalled();
	});
});
