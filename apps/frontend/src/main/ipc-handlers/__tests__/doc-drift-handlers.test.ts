/**
 * Doc drift: a run scans a project of this app with the runner, sends its
 * events, report and error line to every window, and answers the report; a
 * server project's run is relayed; a new run or a cancel stops the one in
 * progress, and the old one ending leaves the new one cancellable; the fix
 * and the export take checked values only.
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
	readFixRequest: vi.fn((raw: unknown) => (raw === "fix" ? { fix: true } : null)),
	fixOnReviewCard: vi.fn(async () => ({ taskId: "t1" })),
	writeExport: vi.fn(async (..._args: unknown[]) => undefined),
	showSaveDialog: vi.fn(async (): Promise<{ canceled: boolean; filePath?: string }> => ({
		canceled: false,
		filePath: "/out/drift.html",
	})),
	cancelServerAnalysis: vi.fn(),
	relayServerAnalysis: vi.fn(async (..._args: unknown[]) => ({ relayed: true })),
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
vi.mock("../../doc-drift/fix-run", () => ({ fixOnReviewCard: h.fixOnReviewCard, readFixRequest: h.readFixRequest }));
vi.mock("../../doc-drift/report-export", () => ({
	readFormat: (v: unknown) => (v === "json" || v === "html" ? v : null),
	writeExport: h.writeExport,
}));
vi.mock("../../electron-utils", () => ({ showSaveDialog: h.showSaveDialog }));
vi.mock("../../security/renderer-path", () => ({
	resolveKnownProject: (p: string) => (p === "/work/app" ? "/real/work/app" : null),
}));
vi.mock("../server-analyses", () => ({
	cancelServerAnalysis: h.cancelServerAnalysis,
	relayServerAnalysis: h.relayServerAnalysis,
	serverProjectAtPath: (p: string) => (p === "/server/proj" ? { id: "sp" } : null),
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerDocDriftHandlers } from "../doc-drift-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args) as Promise<unknown>;
const run = (projectPath = "/work/app") => call(C.DOC_DRIFT_RUN, { projectPath });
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
	vi.clearAllMocks();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	registerDocDriftHandlers();
});

describe("docDrift:run", () => {
	it("scans the project's real folder and answers its report, even on a last line without newline", async () => {
		next({
			stdout: [
				'DOC_DRIFT_EVENT:{"step":"scan"}\nDOC_DRIFT_EVENT:{bad\n\nnoise\nDOC_DRIFT_RESULT:{"drifts"',
				':[1]}',
			],
			stderr: "warning",
		});
		await expect(run()).resolves.toEqual({ drifts: [1] });
		expect(h.spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[path.resolve(backend, "runners", "doc_drift_runner.py"), "--project-path", "/real/work/app"],
			{ cwd: backend, env: { RUNNER: "1" } },
		);
		expect(h.sent).toEqual([
			[C.DOC_DRIFT_EVENT, { step: "scan" }],
			[C.DOC_DRIFT_RESULT, { drifts: [1] }],
		]);
		expect(h.cancelServerAnalysis).toHaveBeenCalledWith("doc-drift");
	});

	it("refuses a missing project or one of no one, and relays a server project", async () => {
		await expect(call(C.DOC_DRIFT_RUN, {})).rejects.toThrow("projectPath is required");
		await expect(run("/etc")).rejects.toThrow("Not a project of this app");
		await expect(run("/server/proj")).resolves.toEqual({ relayed: true });
		expect(h.relayServerAnalysis).toHaveBeenCalledWith({ id: "sp" }, "doc-drift", {}, {
			event: C.DOC_DRIFT_EVENT,
			result: C.DOC_DRIFT_RESULT,
			error: C.DOC_DRIFT_ERROR,
		});
		expect(h.sent).toEqual([
			[C.DOC_DRIFT_ERROR, "projectPath is required"],
			[C.DOC_DRIFT_ERROR, "Not a project of this app"],
		]);
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("refuses with the runner's error line, an unreadable result, its exit code or a failure to start", async () => {
		next({ stdout: 'DOC_DRIFT_ERROR:"No docs\\nfound"\n', code: 1 });
		await expect(run()).rejects.toThrow("No docs\nfound");
		next({ stdout: "DOC_DRIFT_RESULT:{oops\n" });
		await expect(run()).rejects.toThrow("doc drift runner exited with code 0");
		next({ stdout: 'DOC_DRIFT_RESULT:{"drifts":[]}\n', code: 2 });
		await expect(run()).rejects.toThrow("doc drift runner exited with code 2");
		next({ error: new Error("ENOENT") });
		await expect(run()).rejects.toThrow("Failed to start doc drift runner: ENOENT");
		expect(h.sent.map(([channel]) => channel)).toEqual(Array(4).fill(C.DOC_DRIFT_ERROR));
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
		expect(call(C.DOC_DRIFT_CANCEL)).toBe(true);
		expect(procs[1].signals).toEqual(["SIGTERM"]);
		procs[1].finish(null);
		await expect(second).rejects.toThrow();
		await call(C.DOC_DRIFT_CANCEL);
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
		next({ stdout: 'DOC_DRIFT_RESULT:{"ok":1}\n' });
		await run();
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});

describe("docDrift:fix and docDrift:export", () => {
	it("fix only a request it can read", async () => {
		await expect(call(C.DOC_DRIFT_FIX, "fix")).resolves.toEqual({ taskId: "t1" });
		expect(h.fixOnReviewCard).toHaveBeenCalledWith({ fix: true });
		await expect(call(C.DOC_DRIFT_FIX, { rm: true })).rejects.toThrow("No fix to make");
	});

	it("export in a known format where the person chose, and nothing when cancelled", async () => {
		await expect(call(C.DOC_DRIFT_EXPORT, { format: "html", report: { r: 1 }, document: "d" })).resolves.toBe(
			"/out/drift.html",
		);
		expect(h.showSaveDialog).toHaveBeenCalledWith({
			defaultPath: "doc-drift-report.html",
			filters: [{ name: "HTML", extensions: ["html"] }],
		});
		expect(h.writeExport).toHaveBeenCalledWith("html", { report: { r: 1 }, document: "d" }, "/out/drift.html");
		h.showSaveDialog.mockResolvedValueOnce({ canceled: true });
		await expect(call(C.DOC_DRIFT_EXPORT, { format: "json" })).resolves.toBeNull();
		h.showSaveDialog.mockResolvedValueOnce({ canceled: false });
		await expect(call(C.DOC_DRIFT_EXPORT, { format: "json" })).resolves.toBeNull();
		await expect(call(C.DOC_DRIFT_EXPORT, undefined)).rejects.toThrow("Unknown export format");
		expect(h.writeExport).toHaveBeenCalledTimes(1);
	});
});
