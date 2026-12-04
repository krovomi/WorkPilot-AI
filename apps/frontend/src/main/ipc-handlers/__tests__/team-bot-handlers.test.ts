/**
 * Team Bot: the webhook URL is the main process's own, sent to the runner on
 * its stdin with the notification it checked; the run answers the runner's
 * last JSON line, or refuses with its error, its exit code or unreadable output.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	spawn: vi.fn(),
	config: { kind: "slack", webhook_url: "https://hooks.example/T000", enabled: true, tags: [] },
	saved: vi.fn(async (c: unknown) => c),
	stdin: [] as string[],
}));
vi.mock("electron", () => ({
	app: h.app,
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));
vi.mock("../../team-bot-config", () => ({
	readTeamBotConfig: () => h.config,
	maskedTeamBotConfig: () => ({ ...h.config, webhook_url: "••••" }),
	saveTeamBotConfig: h.saved,
}));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "/venv/bin/python" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async (b: string) => ({ BACKEND: b }) }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerTeamBotHandlers } from "../team-bot-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
const backend = path.resolve("/app/frontend", "..", "backend");

function next(run: FakeRun) {
	h.spawn.mockImplementationOnce(() => {
		const proc = fakeProcess(run);
		proc.stdin.end = ((chunk?: string) => {
			if (chunk) h.stdin.push(chunk);
		}) as () => void;
		return proc;
	});
}

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.app.isPackaged = false;
	h.config.webhook_url = "https://hooks.example/T000";
	h.stdin.length = 0;
	registerTeamBotHandlers();
});

describe("team bot configuration", () => {
	it("is read masked and saved through the main's store", async () => {
		await expect(call(C.TEAM_BOT_GET_CONFIG)).resolves.toMatchObject({ webhook_url: "••••" });
		await expect(call(C.TEAM_BOT_SAVE_CONFIG, { kind: "teams" })).resolves.toEqual({ kind: "teams" });
		expect(h.saved).toHaveBeenCalledWith({ kind: "teams" });
	});
});

describe("team bot sends", () => {
	it("hand the stored URL and the notification to the runner on stdin", async () => {
		next({ stdout: 'noise\n{"ok":true}\n' });
		await expect(call(C.TEAM_BOT_SEND, { payload: { title: "Build done", body: "ok" } })).resolves.toEqual({
			ok: true,
		});
		expect(h.spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[path.resolve(backend, "runners", "team_bot_runner.py"), "--action", "send", "--payload", "-"],
			{ cwd: backend, env: { BACKEND: backend }, stdio: ["pipe", "pipe", "pipe"] },
		);
		expect(JSON.parse(h.stdin[0])).toEqual({ config: h.config, payload: { title: "Build done", body: "ok" } });
	});

	it("test the webhook, a skipped send (exit 2) still answering", async () => {
		next({ stdout: '{"ok":false,"skipped":true}', code: 2 });
		await expect(call(C.TEAM_BOT_TEST)).resolves.toEqual({ ok: false, skipped: true });
		expect(h.spawn.mock.calls[0][1]).toContain("test");
		expect(JSON.parse(h.stdin[0])).toEqual({ config: h.config });
	});

	it("refuse a notification without a title, or without a webhook, before starting anything", async () => {
		for (const bad of [null, [], { payload: null }, { payload: [] }, { payload: { title: "" } }, { payload: { title: 3 } }]) {
			await expect(call(C.TEAM_BOT_SEND, bad)).rejects.toThrow("Invalid notification");
		}
		h.config.webhook_url = "";
		await expect(call(C.TEAM_BOT_TEST)).rejects.toThrow("No webhook URL is configured");
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("refuse with the runner's error, its exit code, unreadable output or a failure to start", async () => {
		next({ stdout: '{"error":"403 from Slack"}\n', code: 1 });
		await expect(call(C.TEAM_BOT_TEST)).rejects.toThrow("403 from Slack");
		next({ stdout: '{"ok":true}', stderr: "boom", code: 1 });
		await expect(call(C.TEAM_BOT_TEST)).rejects.toThrow("runner exit 1: boom");
		next({ stdout: "" });
		await expect(call(C.TEAM_BOT_TEST)).rejects.toThrow("Failed to parse team-bot runner output");
		next({ error: new Error("ENOENT") });
		await expect(call(C.TEAM_BOT_TEST)).rejects.toThrow("ENOENT");
	});

	it("use the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: '{"ok":true}' });
		await call(C.TEAM_BOT_TEST);
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});
