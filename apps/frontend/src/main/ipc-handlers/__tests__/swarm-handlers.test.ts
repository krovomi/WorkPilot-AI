/**
 * Swarm mode: the runner gets the spec and the parallelism in argv; its
 * analysis is the last `analysis_complete` event; a run streams its events
 * to the window; a new run or a cancel stops the old one, which is killed if
 * it ignores SIGTERM, and its late exit never hides the run that replaced it.
 */
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeProcess, fakeProcess, fakeWindow, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) },
}));
const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
const runnerEnv = vi.hoisted(() => vi.fn(async () => ({ RUNNER: "1" })));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: runnerEnv }));
vi.mock("../../app-logger", () => ({
	appLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerSwarmHandlers, SWARM_FORCE_KILL_MS } from "../swarm-handlers";

let python: string | null = "/venv/bin/python";
let win = fakeWindow();
const runs: FakeProcess[] = [];

function next(run: FakeRun) {
	spawn.mockImplementationOnce(() => {
		const proc = fakeProcess(run);
		runs.push(proc);
		return proc;
	});
}
function call(channel: string, ...args: unknown[]) {
	return handlers.get(channel)?.({}, ...args);
}
const events = () =>
	win.sent.filter((s) => s[0] === IPC_CHANNELS.SWARM_EVENT).map((s) => s[1]);
const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(async () => {
	handlers.clear();
	spawn.mockReset();
	runs.length = 0;
	python = "/venv/bin/python";
	win = fakeWindow();
	registerSwarmHandlers(() => python, () => "/backend", () => win as never);
	// No run is left over from an earlier test.
	await call(IPC_CHANNELS.SWARM_CANCEL);
});
afterEach(() => vi.useRealTimers());

describe("swarm:analyze", () => {
	it("runs the runner in analyze mode and returns the last analysis", async () => {
		next({
			stdout: [
				'__SWARM_EVENT__:{"type":"analysis_complete","waves":1}\n',
				"noise\n__SWARM_EVENT__:{broken\n",
				'__SWARM_EVENT__:{"type":"analysis_complete","waves":2}\n__SWARM_EVENT__:{"type":"other"}\n',
			],
		});
		await expect(
			call(IPC_CHANNELS.SWARM_ANALYZE, "001-a", { maxParallelAgents: 3 }),
		).resolves.toEqual({ type: "analysis_complete", waves: 2 });
		expect(spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[
				path.join("/backend", "runners", "swarm_runner.py"),
				"--spec",
				"001-a",
				"--analyze-only",
				"--max-parallel",
				"3",
			],
			{ env: { RUNNER: "1" } },
		);
		expect(runnerEnv).toHaveBeenCalledWith("/backend");
	});

	it("refuses without Python, and reports a failed, silent or unstartable runner", async () => {
		python = null;
		await expect(
			call(IPC_CHANNELS.SWARM_ANALYZE, "001-a", { maxParallelAgents: 2 }),
		).resolves.toEqual({ success: false, error: "Python environment not ready" });
		python = "/venv/bin/python";
		next({ stderr: "Traceback", code: 1 });
		await expect(
			call(IPC_CHANNELS.SWARM_ANALYZE, "001-a", { maxParallelAgents: 2 }),
		).resolves.toEqual({ success: false, error: "Traceback" });
		next({ code: 3 });
		await expect(
			call(IPC_CHANNELS.SWARM_ANALYZE, "001-a", { maxParallelAgents: 2 }),
		).resolves.toEqual({ success: false, error: "Analysis failed with code 3" });
		next({ stdout: "done\n" });
		await expect(
			call(IPC_CHANNELS.SWARM_ANALYZE, "001-a", { maxParallelAgents: 2 }),
		).resolves.toEqual({ success: false, error: "No analysis result found in output" });
		next({ error: new Error("ENOENT") });
		await expect(
			call(IPC_CHANNELS.SWARM_ANALYZE, "001-a", { maxParallelAgents: 2 }),
		).resolves.toEqual({ success: false, error: "Failed to spawn analysis: ENOENT" });
	});

	it("names an error that is not an Error unknown", async () => {
		runnerEnv.mockImplementationOnce(async () => {
			throw "no env";
		});
		await expect(
			call(IPC_CHANNELS.SWARM_ANALYZE, "001-a", { maxParallelAgents: 2 }),
		).resolves.toEqual({ success: false, error: "Unknown error" });
	});
});

describe("swarm:start", () => {
	it("streams complete events, split across chunks, then the end of the run", async () => {
		next({
			stdout: [
				'__SWARM_EVENT__:{"type":"wave_started","wave":1}\n__SWARM_EV',
				'ENT__:{"type":"subtask_done"}\nplain log line\n__SWARM_EVENT__:{broken\n__EXEC_PHASE__:coding\n',
			],
		});
		const started = (await call(
			IPC_CHANNELS.SWARM_START,
			"001-a",
			{ maxParallelAgents: 4, failFast: true },
			"proj-1",
		)) as { success: boolean; pid: number };
		expect(started).toEqual({ success: true, pid: runs[0].pid });
		expect(spawn.mock.calls[0][1]).toEqual([
			path.join("/backend", "runners", "swarm_runner.py"),
			"--spec",
			"001-a",
			"--max-parallel",
			"4",
			"--fail-fast",
		]);
		await expect(call(IPC_CHANNELS.SWARM_STATUS)).resolves.toEqual({
			isRunning: true,
			projectId: "proj-1",
			pid: runs[0].pid,
		});
		await flush();
		expect(events()).toEqual([
			{ type: "wave_started", wave: 1 },
			{ type: "subtask_done" },
			{ type: "swarm_complete", exitCode: 0, error: undefined },
		]);
		await expect(call(IPC_CHANNELS.SWARM_STATUS)).resolves.toEqual({
			isRunning: false,
			projectId: null,
			pid: null,
		});
	});

	it("reports a failed run and a run that cannot start", async () => {
		next({ stderr: "boom", code: 2 });
		await call(IPC_CHANNELS.SWARM_START, "001-a", { maxParallelAgents: 1 });
		await flush();
		next({ error: new Error("ENOENT") });
		await call(IPC_CHANNELS.SWARM_START, "001-a", { maxParallelAgents: 1 });
		await flush();
		expect(spawn.mock.calls[0][1]).not.toContain("--fail-fast");
		expect(events()).toEqual([
			{ type: "swarm_failed", exitCode: 2, error: "Process exited with code 2" },
			{ type: "swarm_failed", error: "ENOENT" },
		]);
		await expect(call(IPC_CHANNELS.SWARM_STATUS)).resolves.toMatchObject({
			isRunning: false,
		});
	});

	it("sends nothing to a closed window", async () => {
		win.destroyed = true;
		next({ stdout: '__SWARM_EVENT__:{"type":"wave_started"}\n' });
		await call(IPC_CHANNELS.SWARM_START, "001-a", { maxParallelAgents: 1 });
		next({ error: new Error("ENOENT") });
		await call(IPC_CHANNELS.SWARM_START, "001-a", { maxParallelAgents: 1 });
		await flush();
		expect(win.sent).toEqual([]);
	});

	it("refuses without Python, and names an error that is not an Error unknown", async () => {
		python = null;
		await expect(
			call(IPC_CHANNELS.SWARM_START, "001-a", { maxParallelAgents: 1 }),
		).resolves.toEqual({ success: false, error: "Python environment not ready" });
		python = "/venv/bin/python";
		runnerEnv.mockImplementationOnce(async () => {
			throw 42;
		});
		await expect(
			call(IPC_CHANNELS.SWARM_START, "001-a", { maxParallelAgents: 1 }),
		).resolves.toEqual({ success: false, error: "Unknown error" });
	});

	it("keeps tracking the new run when the run it replaced exits late", async () => {
		next({ hang: true });
		await call(IPC_CHANNELS.SWARM_START, "001-a", { maxParallelAgents: 1 }, "p1");
		next({ hang: true });
		await call(IPC_CHANNELS.SWARM_START, "002-b", { maxParallelAgents: 1 }, "p2");
		expect(runs[0].signals).toEqual(["SIGTERM"]);
		runs[0].finish(null);
		runs[0].emit("error", new Error("late"));
		await expect(call(IPC_CHANNELS.SWARM_STATUS)).resolves.toEqual({
			isRunning: true,
			projectId: "p2",
			pid: runs[1].pid,
		});
		await expect(call(IPC_CHANNELS.SWARM_CANCEL)).resolves.toEqual({ success: true });
	});
});

describe("swarm:cancel", () => {
	it("refuses when nothing runs", async () => {
		await expect(call(IPC_CHANNELS.SWARM_CANCEL)).resolves.toEqual({
			success: false,
			error: "No active swarm process",
		});
	});

	it("kills a run that ignores SIGTERM, and leaves one that stopped", async () => {
		vi.useFakeTimers();
		next({ hang: true });
		await call(IPC_CHANNELS.SWARM_START, "001-a", { maxParallelAgents: 1 });
		await expect(call(IPC_CHANNELS.SWARM_CANCEL)).resolves.toEqual({ success: true });
		await expect(call(IPC_CHANNELS.SWARM_STATUS)).resolves.toMatchObject({
			isRunning: false,
		});
		vi.advanceTimersByTime(SWARM_FORCE_KILL_MS);
		expect(runs[0].signals).toEqual(["SIGTERM", "SIGKILL"]);

		next({ hang: true });
		await call(IPC_CHANNELS.SWARM_START, "001-a", { maxParallelAgents: 1 });
		await call(IPC_CHANNELS.SWARM_CANCEL);
		runs[1].signalCode = "SIGTERM";
		vi.advanceTimersByTime(SWARM_FORCE_KILL_MS);
		expect(runs[1].signals).toEqual(["SIGTERM"]);
	});

	it("forgets a run that is already gone", async () => {
		next({ hang: true });
		await call(IPC_CHANNELS.SWARM_START, "001-a", { maxParallelAgents: 1 });
		runs[0].kill = () => {
			throw new Error("ESRCH");
		};
		await expect(call(IPC_CHANNELS.SWARM_CANCEL)).resolves.toEqual({ success: true });
		await expect(call(IPC_CHANNELS.SWARM_STATUS)).resolves.toMatchObject({
			isRunning: false,
		});
	});
});
