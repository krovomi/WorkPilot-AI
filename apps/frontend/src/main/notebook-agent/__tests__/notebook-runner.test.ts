// @vitest-environment node
/**
 * The notebook runner process (its arguments, its result line, its error
 * line or exit code, its time limit), the English summary of a refactor card,
 * the review card opened by default, and a failure whose card cannot be taken
 * away either. The process and the review card are stand-ins.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	spawned: [] as Array<{ exe: string; args: string[]; options: { cwd: string; env: unknown } }>,
	child: null as unknown,
	openReviewRun: vi.fn(),
}));

vi.mock("electron", () => ({ app: { isPackaged: false, getAppPath: () => path.join(path.sep, "app", "frontend") } }));
vi.mock("../../app-language", () => ({ getAppLanguage: () => "en" }));
vi.mock("../../generated-review/review-run", () => ({ openReviewRun: world.openReviewRun }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "python3" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));
vi.mock("node:child_process", async () => {
	const { EventEmitter } = await vi.importActual<typeof import("node:events")>("node:events");
	return {
		spawn: (exe: string, args: string[], options: { cwd: string; env: unknown }) => {
			world.spawned.push({ exe, args, options });
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				kill: vi.fn(),
			});
			world.child = child;
			return child;
		},
	};
});

import { runNotebookRunner, refactorOnReviewCard } from "../notebook-runs";

type Child = {
	stdout: NodeJS.EventEmitter;
	stderr: NodeJS.EventEmitter;
	kill: ReturnType<typeof vi.fn>;
	emit(e: string, ...a: unknown[]): boolean;
};
const child = () => world.child as Child;
const out = (text: string) => child().stdout.emit("data", Buffer.from(text));
const spawnedCount = (n: number) => vi.waitFor(() => expect(world.spawned).toHaveLength(n));

beforeEach(() => {
	world.spawned = [];
	world.child = null;
	world.openReviewRun.mockReset();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("runNotebookRunner", () => {
	it("runs the notebook runner with its arguments and reads its result line", async () => {
		const result = runNotebookRunner(["--action", "metrics"], "NOTEBOOK_METRICS:", 1000);
		await spawnedCount(1);
		const backend = path.resolve(path.sep, "app", "backend");
		expect(world.spawned[0]).toEqual({
			exe: "python3",
			args: [path.join(backend, "runners", "notebook_agent_runner.py"), "--action", "metrics"],
			options: { cwd: backend, env: { RUNNER: "1" } },
		});
		out("cell 1\nNOTEBOOK_MET");
		out('RICS:{"months":[]}\n');
		child().stderr.emit("data", Buffer.from("kernel warning"));
		child().emit("close", 0);
		await expect(result).resolves.toEqual({ months: [] });
		expect(console.error).toHaveBeenCalledWith("[Notebook]", "kernel warning");
	});

	it("fails with the runner's error, its exit code, a broken result, or a process that cannot start", async () => {
		const withError = runNotebookRunner([], "NOTEBOOK_EXECUTION:", 1000);
		await spawnedCount(1);
		out('NOTEBOOK_ERROR:"No kernel for \\"python3\\""\n');
		child().emit("close", 1);
		await expect(withError).rejects.toThrow('No kernel for "python3"');

		const silent = runNotebookRunner([], "NOTEBOOK_EXECUTION:", 1000);
		await spawnedCount(2);
		child().emit("close", 0);
		await expect(silent).rejects.toThrow("notebook runner exited with code 0");

		const broken = runNotebookRunner([], "NOTEBOOK_EXECUTION:", 1000);
		await spawnedCount(3);
		out("NOTEBOOK_EXECUTION:{cut\n");
		child().emit("close", 0);
		await expect(broken).rejects.toBeInstanceOf(SyntaxError);

		const unstartable = runNotebookRunner([], "NOTEBOOK_EXECUTION:", 1000);
		await spawnedCount(4);
		child().emit("error", new Error("spawn python3 ENOENT"));
		await expect(unstartable).rejects.toThrow("spawn python3 ENOENT");
	});

	it("stops a run past the limit it was given", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const run = runNotebookRunner([], "NOTEBOOK_EXECUTION:", 5_000);
			// Not vi.waitFor: under fake timers it moves the clock.
			for (let i = 0; i < 20 && world.spawned.length === 0; i++) await vi.advanceTimersByTimeAsync(0);
			await vi.advanceTimersByTimeAsync(4_999);
			expect(child().kill).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(child().kill).toHaveBeenCalledWith("SIGTERM");
			child().emit("close", null);
			await expect(run).rejects.toThrow("notebook runner exited with code null");
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("refactorOnReviewCard", () => {
	const request = { projectPath: "/p", notebook: "analysis/report.ipynb", extract: [2], clean: false };

	it("opens a notebook review card by default and words its summary in English", async () => {
		const finish = vi.fn().mockResolvedValue({ committed: false });
		world.openReviewRun.mockResolvedValue({ root: "/w", finish, abandon: vi.fn() });
		const runner = vi.fn().mockResolvedValue({ extracted: [{ cell: 2 }], changed: ["analysis/report.ipynb"] });

		const outcome = await refactorOnReviewCard(request, undefined, runner as never);

		expect(world.openReviewRun).toHaveBeenCalledWith("/p", "notebook-agent", "report.ipynb");
		expect(finish).toHaveBeenCalledWith({
			message: "refactor(notebook): extract 1 cell into functions in report.ipynb",
			summary: "1 notebook cell turned into functions.",
		});
		expect(outcome).toEqual({ extracted: [{ cell: 2 }], refused: [], cleaned: false, review: null });
	});

	it("keeps the runner's failure when the card cannot be taken away either", async () => {
		const abandon = vi.fn().mockRejectedValue(new Error("worktree locked"));
		const failure = new Error("kernel died");
		await expect(
			refactorOnReviewCard(request, async () => ({ root: "/w", abandon }) as never, vi.fn().mockRejectedValue(failure) as never),
		).rejects.toBe(failure);
		expect(abandon).toHaveBeenCalled();
	});
});
