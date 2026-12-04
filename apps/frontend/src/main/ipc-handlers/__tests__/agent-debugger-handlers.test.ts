/**
 * Agent debugger: each channel runs the debugger runner once with its action,
 * the session and a JSON payload, and answers the runner's last JSON line, or
 * refuses with its error, its exit code or output it cannot read.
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
import { registerAgentDebuggerHandlers } from "../agent-debugger-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, args?: unknown) => h.handlers.get(channel)?.({}, args);
const backend = path.resolve("/app/frontend", "..", "backend");
const next = (run: FakeRun) => h.spawn.mockImplementationOnce(() => fakeProcess(run));
const ok = () => next({ stdout: '{"ok":true}\n' });

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.app.isPackaged = false;
	registerAgentDebuggerHandlers();
});

describe("agent debugger channels", () => {
	it("run the runner with the action, the session and the payload of each channel", async () => {
		const requests: [string, unknown][] = [
			[C.AGENT_DEBUGGER_ATTACH, { sessionId: "s1" }],
			[C.AGENT_DEBUGGER_DETACH, { sessionId: "s1" }],
			[C.AGENT_DEBUGGER_SET_BREAKPOINT, { sessionId: "s1", breakpoint: { tool: "Bash" } }],
			[C.AGENT_DEBUGGER_REMOVE_BREAKPOINT, { sessionId: "s1", id: "bp-1" }],
			[C.AGENT_DEBUGGER_GET_STATE, { sessionId: "s1" }],
			[C.AGENT_DEBUGGER_LIST_SESSIONS, undefined],
			[
				C.AGENT_DEBUGGER_RESUME,
				{ sessionId: "s1", frameId: "f1", action: "modify", toolInput: { command: "ls" }, reason: "safer" },
			],
		];
		for (const [channel, args] of requests) {
			ok();
			await expect(call(channel, args)).resolves.toEqual({ ok: true });
		}
		const runner = path.resolve(backend, "runners", "agent_debugger_runner.py");
		expect(h.spawn.mock.calls[0]).toEqual([
			"/venv/bin/python",
			[runner, "--action", "attach", "--session-id", "s1", "--payload", "{}"],
			{ cwd: backend, env: { RUNNER: "1" } },
		]);
		expect(
			h.spawn.mock.calls.map(([, args]) => {
				const [, , action, , session, , payload] = args as string[];
				return [action, session, JSON.parse(payload)];
			}),
		).toEqual([
			["attach", "s1", {}],
			["detach", "s1", {}],
			["add_bp", "s1", { tool: "Bash" }],
			["remove_bp", "s1", { id: "bp-1" }],
			["get_state", "s1", {}],
			["list_sessions", "", {}],
			["resume", "s1", { frame_id: "f1", action: "modify", tool_input: { command: "ls" }, reason: "safer" }],
		]);
	});

	it("refuse with the runner's error, its exit code, unreadable output or a failure to start", async () => {
		next({ stdout: '{"error":"Unknown frame"}', code: 1 });
		await expect(call(C.AGENT_DEBUGGER_LIST_SESSIONS)).rejects.toThrow("Unknown frame");
		next({ stdout: '{"ok":true}', stderr: "Traceback", code: 1 });
		await expect(call(C.AGENT_DEBUGGER_LIST_SESSIONS)).rejects.toThrow("runner exit 1: Traceback");
		next({});
		await expect(call(C.AGENT_DEBUGGER_LIST_SESSIONS)).rejects.toThrow("Failed to parse debugger runner output");
		next({ error: new Error("ENOENT") });
		await expect(call(C.AGENT_DEBUGGER_LIST_SESSIONS)).rejects.toThrow("ENOENT");
	});

	it("use the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		ok();
		await call(C.AGENT_DEBUGGER_LIST_SESSIONS);
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});
