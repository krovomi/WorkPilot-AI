/**
 * Offline mode: every channel is one command of the runner on a project,
 * answered with its last JSON line, or refused on its error line, its exit
 * code or unreadable output.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakeProcess, type FakeRun } from "./fake-process";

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
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerOfflineModeHandlers } from "../offline-mode-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, req: unknown) => h.handlers.get(channel)?.({}, req);
const backend = path.resolve("/app/frontend", "..", "backend");
const runner = path.resolve(backend, "runners", "offline_mode_runner.py");
const repo = { projectPath: "/work/repo" };

function next(run: FakeRun) {
	h.spawn.mockImplementationOnce(() => fakeProcess(run));
}

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.app.isPackaged = false;
	registerOfflineModeHandlers();
});

describe("offline mode channels", () => {
	it("need a project", async () => {
		for (const channel of [
			C.OFFLINE_MODE_STATUS,
			C.OFFLINE_MODE_SCAN_MODELS,
			C.OFFLINE_MODE_GET_POLICY,
			C.OFFLINE_MODE_SET_POLICY,
			C.OFFLINE_MODE_REPORT,
		]) {
			await expect(call(channel, {})).rejects.toThrow("projectPath is required");
		}
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("run their runner command on the project and answer its last line", async () => {
		const cases: [string, Record<string, unknown>, string[]][] = [
			[C.OFFLINE_MODE_STATUS, repo, ["--command", "status", "--project-path", "/work/repo"]],
			[C.OFFLINE_MODE_SCAN_MODELS, repo, ["--command", "scan-models", "--project-path", "/work/repo"]],
			[
				C.OFFLINE_MODE_SCAN_MODELS,
				{ ...repo, force: true },
				["--command", "scan-models", "--project-path", "/work/repo", "--force"],
			],
			[C.OFFLINE_MODE_GET_POLICY, repo, ["--command", "get-policy", "--project-path", "/work/repo"]],
			[
				C.OFFLINE_MODE_SET_POLICY,
				{ ...repo, policy: { airgapStrict: true } },
				["--command", "set-policy", "--project-path", "/work/repo", "--policy-json", '{"airgapStrict":true}'],
			],
			[C.OFFLINE_MODE_REPORT, repo, ["--command", "report", "--project-path", "/work/repo"]],
		];
		for (const [channel, req, args] of cases) {
			next({ stdout: `checking\n{"ok":"${args[1]}"}\n` });
			await expect(call(channel, req)).resolves.toEqual({ ok: args[1] });
			expect(h.spawn).toHaveBeenLastCalledWith("/venv/bin/python", [runner, ...args], {
				cwd: backend,
				env: { RUNNER: "1" },
			});
		}
	});

	it("refuse on the runner's error, its exit code, unreadable output or a failure to start", async () => {
		next({ stdout: '{"error":"no policy"}', code: 1 });
		await expect(call(C.OFFLINE_MODE_STATUS, repo)).rejects.toThrow("no policy");
		next({ stdout: '{"ok":1}', stderr: "Traceback", code: 2 });
		await expect(call(C.OFFLINE_MODE_STATUS, repo)).rejects.toThrow("offline_mode_runner exited with 2: Traceback");
		next({ stdout: '{"ok":1}', code: 3 });
		await expect(call(C.OFFLINE_MODE_STATUS, repo)).rejects.toThrow('offline_mode_runner exited with 3: {"ok":1}');
		next({ stdout: "nope" });
		await expect(call(C.OFFLINE_MODE_STATUS, repo)).rejects.toThrow("Failed to parse offline_mode output");
		next({});
		await expect(call(C.OFFLINE_MODE_STATUS, repo)).rejects.toThrow("(stdout=)");
		next({ error: new Error("ENOENT") });
		await expect(call(C.OFFLINE_MODE_STATUS, repo)).rejects.toThrow("ENOENT");
	});

	it("use the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: "{}" });
		await call(C.OFFLINE_MODE_REPORT, repo);
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});
