/**
 * Notebook agent: a run scans the project with the runner, sends its events,
 * report and error line to every window and answers the report; a new run or
 * a cancel stops the one in progress, and the old one ending leaves the new
 * one cancellable; execute, refactor and metrics take checked requests only.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type FakeProcess, fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	sent: [] as unknown[][],
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	spawn: vi.fn(),
	executeNotebook: vi.fn(async (r: unknown) => ({ ran: r })),
	refactorOnReviewCard: vi.fn(async (r: unknown) => ({ card: r })),
	notebookMetrics: vi.fn(async (p: string) => ({ month: p })),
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
vi.mock("../../notebook-agent/notebook-runs", () => ({
	executeNotebook: h.executeNotebook,
	notebookMetrics: h.notebookMetrics,
	readRunRequest: (raw: unknown) => (raw === "run" ? { notebook: "a.ipynb" } : null),
	readRefactorRequest: (raw: unknown) => (raw === "refactor" ? { extract: true } : null),
	refactorOnReviewCard: h.refactorOnReviewCard,
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerNotebookAgentHandlers } from "../notebook-agent-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
const run = (projectPath = "/work/lab") => call(C.NOTEBOOK_AGENT_RUN, { projectPath }) as Promise<unknown>;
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
	registerNotebookAgentHandlers();
});

describe("notebookAgent:run", () => {
	it("scans the project and answers its report, even on a last line without newline", async () => {
		next({
			stdout: [
				'NOTEBOOK_EVENT:{"step":1}\nNOTEBOOK_EVENT:{bad\n\nnoise\nNOTEBOOK_RESULT:{"note',
				'books":3}',
			],
			stderr: "warning",
		});
		await expect(run()).resolves.toEqual({ notebooks: 3 });
		expect(h.spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[path.resolve(backend, "runners", "notebook_agent_runner.py"), "--project-path", "/work/lab"],
			{ cwd: backend, env: { RUNNER: "1" } },
		);
		expect(h.sent).toEqual([
			[C.NOTEBOOK_EVENT, { step: 1 }],
			[C.NOTEBOOK_RESULT, { notebooks: 3 }],
		]);
	});

	it("refuses a run without a project before starting anything", async () => {
		await expect(run("")).rejects.toThrow("projectPath is required");
		expect(h.sent).toEqual([[C.NOTEBOOK_ERROR, "projectPath is required"]]);
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("refuses with the runner's error line, an unreadable result, its exit code or a failure to start", async () => {
		next({ stdout: 'NOTEBOOK_ERROR:"No notebook"\n', code: 1 });
		await expect(run()).rejects.toThrow(/^No notebook$/);
		next({ stdout: "NOTEBOOK_RESULT:{oops\n" });
		await expect(run()).rejects.toThrow("notebook runner exited with code 0");
		next({ stdout: 'NOTEBOOK_RESULT:{"notebooks":0}\n', code: 2 });
		await expect(run()).rejects.toThrow("notebook runner exited with code 2");
		next({ error: new Error("ENOENT") });
		await expect(run()).rejects.toThrow("Failed to start notebook runner: ENOENT");
	});

	it("stops the run in progress when a new one starts or on cancel, the old one ending forgetting nothing", async () => {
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
		// The second run is still the one in progress: cancel stops it.
		expect(call(C.NOTEBOOK_AGENT_CANCEL)).toBe(true);
		expect(procs[1].signals).toEqual(["SIGTERM"]);
		procs[1].finish(null);
		await expect(second).rejects.toThrow();
		call(C.NOTEBOOK_AGENT_CANCEL);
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
		next({ stdout: 'NOTEBOOK_RESULT:{"ok":1}\n' });
		await run();
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});

describe("notebook execute, refactor and metrics", () => {
	it("hand a checked request to the notebook runs, and refuse the others", async () => {
		await expect(call(C.NOTEBOOK_AGENT_EXECUTE, "run")).resolves.toEqual({ ran: { notebook: "a.ipynb" } });
		await expect(call(C.NOTEBOOK_AGENT_REFACTOR, "refactor")).resolves.toEqual({ card: { extract: true } });
		await expect(call(C.NOTEBOOK_AGENT_METRICS, { projectPath: "/work/lab" })).resolves.toEqual({
			month: "/work/lab",
		});
		await expect(call(C.NOTEBOOK_AGENT_EXECUTE, { notebook: "../x" })).rejects.toThrow(
			"Not a notebook of this project",
		);
		await expect(call(C.NOTEBOOK_AGENT_REFACTOR, {})).rejects.toThrow("Nothing to change in this notebook");
		for (const bad of [undefined, {}, { projectPath: 3 }, { projectPath: "" }]) {
			await expect(call(C.NOTEBOOK_AGENT_METRICS, bad)).rejects.toThrow("projectPath is required");
		}
		expect(h.executeNotebook).toHaveBeenCalledTimes(1);
		expect(h.refactorOnReviewCard).toHaveBeenCalledTimes(1);
		expect(h.notebookMetrics).toHaveBeenCalledTimes(1);
	});
});
