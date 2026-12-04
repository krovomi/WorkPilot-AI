/**
 * Onboarding agent: a tour runs on a project of this app, its events, guide
 * and error line reach every window; a new run or a cancel stops the one in
 * progress, and the old one ending leaves the new one cancellable; the
 * status and the narration are one-shot runs (a narration only in a language
 * of the app) stopped after 10 minutes; the export writes where the person
 * chose.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type FakeProcess, fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	sent: [] as unknown[][],
	app: { isPackaged: false, getAppPath: () => "/app/frontend", getPath: () => "/home/me/Documents" },
	spawn: vi.fn(),
	showSaveDialog: vi.fn(async (..._args: unknown[]): Promise<{ canceled: boolean; filePath?: string }> => ({
		canceled: true,
	})),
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
vi.mock("../../electron-utils", () => ({ showSaveDialog: h.showSaveDialog }));
vi.mock("../../security/renderer-path", () => ({
	resolveKnownProject: (p: unknown) => (p === "/work/app" ? "/real/work/app" : null),
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerOnboardingAgentHandlers } from "../onboarding-agent-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args) as Promise<unknown>;
const run = (projectPath = "/work/app") => call(C.ONBOARDING_AGENT_RUN, { projectPath });
const backend = path.resolve("/app/frontend", "..", "backend");
const runner = path.resolve(backend, "runners", "onboarding_agent_runner.py");
const out = mkdtempSync(path.join(tmpdir(), "onboarding-export-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));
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
	h.showSaveDialog.mockReset().mockResolvedValue({ canceled: true });
	h.app.isPackaged = false;
	procs.length = 0;
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	registerOnboardingAgentHandlers();
});
afterEach(() => vi.useRealTimers());

describe("onboardingAgent:run", () => {
	it("tours the project's real folder and answers its guide, even on a last line without newline", async () => {
		next({
			stdout: [
				'ONBOARDING_EVENT:{"step":1}\nONBOARDING_EVENT:{bad\n\nnoise\nONBOARDING_RESULT:{"chap',
				'ters":4}',
			],
			stderr: "warning",
		});
		await expect(run()).resolves.toEqual({ chapters: 4 });
		expect(h.spawn).toHaveBeenCalledWith("/venv/bin/python", [runner, "--project-path", "/real/work/app"], {
			cwd: backend,
			env: { RUNNER: "1" },
		});
		expect(h.sent).toEqual([
			[C.ONBOARDING_EVENT, { step: 1 }],
			[C.ONBOARDING_RESULT, { chapters: 4 }],
		]);
	});

	it("refuses a project of no one before starting anything", async () => {
		await expect(run("/etc")).rejects.toThrow("projectPath is not a project of this app");
		await expect(call(C.ONBOARDING_AGENT_RUN, undefined)).rejects.toThrow("projectPath is not a project of this app");
		expect(h.sent).toHaveLength(2);
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("refuses with the runner's error line, an unreadable guide, its exit code or a failure to start", async () => {
		next({ stdout: 'ONBOARDING_ERROR:"No README"\n', code: 1 });
		await expect(run()).rejects.toThrow(/^No README$/);
		next({ stdout: "ONBOARDING_RESULT:{oops\n" });
		await expect(run()).rejects.toThrow("onboarding runner exited with code 0");
		next({ stdout: 'ONBOARDING_RESULT:{"chapters":1}\n', code: 2 });
		await expect(run()).rejects.toThrow("onboarding runner exited with code 2");
		next({ error: new Error("ENOENT") });
		await expect(run()).rejects.toThrow("Failed to start onboarding runner: ENOENT");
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
		expect(h.handlers.get(C.ONBOARDING_AGENT_CANCEL)?.({})).toBe(true);
		expect(procs[1].signals).toEqual(["SIGTERM"]);
		procs[1].finish(null);
		await expect(second).rejects.toThrow();
		h.handlers.get(C.ONBOARDING_AGENT_CANCEL)?.({});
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
		next({ stdout: 'ONBOARDING_RESULT:{"ok":1}\n' });
		await run();
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});

describe("onboarding status and narration", () => {
	it("read the runner's own line of a one-shot run", async () => {
		next({ stdout: 'noise\nONBOARDING_STATUS:{"stale":true}\n' });
		await expect(call(C.ONBOARDING_AGENT_STATUS, { projectPath: "/work/app" })).resolves.toEqual({ stale: true });
		next({ stdout: 'ONBOARDING_NARRATION:{"chapters":["Bonjour"]}\n', stderr: "slow" });
		await expect(call(C.ONBOARDING_AGENT_NARRATE, { projectPath: "/work/app", language: "FR-ca" })).resolves.toEqual(
			{ chapters: ["Bonjour"] },
		);
		expect(h.spawn.mock.calls.map(([, args]) => (args as string[]).slice(1))).toEqual([
			["--project-path", "/real/work/app", "--status"],
			["--project-path", "/real/work/app", "--narrate", "--language", "fr"],
		]);
	});

	it("refuse a project of no one or a language the app does not speak", async () => {
		await expect(call(C.ONBOARDING_AGENT_STATUS, { projectPath: "/etc" })).rejects.toThrow(
			"projectPath is not a project of this app",
		);
		await expect(call(C.ONBOARDING_AGENT_NARRATE, undefined)).rejects.toThrow(
			"projectPath is not a project of this app",
		);
		for (const language of ["de", 3, undefined]) {
			await expect(call(C.ONBOARDING_AGENT_NARRATE, { projectPath: "/work/app", language })).rejects.toThrow(
				"Unsupported language",
			);
		}
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("refuse with the error line, the exit code, a missing or unreadable line, or a failure to start", async () => {
		const status = () => call(C.ONBOARDING_AGENT_STATUS, { projectPath: "/work/app" });
		next({ stdout: 'ONBOARDING_ERROR:"No tour yet"\n', code: 1 });
		await expect(status()).rejects.toThrow(/^No tour yet$/);
		next({ stdout: 'ONBOARDING_STATUS:{"stale":false}\n', code: 1 });
		await expect(status()).rejects.toThrow("onboarding runner exited with code 1");
		next({ stdout: "nothing\n" });
		await expect(status()).rejects.toThrow("onboarding runner exited with code 0");
		next({ stdout: "ONBOARDING_STATUS:{oops\n" });
		await expect(status()).rejects.toThrow(SyntaxError);
		next({ error: new Error("ENOENT") });
		await expect(status()).rejects.toThrow("ENOENT");
	});

	it("stop a one-shot run that is still running after 10 minutes", async () => {
		vi.useFakeTimers();
		next({ hang: true });
		const pending = call(C.ONBOARDING_AGENT_STATUS, { projectPath: "/work/app" });
		await vi.waitFor(() => expect(procs).toHaveLength(1));
		await vi.advanceTimersByTimeAsync(10 * 60_000);
		expect(procs[0].signals).toEqual(["SIGTERM"]);
		procs[0].finish(null);
		await expect(pending).rejects.toThrow("onboarding runner exited with code null");
	});
});

describe("onboardingAgent:export", () => {
	const document = { title: "Shop app", lang: "en", sections: [{ heading: "Start", lines: ["pnpm dev"] }] };

	it("writes the guide in Markdown or HTML where the person chose", async () => {
		const md = path.join(out, "guide.md");
		h.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: md });
		await expect(call(C.ONBOARDING_AGENT_EXPORT, { format: "markdown", document })).resolves.toEqual({
			saved: true,
			path: md,
		});
		expect(h.showSaveDialog).toHaveBeenCalledWith({
			defaultPath: path.join("/home/me/Documents", "Shop-app-onboarding.md"),
			filters: [{ name: "Markdown", extensions: ["md"] }],
		});
		expect(readFileSync(md, "utf-8")).toContain("pnpm dev");
		const html = path.join(out, "guide.html");
		h.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: html });
		await call(C.ONBOARDING_AGENT_EXPORT, { format: "html", document });
		expect(h.showSaveDialog.mock.calls[1][0]).toMatchObject({ filters: [{ name: "HTML", extensions: ["html"] }] });
		expect(readFileSync(html, "utf-8")).toContain("<html");
	});

	it("writes nothing when cancelled or without a file, and refuses a request it cannot read", async () => {
		await expect(call(C.ONBOARDING_AGENT_EXPORT, { format: "html", document })).resolves.toEqual({ saved: false });
		h.showSaveDialog.mockResolvedValueOnce({ canceled: false });
		await expect(call(C.ONBOARDING_AGENT_EXPORT, { format: "html", document })).resolves.toEqual({ saved: false });
		await expect(call(C.ONBOARDING_AGENT_EXPORT, { format: "pdf", document })).rejects.toThrow(
			"Invalid export request",
		);
	});
});
