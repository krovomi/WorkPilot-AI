/**
 * Documentation channels: a run starts the runner in the backend, sends its
 * progress to every window and answers its result line, or refuses with its
 * error line, the last line of its stderr or its exit code; a new run or a
 * cancel stops the one in progress.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakeProcess, fakeWindow, type FakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	windows: [] as unknown[],
	spawn: vi.fn(),
}));
vi.mock("electron", () => ({
	app: h.app,
	BrowserWindow: { getAllWindows: () => h.windows },
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "/venv/bin/python" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerDocumentationHandlers } from "../documentation-handlers";

const C = IPC_CHANNELS;
const backend = path.resolve("/app/frontend", "..", "backend");
const run = (request: unknown = { projectPath: "/work/repo", action: "project" }) =>
	h.handlers.get(C.DOCUMENTATION_RUN)?.({}, request);
const procs: FakeProcess[] = [];

function next(r: FakeRun) {
	h.spawn.mockImplementationOnce(() => {
		const proc = fakeProcess(r);
		procs.push(proc);
		return proc;
	});
}

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.app.isPackaged = false;
	h.windows = [];
	procs.length = 0;
	registerDocumentationHandlers();
});

describe("documentation:run", () => {
	it("refuses a request it cannot run before starting anything", async () => {
		await expect(run({ projectPath: "/p", action: "rm" })).rejects.toThrow("Unknown documentation action: rm");
		await expect(run(null)).rejects.toThrow("projectPath is required");
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("runs the runner, sends its progress and answers its result", async () => {
		const win = fakeWindow();
		h.windows = [win];
		next({
			stdout: [
				'DOCUMENTATION_EVENT:{"data":{"status":"Reading files"}}\nDOCUMENTATION_EVENT:{"data":{}}\nDOCUMENTATION_EVENT:{bad\nnoise\nDOCUMENTATION_RES',
				'ULT:{"coverage":0.5}\n',
			],
		});
		await expect(run()).resolves.toEqual({ coverage: 0.5 });
		expect(h.spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[path.resolve(backend, "runners", "documentation_runner.py"), "--project-path", "/work/repo", "--action", "project"],
			{ cwd: backend, env: { RUNNER: "1" } },
		);
		expect(win.sent).toEqual([[C.DOCUMENTATION_PROGRESS, "Reading files"]]);
	});

	it("reads a result line that has no newline", async () => {
		next({ stdout: 'DOCUMENTATION_RESULT:{"readme":"# Repo"}' });
		await expect(run()).resolves.toEqual({ readme: "# Repo" });
	});

	it("refuses on the runner's error line, an unreadable result, stderr or its exit code", async () => {
		next({ stdout: "DOCUMENTATION_ERROR:path leaves the project\n", code: 1 });
		await expect(run()).rejects.toThrow("path leaves the project");
		next({ stdout: "DOCUMENTATION_RESULT:{oops\n" });
		await expect(run()).rejects.toThrow("Unreadable documentation result");
		next({ stderr: "Traceback\nValueError: nope\n", code: 2 });
		await expect(run()).rejects.toThrow(/^ValueError: nope$/);
		next({ code: 3 });
		await expect(run()).rejects.toThrow("documentation runner exited with code 3");
		next({ error: new Error("ENOENT") });
		await expect(run()).rejects.toThrow("Failed to start the documentation runner: ENOENT");
	});

	it("keeps only the end of a long stderr", async () => {
		next({ stderr: `${"x".repeat(3000)}\nlast words`, code: 1 });
		await expect(run()).rejects.toThrow(/^last words$/);
	});

	it("stops the run in progress when a new one starts or on cancel, and the old one ending forgets nothing", async () => {
		next({ hang: true });
		const first = run();
		await vi.waitFor(() => expect(procs).toHaveLength(1));
		next({ hang: true });
		const second = run();
		await vi.waitFor(() => expect(procs).toHaveLength(2));
		expect(procs[0].signals).toEqual(["SIGTERM"]);
		procs[0].finish(null);
		await expect(first).rejects.toThrow("exited with code null");
		procs[0].emit("error", new Error("late"));
		await expect(h.handlers.get(C.DOCUMENTATION_CANCEL)?.({})).toBe(true);
		expect(procs[1].signals).toEqual(["SIGTERM"]);
		procs[1].finish(null);
		await expect(second).rejects.toThrow();
		expect(h.handlers.get(C.DOCUMENTATION_CANCEL)?.({})).toBe(true);
		expect(procs[1].signals).toEqual(["SIGTERM"]);
	});

	it("uses the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: 'DOCUMENTATION_RESULT:{"ok":1}\n' });
		await run();
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});
