/**
 * Flaky tests, local runs: the runner's events, report and error line reach
 * every window; a new run or Cancel stops the runner and what it started
 * (the whole tree on Windows); detection returns the commands found, or none
 * when the runner fails or takes too long.
 */
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type FakeProcess, fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	sent: [] as unknown[][],
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	spawn: vi.fn(),
	execFile: vi.fn(),
	windows: false,
	serverProject: vi.fn((): unknown => null),
}));
vi.mock("electron", () => ({
	app: h.app,
	BrowserWindow: {
		getAllWindows: () => [{ webContents: { send: (...args: unknown[]) => h.sent.push(args) } }],
	},
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ spawn: h.spawn, execFile: h.execFile }));
vi.mock("../../platform", () => ({ isWindows: () => h.windows }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "/venv/bin/python" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));
vi.mock("../server-analyses", () => ({
	relayServerAnalysis: vi.fn(),
	cancelServerAnalysis: vi.fn(),
	serverProjectAtPath: h.serverProject,
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerFlakyTestsHandlers } from "../flaky-tests-handlers";

const runs: FakeProcess[] = [];
function next(run: FakeRun) {
	h.spawn.mockImplementationOnce(() => {
		const proc = fakeProcess(run);
		runs.push(proc);
		return proc;
	});
}
function call(channel: string, ...args: unknown[]) {
	const handler = h.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return handler({}, ...args) as Promise<unknown>;
}

beforeEach(() => {
	h.handlers.clear();
	h.sent.length = 0;
	h.app.isPackaged = false;
	h.windows = false;
	h.spawn.mockReset();
	h.execFile.mockReset();
	h.serverProject.mockReset().mockReturnValue(null);
	runs.length = 0;
	registerFlakyTestsHandlers();
});
afterEach(() => vi.useRealTimers());

describe("flakyTests:run", () => {
	it("runs the runner and broadcasts its events and report", async () => {
		next({
			stdout: ['FLAKY_EVENT:{"run":1}\n\nFLAKY_EVENT:{bad\nnoise\n', 'FLAKY_RESULT:{"flaky":[]}\n'],
			stderr: "collecting",
		});
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		await expect(call(IPC_CHANNELS.FLAKY_TESTS_RUN, { projectPath: "/work/repo" })).resolves.toEqual({
			flaky: [],
		});
		error.mockRestore();
		const backend = path.resolve("/app/frontend", "..", "backend");
		expect(h.spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[path.resolve(backend, "runners", "flaky_tests_runner.py"), "--project-path", "/work/repo"],
			{ cwd: backend, env: { RUNNER: "1" } },
		);
		expect(h.sent).toEqual([
			[IPC_CHANNELS.FLAKY_TESTS_EVENT, { run: 1 }],
			[IPC_CHANNELS.FLAKY_TESTS_RESULT, { flaky: [] }],
		]);
	});

	it("uses the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: 'FLAKY_RESULT:{"flaky":[]}\n' });
		await call(IPC_CHANNELS.FLAKY_TESTS_RUN, { projectPath: "/work/repo" });
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});

	it("broadcasts a refused request, the runner's error, its exit code, or a failure to start", async () => {
		await expect(call(IPC_CHANNELS.FLAKY_TESTS_RUN, { projectPath: "" })).rejects.toThrow();
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		next({ stdout: 'FLAKY_ERROR:"No test command found"\n', code: 1 });
		await expect(call(IPC_CHANNELS.FLAKY_TESTS_RUN, { projectPath: "/work/repo" })).rejects.toThrow(
			"No test command found",
		);
		next({ stdout: "FLAKY_RESULT:{bad\n" });
		await expect(call(IPC_CHANNELS.FLAKY_TESTS_RUN, { projectPath: "/work/repo" })).rejects.toThrow(
			"flaky tests runner exited with code 0",
		);
		error.mockRestore();
		next({ error: new Error("ENOENT") });
		await expect(call(IPC_CHANNELS.FLAKY_TESTS_RUN, { projectPath: "/work/repo" })).rejects.toThrow(
			"Failed to start flaky tests runner: ENOENT",
		);
		expect(h.sent.map((s) => s[0])).toEqual(Array(4).fill(IPC_CHANNELS.FLAKY_TESTS_ERROR));
		expect(h.sent.slice(1).map((s) => s[1])).toEqual([
			"No test command found",
			"flaky tests runner exited with code 0",
			"Failed to start flaky tests runner: ENOENT",
		]);
	});

	it("stops the runner on a new run and on cancel, and its whole tree on Windows", async () => {
		next({ hang: true });
		const first = call(IPC_CHANNELS.FLAKY_TESTS_RUN, { projectPath: "/work/repo" });
		await vi.waitFor(() => expect(runs).toHaveLength(1));
		h.windows = true;
		next({ hang: true });
		const second = call(IPC_CHANNELS.FLAKY_TESTS_RUN, { projectPath: "/work/repo" });
		await vi.waitFor(() => expect(runs).toHaveLength(2));
		expect(h.execFile).toHaveBeenCalledWith(
			"taskkill",
			["/pid", String(runs[0].pid), "/T", "/F"],
			expect.any(Function),
		);
		h.execFile.mock.calls[0][2]();
		runs[0].finish(null);
		runs[0].emit("error", new Error("late"));
		await expect(first).rejects.toThrow();
		h.windows = false;
		expect(call(IPC_CHANNELS.FLAKY_TESTS_CANCEL)).toBe(true);
		expect(runs[1].signals).toEqual(["SIGTERM"]);
		runs[1].finish(null);
		await expect(second).rejects.toThrow();
		expect(call(IPC_CHANNELS.FLAKY_TESTS_CANCEL)).toBe(true);
	});

	it("signals a Windows runner without a pid", async () => {
		next({ hang: true });
		const run = call(IPC_CHANNELS.FLAKY_TESTS_RUN, { projectPath: "/work/repo" });
		await vi.waitFor(() => expect(runs).toHaveLength(1));
		h.windows = true;
		runs[0].pid = 0;
		call(IPC_CHANNELS.FLAKY_TESTS_CANCEL);
		expect(h.execFile).not.toHaveBeenCalled();
		expect(runs[0].signals).toEqual(["SIGTERM"]);
		runs[0].finish(null);
		await expect(run).rejects.toThrow();
	});
});

describe("flakyTests:detect", () => {
	it("refuses a missing project, and answers remote for a server project", async () => {
		await expect(call(IPC_CHANNELS.FLAKY_TESTS_DETECT, null)).rejects.toThrow("projectPath is required");
		await expect(call(IPC_CHANNELS.FLAKY_TESTS_DETECT, { projectPath: 4 })).rejects.toThrow(
			"projectPath is required",
		);
		h.serverProject.mockReturnValueOnce({ id: "sp" });
		await expect(call(IPC_CHANNELS.FLAKY_TESTS_DETECT, { projectPath: "/server" })).resolves.toEqual({
			commands: [],
			remote: true,
		});
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("returns the commands of the last result line, ignoring other lines", async () => {
		const commands = [{ id: "pytest", label: "pytest" }];
		next({
			stdout: [
				"FLAKY_EVENT:{}\nFLAKY_RESULT:{bad\n",
				'FLAKY_RESULT:{"other":1}\n',
				`FLAKY_RESULT:${JSON.stringify({ detectedCommands: commands })}\n`,
			],
		});
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		await expect(call(IPC_CHANNELS.FLAKY_TESTS_DETECT, { projectPath: "/work/repo" })).resolves.toEqual({
			commands,
			remote: false,
		});
		error.mockRestore();
		expect(h.spawn.mock.calls[0][1].slice(1)).toEqual(["--project-path", "/work/repo", "--mode", "detect"]);
	});

	it("returns no command when the runner cannot start or takes too long", async () => {
		next({ error: new Error("ENOENT") });
		await expect(call(IPC_CHANNELS.FLAKY_TESTS_DETECT, { projectPath: "/work/repo" })).resolves.toEqual({
			commands: [],
			remote: false,
		});
		vi.useFakeTimers();
		next({ hang: true });
		const pending = call(IPC_CHANNELS.FLAKY_TESTS_DETECT, { projectPath: "/work/repo" });
		await vi.advanceTimersByTimeAsync(30_000);
		expect(runs[1].signals).toEqual(["SIGTERM"]);
		runs[1].finish(null);
		await expect(pending).resolves.toEqual({ commands: [], remote: false });
	});
});
