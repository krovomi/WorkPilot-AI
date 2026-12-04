/**
 * Sandbox channel: a run starts the runner on a project folder (and a spec of
 * it), sends the runner's events, simulation and error line to every window
 * and answers the simulation; a request it cannot check is refused before
 * anything starts; a new run or a cancel stops the one in progress.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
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
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	spawn: h.spawn,
}));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "/venv/bin/python" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerSandboxHandlers } from "../sandbox-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
let project: string;
const run = (request: Record<string, unknown> = {}) =>
	call(C.SANDBOX_RUN, { projectPath: project, ...request }) as Promise<unknown>;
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
	project = mkdtempSync(path.join(tmpdir(), "sandbox-channel-"));
	mkdirSync(path.join(project, ".workpilot", "specs", "001-orders"), { recursive: true });
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	registerSandboxHandlers();
});
afterEach(() => {
	rmSync(project, { recursive: true, force: true });
});

describe("sandbox:run", () => {
	runnerChannelCases({
		label: "sandbox runner",
		prefix: "SANDBOX",
		channels: { event: C.SANDBOX_EVENT, result: C.SANDBOX_RESULT, error: C.SANDBOX_ERROR },
		run: () => run(),
		cancel: () => call(C.SANDBOX_CANCEL),
		next,
		procs,
		sent: h.sent,
	});

	it("runs the runner of the backend on the project, or on a spec of it", async () => {
		next({ stdout: 'SANDBOX_RESULT:{"ok":1}\n' });
		await run();
		next({ stdout: 'SANDBOX_RESULT:{"ok":1}\n' });
		await run({ specId: "001-orders", baseRef: "main" });
		const runner = path.resolve(backend, "runners", "sandbox_runner.py");
		expect(h.spawn.mock.calls).toEqual([
			["/venv/bin/python", [runner, "--project-path", project], { cwd: backend, env: { RUNNER: "1" } }],
			[
				"/venv/bin/python",
				[
					runner,
					"--project-path",
					project,
					"--spec-dir",
					path.join(project, ".workpilot", "specs", "001-orders"),
					"--base-ref",
					"main",
				],
				{ cwd: backend, env: { RUNNER: "1" } },
			],
		]);
	});

	it("refuses a request it cannot check before starting anything, and tells every window", async () => {
		await expect(call(C.SANDBOX_RUN, undefined)).rejects.toThrow("projectPath is required");
		await expect(run({ specId: 7 })).rejects.toThrow("specId must be a string");
		await expect(run({ specId: "999-none" })).rejects.toThrow("No spec named 999-none in this project");
		await expect(run({ specId: "001-orders", baseRef: "--output=x" })).rejects.toThrow("Not a git ref: --output=x");
		expect(h.sent).toEqual([
			[C.SANDBOX_ERROR, "projectPath is required"],
			[C.SANDBOX_ERROR, "specId must be a string"],
			[C.SANDBOX_ERROR, "No spec named 999-none in this project"],
			[C.SANDBOX_ERROR, "Not a git ref: --output=x"],
		]);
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
		next({ stdout: 'SANDBOX_RESULT:{"ok":1}\n' });
		await run();
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});
