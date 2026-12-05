/**
 * i18n agent: a run checks the project and the reference locale, starts the
 * runner (or hands a server project to the server), sends its events, report
 * and error line to every window and answers the report; a new run or a
 * cancel stops the one in progress, here and on the server; the translation
 * channel refuses a request it cannot read.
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
	remote: null as unknown,
	relay: vi.fn(async (..._args: unknown[]) => ({ relayed: true })),
	cancelServer: vi.fn(),
	readRequest: vi.fn((raw: unknown): unknown => raw),
	translate: vi.fn(async (request: unknown) => ({ card: request })),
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
vi.mock("../server-analyses", () => ({
	serverProjectAtPath: () => h.remote,
	relayServerAnalysis: h.relay,
	cancelServerAnalysis: h.cancelServer,
}));
vi.mock("../../i18n-agent/translate-run", () => ({
	readTranslateRequest: h.readRequest,
	translateOnReviewCard: h.translate,
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerI18nAgentHandlers } from "../i18n-agent-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
const run = (request: Record<string, unknown> = { projectPath: "/work/app" }) =>
	call(C.I18N_AGENT_RUN, request) as Promise<unknown>;
const backend = path.resolve("/app/frontend", "..", "backend");
const channels = { event: C.I18N_AGENT_EVENT, result: C.I18N_AGENT_RESULT, error: C.I18N_AGENT_ERROR };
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
	h.relay.mockClear();
	h.cancelServer.mockClear();
	h.readRequest.mockClear();
	h.translate.mockClear();
	h.app.isPackaged = false;
	h.remote = null;
	procs.length = 0;
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	registerI18nAgentHandlers();
});

describe("i18nAgent:run", () => {
	runnerChannelCases({
		label: "i18n runner",
		prefix: "I18N",
		channels,
		run: () => run(),
		cancel: () => call(C.I18N_AGENT_CANCEL),
		next,
		procs,
		sent: h.sent,
	});

	it("runs the runner of the backend on the project and the reference locale, English by default", async () => {
		next({ stdout: 'I18N_RESULT:{"ok":1}\n' });
		await run();
		next({ stdout: 'I18N_RESULT:{"ok":1}\n' });
		await run({ projectPath: "/work/app", referenceLocale: "pt-BR" });
		const runner = path.resolve(backend, "runners", "i18n_runner.py");
		expect(h.spawn.mock.calls).toEqual([
			[
				"/venv/bin/python",
				[runner, "--project-path", "/work/app", "--reference-locale", "en"],
				{ cwd: backend, env: { RUNNER: "1" } },
			],
			[
				"/venv/bin/python",
				[runner, "--project-path", "/work/app", "--reference-locale", "pt-BR"],
				{ cwd: backend, env: { RUNNER: "1" } },
			],
		]);
	});

	it("refuses a run without a project or with a locale that is not one, before starting anything", async () => {
		const message = "projectPath and a locale are required";
		await expect(run({ projectPath: "" })).rejects.toThrow(message);
		await expect(run({ projectPath: 7 })).rejects.toThrow(message);
		await expect(run({ projectPath: "/work/app", referenceLocale: "--help" })).rejects.toThrow(message);
		await expect(run({ projectPath: "/work/app", referenceLocale: "en/../x" })).rejects.toThrow(message);
		expect(h.sent).toEqual(Array(4).fill([C.I18N_AGENT_ERROR, message]));
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("hands a server project's analysis to the server, and cancels it there too", async () => {
		h.remote = { id: "p1" };
		await expect(run({ projectPath: "/work/app", referenceLocale: "fr" })).resolves.toEqual({ relayed: true });
		expect(h.relay).toHaveBeenCalledWith({ id: "p1" }, "i18n", { reference_locale: "fr" }, channels);
		expect(h.spawn).not.toHaveBeenCalled();
		expect(call(C.I18N_AGENT_CANCEL)).toBe(true);
		expect(h.cancelServer).toHaveBeenLastCalledWith("i18n");
	});

	it("uses the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: 'I18N_RESULT:{"ok":1}\n' });
		await run();
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});

describe("i18nAgent:translate", () => {
	it("puts a request it can read on a review card and refuses the others", async () => {
		const request = { projectPath: "/work/app", referenceLocale: "en", locales: ["fr"] };
		await expect(call(C.I18N_AGENT_TRANSLATE, request)).resolves.toEqual({ card: request });
		h.readRequest.mockReturnValueOnce(null);
		await expect(call(C.I18N_AGENT_TRANSLATE, { locales: "fr" })).rejects.toThrow("Invalid translation request");
		expect(h.translate).toHaveBeenCalledTimes(1);
	});
});
