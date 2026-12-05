/**
 * The code insights channel: a checked request goes to the runner on stdin,
 * the result line is the answer; the error line, the last stderr line, the
 * exit code or a failure to start refuse the run; a new run of the same
 * action stops the one in progress, and its end leaves the new one alone.
 */
import { EventEmitter } from "node:events";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type FakeProcess, fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	spawn: vi.fn(),
}));
vi.mock("electron", () => ({
	app: h.app,
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "/venv/bin/python" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonStaticRunnerEnv: () => ({ STATIC: "1" }) }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerCodeInsightsHandlers } from "../code-insights-handlers";

const run = (request: unknown) => h.handlers.get(IPC_CHANNELS.CODE_INSIGHTS_RUN)?.({}, request);
const procs: FakeProcess[] = [];
const stdin: string[] = [];
const pipes: EventEmitter[] = [];
function next(r: FakeRun) {
	h.spawn.mockImplementationOnce(() => {
		const proc = fakeProcess(r);
		const pipe = Object.assign(new EventEmitter(), { end: (chunk: string) => stdin.push(chunk) });
		pipes.push(pipe);
		procs.push(Object.assign(proc, { stdin: pipe as unknown as FakeProcess["stdin"] }));
		return proc;
	});
}

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.app.isPackaged = false;
	procs.length = 0;
	pipes.length = 0;
	stdin.length = 0;
	registerCodeInsightsHandlers();
});

describe("codeInsights:run", () => {
	it("sends the checked request on stdin and answers the result line", async () => {
		next({ stdout: ['noise\nCODE_INSIGHTS_RESULT:{"sme', 'lls":[]}\n'] });
		await expect(run({ action: "smells", text: "x = 1", language: "python" })).resolves.toEqual({ smells: [] });
		const backend = path.resolve("/app/frontend", "..", "backend");
		expect(h.spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[path.resolve(backend, "runners", "code_insights_runner.py")],
			{ cwd: backend, env: { STATIC: "1" } },
		);
		expect(stdin).toEqual(['{"action":"smells","text":"x = 1","language":"python"}']);
		// The runner closing its stdin early is left to "close".
		pipes[0].emit("error", new Error("EPIPE"));
	});

	it("refuses with the error line, the last stderr line, the exit code or a failure to start", async () => {
		next({ stdout: "CODE_INSIGHTS_ERROR:no parser\n", code: 1 });
		await expect(run({ action: "languages" })).rejects.toThrow(/^no parser$/);
		next({ stdout: "CODE_INSIGHTS_RESULT:{oops\n" });
		await expect(run({ action: "languages" })).rejects.toThrow(/^Unreadable code insights result: /);
		next({ stderr: "Traceback\nImportError: tree_sitter\n", code: 1 });
		await expect(run({ action: "languages" })).rejects.toThrow(/^ImportError: tree_sitter$/);
		next({ code: 3 });
		await expect(run({ action: "languages" })).rejects.toThrow("code insights runner exited with code 3");
		next({ error: new Error("ENOENT") });
		await expect(run({ action: "languages" })).rejects.toThrow("Failed to start the code insights runner: ENOENT");
		await expect(run({ action: "rm" })).rejects.toThrow("Unknown code insights action: rm");
		await expect(run(null)).rejects.toThrow("Unknown code insights action: undefined");
	});

	it("stops the run of the same action in progress, whose end leaves the new one alone", async () => {
		next({ hang: true });
		const first = run({ action: "review", text: "diff" });
		await vi.waitFor(() => expect(procs).toHaveLength(1));
		next({ hang: true });
		const second = run({ action: "review", text: "diff" });
		await vi.waitFor(() => expect(procs).toHaveLength(2));
		expect(procs[0].signals).toEqual(["SIGTERM"]);
		procs[0].finish(null);
		await expect(first).rejects.toThrow("exited with code null");
		next({ stdout: 'CODE_INSIGHTS_RESULT:{"ok":1}\n' });
		await run({ action: "review", text: "diff" });
		expect(procs[1].signals).toEqual(["SIGTERM"]);
		procs[1].finish(null);
		await expect(second).rejects.toThrow();
	});

	it("uses the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: 'CODE_INSIGHTS_RESULT:{"ok":1}\n' });
		await run({ action: "languages" });
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});
