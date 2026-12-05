/**
 * Accessibility agent: the runner gets the project, a level of the list and a
 * checked page language in argv; its events, report and error line reach
 * every window; a server project's scan is relayed to the server; the scan of
 * the running app, the fix and the export take checked values only.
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
const deps = vi.hoisted(() => ({
	runDynamicScan: vi.fn(async () => ({ issues: [] })),
	readFixRequest: vi.fn((raw: unknown) => (raw === "fix" ? { fix: true } : null)),
	fixOnReviewCard: vi.fn(async () => ({ taskId: "t1" })),
	writeExport: vi.fn(async (..._args: unknown[]) => undefined),
	getUrl: vi.fn(() => "http://localhost:5173" as string | null),
	showSaveDialog: vi.fn(async () => ({ canceled: false, filePath: "/out/report.csv" })),
	cancelServerAnalysis: vi.fn(),
	relayServerAnalysis: vi.fn(async () => ({ relayed: true })),
	serverProjectAtPath: vi.fn((p: string) => (p === "/server/proj" ? { id: "sp" } : null)),
}));
vi.mock("../../accessibility/dynamic-scan", () => ({ runDynamicScan: deps.runDynamicScan }));
vi.mock("../../accessibility/fix-run", () => ({
	fixOnReviewCard: deps.fixOnReviewCard,
	readFixRequest: deps.readFixRequest,
}));
vi.mock("../../accessibility/report-export", () => ({ writeExport: deps.writeExport }));
vi.mock("../../app-emulator-service", () => ({ appEmulatorService: { getUrl: deps.getUrl } }));
vi.mock("../../electron-utils", () => ({ showSaveDialog: deps.showSaveDialog }));
vi.mock("../server-analyses", () => ({
	cancelServerAnalysis: deps.cancelServerAnalysis,
	relayServerAnalysis: deps.relayServerAnalysis,
	serverProjectAtPath: deps.serverProjectAtPath,
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerAccessibilityHandlers } from "../accessibility-handlers";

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
const result = (value: unknown) => `A11Y_RESULT:${JSON.stringify(value)}\n`;

beforeEach(() => {
	electron.handlers.clear();
	electron.sent.length = 0;
	electron.app.isPackaged = false;
	spawn.mockReset();
	runs.length = 0;
	vi.clearAllMocks();
	registerAccessibilityHandlers();
});

describe("accessibility:run", () => {
	it("runs the runner with a checked level and language, and broadcasts events and report", async () => {
		next({
			stdout: [
				'A11Y_EVENT:{"step":"scan"}\n\nA11Y_EVENT:{bad\nnoise\n',
				result({ score: 90 }),
			],
		});
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		await expect(
			call(IPC_CHANNELS.ACCESSIBILITY_RUN, { projectPath: "/work/repo", targetLevel: "AAA", pageLang: "fr-CA" }),
		).resolves.toEqual({ score: 90 });
		error.mockRestore();
		const backend = path.resolve("/app/frontend", "..", "backend");
		expect(spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[
				path.resolve(backend, "runners", "accessibility_runner.py"),
				"--project-path",
				"/work/repo",
				"--target-level",
				"AAA",
				"--page-lang",
				"fr-CA",
			],
			{ cwd: backend, env: { RUNNER: "1" } },
		);
		expect(electron.sent).toEqual([
			[IPC_CHANNELS.ACCESSIBILITY_EVENT, { step: "scan" }],
			[IPC_CHANNELS.ACCESSIBILITY_RESULT, { score: 90 }],
		]);
	});

	it("falls back to AA and English, and uses the packaged backend once installed", async () => {
		electron.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: result({}) });
		await call(IPC_CHANNELS.ACCESSIBILITY_RUN, {
			projectPath: "/work/repo",
			targetLevel: "AAAA",
			pageLang: "fr; rm -rf",
		});
		const args = spawn.mock.calls[0][1] as string[];
		expect(args.slice(-4)).toEqual(["--target-level", "AA", "--page-lang", "en"]);
		expect(spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
		next({ stdout: result({}) });
		await call(IPC_CHANNELS.ACCESSIBILITY_RUN, { projectPath: "/work/repo", targetLevel: "A" });
		expect((spawn.mock.calls[1][1] as string[]).slice(-4)).toEqual(["--target-level", "A", "--page-lang", "en"]);
	});

	it("refuses a missing project path or one that reads as an option", async () => {
		for (const projectPath of ["", "--help", 3]) {
			await expect(call(IPC_CHANNELS.ACCESSIBILITY_RUN, { projectPath })).rejects.toThrow(
				"projectPath is required",
			);
		}
		expect(spawn).not.toHaveBeenCalled();
		expect(electron.sent.every((s) => s[0] === IPC_CHANNELS.ACCESSIBILITY_ERROR)).toBe(true);
	});

	it("relays a server project's scan to the server", async () => {
		await expect(
			call(IPC_CHANNELS.ACCESSIBILITY_RUN, { projectPath: "/server/proj", targetLevel: "A" }),
		).resolves.toEqual({ relayed: true });
		expect(deps.relayServerAnalysis).toHaveBeenCalledWith(
			{ id: "sp" },
			"accessibility",
			{ target_level: "A" },
			{
				event: IPC_CHANNELS.ACCESSIBILITY_EVENT,
				result: IPC_CHANNELS.ACCESSIBILITY_RESULT,
				error: IPC_CHANNELS.ACCESSIBILITY_ERROR,
			},
		);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("broadcasts the runner's error line, its exit code, or a failure to start", async () => {
		next({ stdout: "A11Y_ERROR:no package.json\n", stderr: "warn", code: 1 });
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		await expect(call(IPC_CHANNELS.ACCESSIBILITY_RUN, { projectPath: "/work/repo" })).rejects.toThrow(
			"no package.json",
		);
		next({ stdout: "A11Y_RESULT:{bad\n", code: 0 });
		await expect(call(IPC_CHANNELS.ACCESSIBILITY_RUN, { projectPath: "/work/repo" })).rejects.toThrow(
			"accessibility runner exited with code 0",
		);
		error.mockRestore();
		next({ error: new Error("ENOENT") });
		await expect(call(IPC_CHANNELS.ACCESSIBILITY_RUN, { projectPath: "/work/repo" })).rejects.toThrow(
			"Failed to start accessibility runner: ENOENT",
		);
		expect(electron.sent).toEqual([
			[IPC_CHANNELS.ACCESSIBILITY_ERROR, "no package.json"],
			[IPC_CHANNELS.ACCESSIBILITY_ERROR, "accessibility runner exited with code 0"],
			[IPC_CHANNELS.ACCESSIBILITY_ERROR, "Failed to start accessibility runner: ENOENT"],
		]);
	});

	it("stops the scan in progress on a new run and on cancel", async () => {
		next({ hang: true });
		const first = call(IPC_CHANNELS.ACCESSIBILITY_RUN, { projectPath: "/work/repo" });
		await vi.waitFor(() => expect(runs).toHaveLength(1));
		next({ hang: true });
		const second = call(IPC_CHANNELS.ACCESSIBILITY_RUN, { projectPath: "/work/repo" });
		await vi.waitFor(() => expect(runs).toHaveLength(2));
		expect(runs[0].signals).toEqual(["SIGTERM"]);
		// The stopped scan ends after the new one started: Cancel still reaches the new one.
		runs[0].finish(null);
		runs[0].emit("error", new Error("late"));
		expect(call(IPC_CHANNELS.ACCESSIBILITY_CANCEL)).toBe(true);
		expect(runs[1].signals).toEqual(["SIGTERM"]);
		expect(deps.cancelServerAnalysis).toHaveBeenCalledWith("accessibility");
		runs[1].finish(null);
		await expect(first).rejects.toThrow("exited with code null");
		await expect(second).rejects.toThrow("exited with code null");
		expect(call(IPC_CHANNELS.ACCESSIBILITY_CANCEL)).toBe(true);
	});
});

describe("running app, fix and export", () => {
	it("gives the emulator's URL and scans it, or the URL given, at a level of the list", async () => {
		expect(call(IPC_CHANNELS.ACCESSIBILITY_APP_URL)).toBe("http://localhost:5173");
		await call(IPC_CHANNELS.ACCESSIBILITY_DYNAMIC, { targetLevel: "AAA" });
		await call(IPC_CHANNELS.ACCESSIBILITY_DYNAMIC, { url: "http://localhost:3000", targetLevel: "x" });
		await call(IPC_CHANNELS.ACCESSIBILITY_DYNAMIC, undefined);
		expect(deps.runDynamicScan.mock.calls).toEqual([
			["http://localhost:5173", "AAA"],
			["http://localhost:3000", "AA"],
			["http://localhost:5173", "AA"],
		]);
	});

	it("makes a fix only from a request that reads as one", async () => {
		await expect(call(IPC_CHANNELS.ACCESSIBILITY_FIX, "fix")).resolves.toEqual({ taskId: "t1" });
		expect(deps.fixOnReviewCard).toHaveBeenCalledWith({ fix: true });
		await expect(call(IPC_CHANNELS.ACCESSIBILITY_FIX, { any: 1 })).rejects.toThrow("No fix to make");
	});

	it("exports to the file the person picks, in a format of the list", async () => {
		const report = { issues: [] };
		await expect(
			call(IPC_CHANNELS.ACCESSIBILITY_EXPORT, { format: "csv", report, title: `  ${"T".repeat(200)}  ` }),
		).resolves.toBe("/out/report.csv");
		expect(deps.showSaveDialog).toHaveBeenCalledWith({
			defaultPath: "accessibility-report.csv",
			filters: [{ name: "CSV", extensions: ["csv"] }],
		});
		expect(deps.writeExport).toHaveBeenCalledWith("csv", report, "/out/report.csv", "T".repeat(120));
		await call(IPC_CHANNELS.ACCESSIBILITY_EXPORT, { format: "html", report, title: "  " });
		await call(IPC_CHANNELS.ACCESSIBILITY_EXPORT, { format: "pdf", report });
		expect(deps.writeExport.mock.calls.map((c) => [c[0], c[3]])).toEqual([
			["csv", "T".repeat(120)],
			["html", "Accessibility report"],
			["pdf", "Accessibility report"],
		]);
	});

	it("writes nothing when the dialog is closed, and refuses another format", async () => {
		deps.showSaveDialog.mockResolvedValueOnce({ canceled: true, filePath: "" });
		await expect(call(IPC_CHANNELS.ACCESSIBILITY_EXPORT, { format: "pdf" })).resolves.toBeNull();
		deps.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: "" });
		await expect(call(IPC_CHANNELS.ACCESSIBILITY_EXPORT, { format: "pdf" })).resolves.toBeNull();
		await expect(call(IPC_CHANNELS.ACCESSIBILITY_EXPORT, { format: "exe" })).rejects.toThrow(
			"Unknown export format",
		);
		await expect(call(IPC_CHANNELS.ACCESSIBILITY_EXPORT, undefined)).rejects.toThrow("Unknown export format");
		expect(deps.writeExport).not.toHaveBeenCalled();
	});
});
