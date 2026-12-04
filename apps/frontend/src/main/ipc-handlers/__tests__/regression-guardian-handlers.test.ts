/**
 * Regression guardian: a run starts the runner on the project, sends its events,
 * report and error line to every window and answers the report; a new run
 * or a cancel stops the one in progress.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type FakeProcess, fakeProcess, type FakeRun } from "./fake-process";
import { runnerChannelCases } from "./runner-channel-cases";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	sent: [] as unknown[][],
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	spawn: vi.fn(),
}));
vi.mock("electron", () => ({
	app: h.app,
	BrowserWindow: {
		getAllWindows: () => [{ webContents: { send: (...args: unknown[]) => h.sent.push(args) } }],
	},
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "/venv/bin/python" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerRegressionGuardianHandlers } from "../regression-guardian-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
const run = (projectPath = "/work/app") => call(C.REGRESSION_GUARDIAN_RUN, { projectPath }) as Promise<unknown>;
const backend = path.resolve("/app/frontend", "..", "backend");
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
	h.sent.length = 0;
	h.spawn.mockReset();
	h.app.isPackaged = false;
	procs.length = 0;
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	registerRegressionGuardianHandlers();
});

describe("regressionGuardian:run", () => {
	runnerChannelCases({
		label: "regression guardian runner",
		prefix: "REGRESSION_GUARDIAN",
		channels: { event: C.REGRESSION_GUARDIAN_EVENT, result: C.REGRESSION_GUARDIAN_RESULT, error: C.REGRESSION_GUARDIAN_ERROR },
		run: () => run(),
		cancel: () => call(C.REGRESSION_GUARDIAN_CANCEL),
		next,
		procs,
		sent: h.sent,
	});

	it("runs the runner of the backend on the project", async () => {
		next({ stdout: 'REGRESSION_GUARDIAN_RESULT:{"ok":1}\n' });
		await run();
		expect(h.spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[path.resolve(backend, "runners", "regression_guardian_runner.py"), "--project-path", "/work/app"],
			{ cwd: backend, env: { RUNNER: "1" } },
		);
	});

	it("refuses a run without a project before starting anything", async () => {
		await expect(run("")).rejects.toThrow("projectPath is required");
		expect(h.sent).toEqual([[C.REGRESSION_GUARDIAN_ERROR, "projectPath is required"]]);
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("uses the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: 'REGRESSION_GUARDIAN_RESULT:{"ok":1}\n' });
		await run();
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});
