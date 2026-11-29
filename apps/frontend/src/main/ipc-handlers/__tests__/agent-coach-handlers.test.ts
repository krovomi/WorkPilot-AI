/**
 * Agent coach: the runner reads the project's agent runs and its events,
 * report and error line reach every window; a new run or Cancel stops the
 * one in progress; the style profile channels take checked values only.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type FakeProcess, fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const electron = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	sent: [] as unknown[][],
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
}));
vi.mock("electron", () => ({
	app: electron.app,
	BrowserWindow: {
		getAllWindows: () => [
			{ webContents: { send: (...args: unknown[]) => electron.sent.push(args) } },
		],
	},
	ipcMain: { handle: (channel: string, fn: Handler) => electron.handlers.set(channel, fn) },
}));
const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "/venv/bin/python" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));
const profile = vi.hoisted(() => ({
	getProfile: vi.fn(async () => ({ action: "get" })),
	buildProfile: vi.fn(async () => ({ action: "build" })),
	setPreferences: vi.fn(async () => ({ action: "set" })),
	exportProfile: vi.fn(async () => ({ action: "export" })),
	importProfile: vi.fn(async () => ({ action: "import" })),
	checkTask: vi.fn(async () => ({ action: "check" })),
}));
vi.mock("../../agent-coach/coach-profile", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../agent-coach/coach-profile")>()),
	...profile,
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerAgentCoachHandlers } from "../agent-coach-handlers";

const runs: FakeProcess[] = [];
function next(run: FakeRun) {
	spawn.mockImplementationOnce(() => {
		const proc = fakeProcess(run);
		runs.push(proc);
		return proc;
	});
}
function call(channel: string, ...args: unknown[]) {
	const handler = electron.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return handler({}, ...args) as Promise<unknown>;
}

beforeEach(() => {
	electron.handlers.clear();
	electron.sent.length = 0;
	electron.app.isPackaged = false;
	spawn.mockReset();
	runs.length = 0;
	vi.clearAllMocks();
	registerAgentCoachHandlers();
});

describe("agentCoach:run", () => {
	it("runs the coach on the project and broadcasts its events and report", async () => {
		next({
			stdout: [
				'AGENT_COACH_EVENT:{"step":1}\n\nAGENT_COACH_EVENT:{bad\nlog line\n',
				'AGENT_COACH_RESULT:{"tips":[]}\n',
			],
		});
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		await expect(call(IPC_CHANNELS.AGENT_COACH_RUN, { projectPath: "/work/repo" })).resolves.toEqual({
			tips: [],
		});
		error.mockRestore();
		const backend = path.resolve("/app/frontend", "..", "backend");
		expect(spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[path.resolve(backend, "runners", "agent_coach_runner.py"), "--project-path", "/work/repo"],
			{ cwd: backend, env: { RUNNER: "1" } },
		);
		expect(electron.sent).toEqual([
			[IPC_CHANNELS.AGENT_COACH_EVENT, { step: 1 }],
			[IPC_CHANNELS.AGENT_COACH_RESULT, { tips: [] }],
		]);
	});

	it("uses the packaged backend once installed", async () => {
		electron.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: 'AGENT_COACH_RESULT:{"tips":[]}\n' });
		await call(IPC_CHANNELS.AGENT_COACH_RUN, { projectPath: "/work/repo" });
		expect(spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});

	it("refuses a run without a project", async () => {
		await expect(call(IPC_CHANNELS.AGENT_COACH_RUN, { projectPath: "" })).rejects.toThrow(
			"projectPath is required",
		);
		expect(electron.sent).toEqual([[IPC_CHANNELS.AGENT_COACH_ERROR, "projectPath is required"]]);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("broadcasts the coach's error line, its exit code, or a failure to start", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		next({ stdout: "AGENT_COACH_ERROR:no agent runs yet\n", stderr: "warn", code: 1 });
		await expect(call(IPC_CHANNELS.AGENT_COACH_RUN, { projectPath: "/work/repo" })).rejects.toThrow(
			"no agent runs yet",
		);
		next({ stdout: "AGENT_COACH_RESULT:{bad\n" });
		await expect(call(IPC_CHANNELS.AGENT_COACH_RUN, { projectPath: "/work/repo" })).rejects.toThrow(
			"agent coach runner exited with code 0",
		);
		error.mockRestore();
		next({ error: new Error("ENOENT") });
		await expect(call(IPC_CHANNELS.AGENT_COACH_RUN, { projectPath: "/work/repo" })).rejects.toThrow(
			"Failed to start agent coach runner: ENOENT",
		);
		expect(electron.sent.map((s) => s[1])).toEqual([
			"no agent runs yet",
			"agent coach runner exited with code 0",
			"Failed to start agent coach runner: ENOENT",
		]);
	});

	it("keeps Cancel on the new run when the run it replaced ends late", async () => {
		next({ hang: true });
		const first = call(IPC_CHANNELS.AGENT_COACH_RUN, { projectPath: "/work/repo" });
		await vi.waitFor(() => expect(runs).toHaveLength(1));
		next({ hang: true });
		const second = call(IPC_CHANNELS.AGENT_COACH_RUN, { projectPath: "/work/repo" });
		await vi.waitFor(() => expect(runs).toHaveLength(2));
		expect(runs[0].signals).toEqual(["SIGTERM"]);
		runs[0].finish(null);
		runs[0].emit("error", new Error("late"));
		await expect(first).rejects.toThrow("exited with code null");
		expect(call(IPC_CHANNELS.AGENT_COACH_CANCEL)).toBe(true);
		expect(runs[1].signals).toEqual(["SIGTERM"]);
		runs[1].finish(null);
		await expect(second).rejects.toThrow("exited with code null");
		expect(call(IPC_CHANNELS.AGENT_COACH_CANCEL)).toBe(true);
	});
});

describe("style profile", () => {
	it("gets, builds, exports and imports the profile of a project", async () => {
		const raw = { projectPath: "/work/repo" };
		await expect(call(IPC_CHANNELS.COACH_PROFILE_GET, raw)).resolves.toEqual({ action: "get" });
		await expect(call(IPC_CHANNELS.COACH_PROFILE_BUILD, raw)).resolves.toEqual({ action: "build" });
		await expect(call(IPC_CHANNELS.COACH_PROFILE_EXPORT, raw)).resolves.toEqual({ action: "export" });
		await expect(call(IPC_CHANNELS.COACH_PROFILE_IMPORT, raw)).resolves.toEqual({ action: "import" });
		for (const fn of [profile.getProfile, profile.buildProfile, profile.exportProfile, profile.importProfile]) {
			expect(fn).toHaveBeenCalledWith("/work/repo");
		}
	});

	it("refuses a call without a project", () => {
		for (const channel of [
			IPC_CHANNELS.COACH_PROFILE_GET,
			IPC_CHANNELS.COACH_PROFILE_BUILD,
			IPC_CHANNELS.COACH_PROFILE_SET,
			IPC_CHANNELS.COACH_PROFILE_EXPORT,
			IPC_CHANNELS.COACH_PROFILE_IMPORT,
			IPC_CHANNELS.COACH_PROFILE_CHECK,
		]) {
			expect(() => call(channel, { projectPath: 5 })).toThrow("projectPath is required");
		}
	});

	it("saves only preferences that read as such", async () => {
		await expect(
			call(IPC_CHANNELS.COACH_PROFILE_SET, { projectPath: "/work/repo", preferences: { enabled: false } }),
		).resolves.toEqual({ action: "set" });
		expect(profile.setPreferences).toHaveBeenCalledWith("/work/repo", { enabled: false, overrides: {} });
		expect(() => call(IPC_CHANNELS.COACH_PROFILE_SET, { projectPath: "/work/repo" })).toThrow(
			"Invalid preferences",
		);
	});

	it("checks a task named as a spec, nothing else", async () => {
		await expect(
			call(IPC_CHANNELS.COACH_PROFILE_CHECK, { projectPath: "/work/repo", spec: "001-login" }),
		).resolves.toEqual({ action: "check" });
		expect(profile.checkTask).toHaveBeenCalledWith("/work/repo", "001-login");
		expect(() =>
			call(IPC_CHANNELS.COACH_PROFILE_CHECK, { projectPath: "/work/repo", spec: "../../etc" }),
		).toThrow("Invalid task");
	});
});
