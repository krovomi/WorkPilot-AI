/**
 * Mission Control IPC (mission-control-handlers.ts): state, session and
 * agents are proxied to the local backend once checked here; an agent is
 * named by its id, a task is bounded and a project is given by id only.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const handlers = new Map<string, (...args: unknown[]) => unknown>();
vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: (...args: unknown[]) => unknown) => handlers.set(channel, handler),
	},
}));
vi.mock("../../project-store", () => ({
	projectStore: { getProject: (id: string) => (id === "p1" ? { path: "/projects/one" } : undefined) },
}));
vi.mock("../../oneshot-llm", () => ({ runOneShotLLM: vi.fn() }));
const backendFetch = vi.fn();
vi.mock("../_backend-fetch", () => ({ backendFetch: (...args: unknown[]) => backendFetch(...args) }));
const runs = vi.hoisted(() => ({
	start: vi.fn(),
	stop: vi.fn(),
	stopAll: vi.fn(),
}));
vi.mock("../../mission-control/mission-control-runs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("../../mission-control/mission-control-runs")>();
	return {
		...actual,
		startMissionControlAgent: runs.start,
		stopMissionControlRun: runs.stop,
		stopAllMissionControlRuns: runs.stopAll,
	};
});

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerMissionControlHandlers } from "../mission-control-handlers";

const invoke = (channel: string, ...args: unknown[]) => handlers.get(channel)?.({}, ...args);
const lastCall = () => {
	const [path, init] = backendFetch.mock.calls.at(-1) as [string, RequestInit | undefined];
	return { path, method: init?.method, body: init?.body ? JSON.parse(String(init.body)) : undefined };
};
const DOWN = { success: false, error: "Backend unavailable" };

beforeEach(() => {
	backendFetch.mockReset();
	runs.start.mockReset();
	runs.stop.mockReset();
	runs.stopAll.mockReset();
	registerMissionControlHandlers();
});

describe("state and session", () => {
	it("reads the state, or passes the refusal on", async () => {
		backendFetch.mockResolvedValueOnce({ success: true, state: { agents: [] } });
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_GET_STATE)).toEqual({ success: true, data: { agents: [] } });
		expect(lastCall().path).toBe("/api/mission-control/state");
		backendFetch.mockResolvedValueOnce(DOWN);
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_GET_STATE)).toEqual(DOWN);
	});

	it("starts a session under the app's name", async () => {
		backendFetch.mockResolvedValueOnce({ success: true, session: { id: "s" } });
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_START_SESSION)).toEqual({ success: true, data: { id: "s" } });
		expect(lastCall()).toMatchObject({ path: "/api/mission-control/session/start", method: "POST", body: { name: "Mission Control" } });
		backendFetch.mockResolvedValueOnce(DOWN);
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_START_SESSION)).toEqual(DOWN);
	});

	it("stopping the session stops every run first", async () => {
		backendFetch.mockResolvedValueOnce({ success: true });
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_STOP_SESSION)).toEqual({ success: true });
		expect(runs.stopAll).toHaveBeenCalled();
		backendFetch.mockResolvedValueOnce(DOWN);
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_STOP_SESSION)).toEqual(DOWN);
	});
});

describe("agents", () => {
	it("creates a checked agent", async () => {
		backendFetch.mockResolvedValueOnce({ success: true, agent: { id: "a-1" } });
		const created = await invoke(IPC_CHANNELS.MISSION_CONTROL_CREATE_AGENT, {
			name: "  Coder ",
			role: "dev",
			provider: "anthropic",
		});
		expect(created).toEqual({ success: true, data: { id: "a-1" } });
		expect(lastCall().body).toEqual({
			name: "Coder",
			role: "dev",
			provider: "anthropic",
			model: "",
			model_label: "",
			origin: "manual",
			estimated_tokens: 0,
		});
		backendFetch.mockResolvedValueOnce(DOWN);
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_CREATE_AGENT, { name: "x", role: "", provider: "p" })).toEqual(DOWN);
	});

	it.each([
		undefined,
		{ role: "dev", provider: "p" },
		{ name: "x".repeat(201), role: "dev", provider: "p" },
		{ name: "x", role: 3, provider: "p" },
		{ name: "x", role: "dev", provider: "" },
		{ name: "x", role: "dev", provider: "p", model: 1 },
		{ name: "x", role: "dev", provider: "p", modelLabel: {} },
		{ name: "x", role: "dev", provider: "p", origin: "elsewhere" },
	])("refuses an agent it cannot check (%o)", async (agent) => {
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_CREATE_AGENT, agent)).toEqual({ success: false, error: "Invalid agent" });
		expect(backendFetch).not.toHaveBeenCalled();
	});

	it.each([
		[IPC_CHANNELS.MISSION_CONTROL_REMOVE_AGENT, "/api/mission-control/agents/a-1", "DELETE"],
		[IPC_CHANNELS.MISSION_CONTROL_STOP_AGENT, "/api/mission-control/agents/a-1/stop", "POST"],
	])("%s stops the agent's run, by a valid id only", async (channel, path, method) => {
		expect(await invoke(channel, "../a")).toEqual({ success: false, error: "Invalid agent" });
		expect(runs.stop).not.toHaveBeenCalled();
		backendFetch.mockResolvedValueOnce({ success: true });
		expect(await invoke(channel, "a-1")).toEqual({ success: true });
		expect(runs.stop).toHaveBeenCalledWith("a-1");
		expect(lastCall()).toMatchObject({ path, method });
		backendFetch.mockResolvedValueOnce(DOWN);
		expect(await invoke(channel, "a-1")).toEqual(DOWN);
	});
});

describe("starting an agent", () => {
	it("refuses a bad id or a task too long", async () => {
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_START_AGENT, undefined)).toEqual({ success: false, error: "Invalid agent" });
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_START_AGENT, { agentId: "a-1", task: "x".repeat(20_001) })).toEqual({
			success: false,
			error: "Task too long",
		});
		expect(runs.start).not.toHaveBeenCalled();
	});

	it("runs it in the project's folder, found by id only", async () => {
		runs.start.mockResolvedValue({ success: true });
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_START_AGENT, { agentId: "a-1", task: " fix ", projectId: "p1" })).toEqual({
			success: true,
		});
		expect(runs.start.mock.calls[0].slice(1)).toEqual(["a-1", "fix", "/projects/one"]);
		await invoke(IPC_CHANNELS.MISSION_CONTROL_START_AGENT, { agentId: "a-1", projectId: "unknown" });
		await invoke(IPC_CHANNELS.MISSION_CONTROL_START_AGENT, { agentId: "a-1", projectId: 7 });
		expect(runs.start.mock.calls.slice(1).map((call) => call.slice(1))).toEqual([
			["a-1", "", undefined],
			["a-1", "", undefined],
		]);
		runs.start.mockResolvedValue({ success: false, error: "provider_missing" });
		expect(await invoke(IPC_CHANNELS.MISSION_CONTROL_START_AGENT, { agentId: "a-1" })).toEqual({
			success: false,
			error: "provider_missing",
		});
	});
});
