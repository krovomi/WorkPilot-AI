// @vitest-environment node
/**
 * One call of the review worktree runner: the command it starts (the
 * configured Python, the static environment with git isolated), what it reads
 * back, and each way it fails. The process is a fake child.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	backend: "/src/backend" as string | null,
	spawned: [] as Array<{ exe: string; args: string[]; options: { cwd: string; env: unknown; stdio: unknown } }>,
	child: null as unknown,
}));

vi.mock("../../python-detector", () => ({ parsePythonCommand: (p: string) => [p.split(" ")[0], p.split(" ").slice(1)] }));
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => "py -3" }));
vi.mock("../../updater/path-resolver", () => ({ getEffectiveSourcePath: () => world.backend }));
vi.mock("../../utils/git-isolation", () => ({
	getIsolatedGitEnv: (env: Record<string, string>) => ({ ...env, ISOLATED: "1" }),
}));
vi.mock("../../utils/python-runner-env", () => ({
	pythonStaticRunnerEnv: (backend: string) => ({ STATIC: backend }),
}));
vi.mock("node:child_process", async () => {
	const { EventEmitter } = await vi.importActual<typeof import("node:events")>("node:events");
	return {
		spawn: (exe: string, args: string[], options: { cwd: string; env: unknown; stdio: unknown }) => {
			world.spawned.push({ exe, args, options });
			const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() });
			world.child = child;
			return child;
		},
	};
});

import { createReviewWorktree, runReviewWorktree } from "../review-worktree";

type Child = {
	stdout: NodeJS.EventEmitter;
	stderr: NodeJS.EventEmitter;
	kill: ReturnType<typeof vi.fn>;
	emit(e: string, ...a: unknown[]): boolean;
};
const child = () => world.child as Child;
const out = (text: string) => child().stdout.emit("data", Buffer.from(text, "utf-8"));

/** The runner's time limit (review-worktree.ts). */
const TIMEOUT_MS = 120_000;

beforeEach(() => {
	world.backend = "/src/backend";
	world.spawned = [];
	world.child = null;
});

describe("runReviewWorktree", () => {
	it("runs the runner with the configured Python and the isolated static environment, and reads its answer", async () => {
		const run = runReviewWorktree(["--action", "create"]);
		expect(world.spawned[0]).toEqual({
			exe: "py",
			args: ["-3", path.join("/src/backend", "runners", "review_worktree_runner.py"), "--action", "create"],
			options: { cwd: "/src/backend", env: { STATIC: "/src/backend", ISOLATED: "1" }, stdio: ["ignore", "pipe", "pipe"] },
		});
		out("preparing\r\n__REVIEW_WOR");
		out('KTREE__:{"path":"/w","branch":"workpilot/001"}\r\n');
		child().emit("close", 0);
		await expect(run).resolves.toEqual({ path: "/w", branch: "workpilot/001" });
	});

	it("refuses to run without a backend", async () => {
		world.backend = null;
		await expect(runReviewWorktree([])).rejects.toThrow("WorkPilot AI backend not found");
		expect(world.spawned).toEqual([]);
	});

	it("names the runner's own error first", async () => {
		const run = runReviewWorktree([]);
		out('__REVIEW_WORKTREE__:{"path":"/w"}\n__REVIEW_WORKTREE_ERROR__: not a git repository \n');
		child().emit("close", 1);
		await expect(run).rejects.toThrow(/^not a git repository$/);
	});

	it("gives the last line of its stderr when it answers nothing, or says it said nothing", async () => {
		let run = runReviewWorktree([]);
		child().stderr.emit("data", Buffer.from("Traceback\nModuleNotFoundError: core\n"));
		child().emit("close", 1);
		await expect(run).rejects.toThrow(/^ModuleNotFoundError: core$/);

		run = runReviewWorktree([]);
		child().emit("close", 0);
		await expect(run).rejects.toThrow("The worktree runner said nothing");
	});

	it("keeps only the end of a long stderr", async () => {
		const run = runReviewWorktree([]);
		child().stderr.emit("data", Buffer.from(`${"x".repeat(5000)}\n`));
		child().stderr.emit("data", Buffer.from(`${"y".repeat(3000)} end`));
		child().emit("close", 1);
		const error = await run.catch((e: Error) => e);
		expect((error as Error).message).toMatch(/^y+ end$/);
	});

	it("refuses an answer it cannot read", async () => {
		const run = runReviewWorktree([]);
		out("__REVIEW_WORKTREE__:{oops\n");
		child().emit("close", 0);
		await expect(run).rejects.toThrow("The worktree runner answered something unreadable");
	});

	it("fails when the process cannot start", async () => {
		const run = runReviewWorktree([]);
		child().emit("error", new Error("ENOENT"));
		await expect(run).rejects.toThrow("ENOENT");
	});

	it("stops a runner that hangs", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const run = runReviewWorktree([]);
			const outcome = expect(run).rejects.toThrow("The worktree could not be prepared in time");
			await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
			await outcome;
			expect(child().kill).toHaveBeenCalledOnce();
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("createReviewWorktree", () => {
	it("refuses an answer without a worktree, and keeps the asked base branch when the runner names none", async () => {
		await expect(createReviewWorktree("/p", "001", undefined, async () => ({ path: "/w" }))).rejects.toThrow(
			"The worktree runner gave no worktree",
		);
		await expect(createReviewWorktree("/p", "001", "main", async () => ({ path: "/w", branch: "workpilot/001", head: "" }))).resolves.toEqual({
			path: "/w",
			branch: "workpilot/001",
			baseBranch: "main",
		});
	});
});
