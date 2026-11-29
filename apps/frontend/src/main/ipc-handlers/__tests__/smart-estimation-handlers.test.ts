/**
 * Smart Estimation: the runner gets the project's path (the renderer only
 * knows its id), its event lines reach the asking window, and the run
 * answers its result line, or its error line, its stderr or its exit code.
 */
import { join } from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakeProcess, type FakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	spawn: vi.fn(),
	exists: (_p: string): boolean => false,
}));
vi.mock("electron", () => ({
	app: h.app,
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	const existsSync = (p: string) => h.exists(p);
	return { ...fs, default: { ...fs, existsSync }, existsSync };
});
vi.mock("../../project-store", () => ({
	projectStore: { getProject: (id: string) => (id === "p1" ? { path: "/work/shop" } : undefined) },
}));
vi.mock("../../python-detector", () => ({ parsePythonCommand: () => ["py", ["-3"]] }));
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => "py -3" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async (b: string) => ({ BACKEND: b }) }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { setupSmartEstimationHandlers } from "../smart-estimation-handlers";

const C = IPC_CHANNELS;
const sent: unknown[][] = [];
const event = { sender: { send: (...args: unknown[]) => sent.push(args) } };
const estimate = (projectId = "p1") =>
	h.handlers.get(C.RUN_SMART_ESTIMATION)?.(event, { projectId, taskDescription: "add login" });
const fallback = join(process.cwd(), "apps", "backend");
const procs: FakeProcess[] = [];

function next(run: FakeRun) {
	h.spawn.mockImplementationOnce(() => {
		const proc = fakeProcess(run);
		procs.push(proc);
		return proc;
	});
}

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.app.isPackaged = false;
	h.exists = () => false;
	sent.length = 0;
	procs.length = 0;
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	setupSmartEstimationHandlers();
});

describe("run smart estimation", () => {
	it("refuses a project of no one, and tells the window", async () => {
		await expect(estimate("ghost")).rejects.toThrow("Project not found: ghost");
		expect(sent).toEqual([[C.SMART_ESTIMATION_ERROR, "Project not found: ghost"]]);
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("runs the runner on the project's path and answers its result", async () => {
		next({
			stdout: [
				'SMART_ESTIMATION_EVENT:{"step":"read"}\nnoise\nSMART_ESTIMATION_RES',
				'ULT:{"points":5}\n',
			],
			stderr: "WARNING: slow",
		});
		await expect(estimate()).resolves.toEqual({ points: 5 });
		expect(h.spawn).toHaveBeenCalledWith(
			"py",
			["-3", join(fallback, "runners", "smart_estimation_runner.py"), "--project-path", "/work/shop", "--task-description", "add login"],
			{ cwd: fallback, env: { BACKEND: fallback } },
		);
		expect(sent).toEqual([
			[C.SMART_ESTIMATION_EVENT, { step: "read" }],
			[C.SMART_ESTIMATION_COMPLETE, { points: 5 }],
		]);
	});

	it("reads a last line that has no newline", async () => {
		next({ stdout: 'SMART_ESTIMATION_RESULT:{"points":3}' });
		await expect(estimate()).resolves.toEqual({ points: 3 });
	});

	it("skips unreadable event and result lines", async () => {
		next({ stdout: "SMART_ESTIMATION_EVENT:{bad\nSMART_ESTIMATION_RESULT:{bad\n" });
		await expect(estimate()).rejects.toThrow("Process exited with code 0");
		expect(console.error).toHaveBeenCalledTimes(2);
	});

	it("answers the runner's error line first, then its stderr, then its exit code", async () => {
		next({ stdout: 'SMART_ESTIMATION_ERROR:no history\nSMART_ESTIMATION_RESULT:{"points":1}\n', stderr: "trace", code: 1 });
		await expect(estimate()).rejects.toThrow("no history");
		next({ stderr: "  Traceback  ", code: 2 });
		await expect(estimate()).rejects.toThrow(/^Traceback$/);
		next({ code: 3 });
		await expect(estimate()).rejects.toThrow("Process exited with code 3");
		expect(sent.map(([channel]) => channel)).toEqual([
			C.SMART_ESTIMATION_ERROR,
			C.SMART_ESTIMATION_ERROR,
			C.SMART_ESTIMATION_ERROR,
		]);
	});

	it("answers a failure to start", async () => {
		next({ error: new Error("ENOENT") });
		await expect(estimate()).rejects.toThrow("Failed to start smart estimation process: ENOENT");
		expect(sent).toEqual([[C.SMART_ESTIMATION_ERROR, "Failed to start smart estimation process: ENOENT"]]);
	});

	it("stops the run in progress when a new one starts, and the old one ending forgets nothing", async () => {
		next({ hang: true });
		const first = estimate();
		await vi.waitFor(() => expect(procs).toHaveLength(1));
		next({ hang: true });
		const second = estimate();
		await vi.waitFor(() => expect(procs).toHaveLength(2));
		expect(procs[0].signals).toEqual(["SIGTERM"]);
		procs[0].finish(null);
		await expect(first).rejects.toThrow("Process exited with code null");
		// The second run is still the one in progress: a third one stops it.
		next({ stdout: 'SMART_ESTIMATION_RESULT:{"points":8}\n' });
		const third = estimate();
		await vi.waitFor(() => expect(procs).toHaveLength(3));
		expect(procs[1].signals).toEqual(["SIGTERM"]);
		procs[1].emit("error", new Error("killed"));
		await expect(second).rejects.toThrow("killed");
		await expect(third).resolves.toEqual({ points: 8 });
	});
});

describe("backend folder", () => {
	it("is the first candidate that exists, the packaged one first", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		h.exists = (p) => p === join("/opt/WorkPilot/resources", "backend") || p === join("/app", "backend");
		next({ stdout: 'SMART_ESTIMATION_RESULT:{"points":1}\n' });
		await estimate();
		expect(h.spawn.mock.calls[0][2].cwd).toBe(join("/opt/WorkPilot/resources", "backend"));
		h.app.isPackaged = false;
		next({ stdout: 'SMART_ESTIMATION_RESULT:{"points":1}\n' });
		await estimate();
		expect(h.spawn.mock.calls[1][2].cwd).toBe(join("/app", "backend"));
	});
});
