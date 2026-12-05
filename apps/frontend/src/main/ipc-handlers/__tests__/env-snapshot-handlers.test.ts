/**
 * Environment snapshots: each channel runs the snapshot runner with its own
 * command on the project, and answers the runner's last JSON line, or refuses
 * with its error, its exit code or output it cannot read.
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
import { registerEnvSnapshotHandlers } from "../env-snapshot-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, args: unknown) => h.handlers.get(channel)?.({}, args);
const backend = path.resolve("/app/frontend", "..", "backend");
const runner = path.resolve(backend, "runners", "env_snapshot_runner.py");
const next = (run: FakeRun) => h.spawn.mockImplementationOnce(() => fakeProcess(run));
const argsOf = (i: number) => (h.spawn.mock.calls[i][1] as string[]).slice(1);

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.app.isPackaged = false;
	registerEnvSnapshotHandlers();
});

describe("environment snapshot channels", () => {
	it("capture with the optional card and label, and list", async () => {
		next({ stdout: '{"snapshot":{"id":"snap-1"}}' });
		await expect(
			call(C.ENV_SNAPSHOT_CAPTURE, { projectPath: "/work/app", specId: "001-login", label: "before" }),
		).resolves.toEqual({ snapshot: { id: "snap-1" } });
		expect(h.spawn).toHaveBeenCalledWith("/venv/bin/python", expect.arrayContaining([runner]), {
			cwd: backend,
			env: { RUNNER: "1" },
		});
		next({ stdout: '{"snapshot":{}}' });
		await call(C.ENV_SNAPSHOT_CAPTURE, { projectPath: "/work/app" });
		next({ stdout: 'log line\n{"snapshots":[]}\n' });
		await expect(call(C.ENV_SNAPSHOT_LIST, { projectPath: "/work/app" })).resolves.toEqual({ snapshots: [] });
		expect([argsOf(0), argsOf(1), argsOf(2)]).toEqual([
			["--command", "capture", "--project-path", "/work/app", "--spec-id", "001-login", "--label", "before"],
			["--command", "capture", "--project-path", "/work/app"],
			["--command", "list", "--project-path", "/work/app"],
		]);
	});

	it("replay and export a snapshot in the format asked", async () => {
		next({ stdout: '{"payload":"FROM node","format":"dockerfile"}' });
		await expect(
			call(C.ENV_SNAPSHOT_REPLAY, { projectPath: "/work/app", snapId: "snap-1", format: "dockerfile" }),
		).resolves.toEqual({ payload: "FROM node", format: "dockerfile" });
		next({ stdout: '{"path":"/work/app/env.nix","format":"nix"}' });
		await call(C.ENV_SNAPSHOT_EXPORT, { projectPath: "/work/app", snapId: "snap-1", format: "nix" });
		expect([argsOf(0), argsOf(1)]).toEqual([
			["--command", "replay", "--project-path", "/work/app", "--snap-id", "snap-1", "--format", "dockerfile"],
			["--command", "export", "--project-path", "/work/app", "--snap-id", "snap-1", "--format", "nix"],
		]);
	});

	it("refuse a request without its project or snapshot before starting anything", async () => {
		await expect(call(C.ENV_SNAPSHOT_CAPTURE, {})).rejects.toThrow("projectPath is required");
		await expect(call(C.ENV_SNAPSHOT_LIST, {})).rejects.toThrow("projectPath is required");
		await expect(call(C.ENV_SNAPSHOT_REPLAY, { projectPath: "/p" })).rejects.toThrow(
			"projectPath and snapId are required",
		);
		await expect(call(C.ENV_SNAPSHOT_EXPORT, { snapId: "s" })).rejects.toThrow("projectPath and snapId are required");
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("refuse with the runner's error, its exit code, unreadable output or a failure to start", async () => {
		next({ stdout: '{"error":"Unknown snapshot"}', code: 1 });
		await expect(call(C.ENV_SNAPSHOT_LIST, { projectPath: "/p" })).rejects.toThrow("Unknown snapshot");
		next({ stdout: '{"ok":1}', stderr: "Traceback", code: 1 });
		await expect(call(C.ENV_SNAPSHOT_LIST, { projectPath: "/p" })).rejects.toThrow(
			"env_snapshot_runner exited with 1: Traceback",
		);
		next({ stdout: '{"ok":1}', code: 3 });
		await expect(call(C.ENV_SNAPSHOT_LIST, { projectPath: "/p" })).rejects.toThrow(
			'env_snapshot_runner exited with 3: {"ok":1}',
		);
		next({ stdout: "not json" });
		await expect(call(C.ENV_SNAPSHOT_LIST, { projectPath: "/p" })).rejects.toThrow(
			/Failed to parse env_snapshot output: .*\(stdout=not json\)/,
		);
		next({});
		await expect(call(C.ENV_SNAPSHOT_LIST, { projectPath: "/p" })).rejects.toThrow("Failed to parse env_snapshot output");
		next({ error: new Error("ENOENT") });
		await expect(call(C.ENV_SNAPSHOT_LIST, { projectPath: "/p" })).rejects.toThrow("ENOENT");
	});

	it("use the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: '{"snapshots":[]}' });
		await call(C.ENV_SNAPSHOT_LIST, { projectPath: "/p" });
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});
