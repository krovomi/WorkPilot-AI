/**
 * Injection guard: a run scans a real project folder (resolved, never a
 * value read as an option) with the runner, sends its events, report and
 * error line to every window and answers the report; a new run or a cancel
 * stops the one in progress, and the old one ending leaves the new one
 * cancellable; the alerts and trusted sources channels take the same checked
 * folder.
 */
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type FakeProcess, fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	sent: [] as unknown[][],
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	spawn: vi.fn(),
	alerts: vi.fn((root: string) => ({ root, alerts: [] })),
	trustedGet: vi.fn((root: string) => ({ root, sources: [] })),
	trustedSet: vi.fn((root: string, sources: unknown) => ({ root, sources })),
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
vi.mock("../injection-guard-tool-results", () => ({
	readToolResultAlerts: h.alerts,
	readTrustedSources: h.trustedGet,
	writeTrustedSources: h.trustedSet,
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerInjectionGuardHandlers } from "../injection-guard-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
const base = mkdtempSync(path.join(tmpdir(), "guard-"));
afterAll(() => rmSync(base, { recursive: true, force: true }));
const project = realpathSync(base);
const run = (projectPath: unknown = project) => call(C.INJECTION_GUARD_RUN, { projectPath }) as Promise<unknown>;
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
	registerInjectionGuardHandlers();
});

describe("injectionGuard:run", () => {
	it("scans the real folder behind a link and answers its report, even on a last line without newline", async () => {
		const link = path.join(base, "..", `${path.basename(base)}-link`);
		symlinkSync(project, link, "junction");
		onTestFinished(() => rmSync(link, { force: true }));
		next({
			stdout: [
				'INJECTION_GUARD_EVENT:{"step":1}\nINJECTION_GUARD_EVENT:{bad\n\nnoise\nINJECTION_GUARD_RESULT:{"flag',
				'ged":2}',
			],
			stderr: "warning",
		});
		await expect(run(` ${link} `)).resolves.toEqual({ flagged: 2 });
		expect(h.spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[path.resolve(backend, "runners", "injection_guard_runner.py"), "--project-path", project],
			{ cwd: backend, env: { RUNNER: "1" } },
		);
		expect(h.sent).toEqual([
			[C.INJECTION_GUARD_EVENT, { step: 1 }],
			[C.INJECTION_GUARD_RESULT, { flagged: 2 }],
		]);
	});

	it("refuses an empty value, an option, a missing folder or a file before starting anything", async () => {
		const file = path.join(project, "notes.txt");
		writeFileSync(file, "x");
		await expect(run("  ")).rejects.toThrow("projectPath must be a non-empty string");
		await expect(run(3)).rejects.toThrow("projectPath must be a non-empty string");
		await expect(run("--project-path=/etc")).rejects.toThrow("projectPath must not start with '-'");
		await expect(run(path.join(project, "missing"))).rejects.toThrow(/^Invalid projectPath: ENOENT/);
		await expect(run(file)).rejects.toThrow("Invalid projectPath: projectPath must be a directory");
		expect(h.sent.map(([channel]) => channel)).toEqual(Array(5).fill(C.INJECTION_GUARD_ERROR));
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("refuses with the runner's error line, an unreadable result, its exit code or a failure to start", async () => {
		next({ stdout: 'INJECTION_GUARD_ERROR:"No prompts"\n', code: 1 });
		await expect(run()).rejects.toThrow(/^No prompts$/);
		next({ stdout: "INJECTION_GUARD_RESULT:{oops\n" });
		await expect(run()).rejects.toThrow("injection guard runner exited with code 0");
		next({ stdout: 'INJECTION_GUARD_RESULT:{"flagged":0}\n', code: 2 });
		await expect(run()).rejects.toThrow("injection guard runner exited with code 2");
		next({ error: new Error("ENOENT") });
		await expect(run()).rejects.toThrow("Failed to start injection guard runner: ENOENT");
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
		expect(call(C.INJECTION_GUARD_CANCEL)).toBe(true);
		expect(procs[1].signals).toEqual(["SIGTERM"]);
		procs[1].finish(null);
		await expect(second).rejects.toThrow();
		call(C.INJECTION_GUARD_CANCEL);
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
		next({ stdout: 'INJECTION_GUARD_RESULT:{"ok":1}\n' });
		await run();
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});

describe("alerts and trusted sources", () => {
	it("read and write with the checked project folder, and refuse without one", () => {
		expect(call(C.INJECTION_GUARD_ALERTS, { projectPath: project })).toEqual({ root: project, alerts: [] });
		expect(call(C.INJECTION_GUARD_TRUSTED_GET, { projectPath: project })).toEqual({ root: project, sources: [] });
		expect(call(C.INJECTION_GUARD_TRUSTED_SET, { projectPath: project, sources: ["docs.example"] })).toEqual({
			root: project,
			sources: ["docs.example"],
		});
		for (const channel of [C.INJECTION_GUARD_ALERTS, C.INJECTION_GUARD_TRUSTED_GET, C.INJECTION_GUARD_TRUSTED_SET]) {
			expect(() => call(channel, undefined)).toThrow("projectPath must be a non-empty string");
		}
	});
});
