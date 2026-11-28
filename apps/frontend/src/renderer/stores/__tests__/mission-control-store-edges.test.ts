/** @vitest-environment jsdom */
/**
 * The Mission Control store when the backend fails: a session that cannot
 * start, a state read that fails during or before a session, agents that are
 * refused, and the polling started once and ticking on its interval.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useMissionControlStore } from "../mission-control-store";

let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useMissionControlStore.getState();

const state = {
	session: { is_active: true },
	agents: [{ id: "a1" }],
	decision_trees: {},
	recent_events: [],
};

beforeEach(() => {
	useMissionControlStore.setState(useMissionControlStore.getInitialState());
	api = {
		missionControlStartSession: vi.fn().mockResolvedValue({ success: true, data: { id: "s1" } }),
		missionControlStopSession: vi.fn().mockResolvedValue({ success: true }),
		missionControlGetState: vi.fn().mockResolvedValue({ success: true, data: state }),
		missionControlGetMetrics: vi.fn().mockResolvedValue({ success: false }),
		missionControlCreateAgent: vi.fn(),
		missionControlRemoveAgent: vi.fn(),
		missionControlStopAgent: vi.fn(),
	};
	(window as unknown as { electronAPI: unknown }).electronAPI = api;
});

afterEach(async () => {
	store().stopPolling();
	vi.useRealTimers();
});

describe("mission control store, failures", () => {
	it("keeps the error of a session that throws on start", async () => {
		api.missionControlStartSession.mockRejectedValue(new Error("backend down"));
		await store().startSession();
		expect(store().error).toBe("backend down");
		expect(store().isLoading).toBe(false);
		expect(store().isPolling).toBe(false);
	});

	it("reports a failed state read only during a session", async () => {
		api.missionControlGetState.mockResolvedValue({ success: false, error: "unreachable" });
		await store().fetchState();
		expect(store().error).toBeNull();
		useMissionControlStore.setState({ isActive: true });
		await store().fetchState();
		expect(store().error).toBe("unreachable");
		api.missionControlGetState.mockResolvedValue({ success: false });
		await store().fetchState();
		expect(store().error).toBeNull();

		api.missionControlGetState.mockRejectedValue(new Error("socket closed"));
		await store().fetchState();
		expect(store().error).toBe("socket closed");
		useMissionControlStore.setState({ isActive: false, error: null });
		await store().fetchState();
		expect(store().error).toBeNull();
	});

	it("returns no agent when creating one throws", async () => {
		api.missionControlCreateAgent.mockRejectedValue(new Error("no slot"));
		expect(await store().createAgent("A", "coder", "anthropic", "m", "M")).toBeNull();
		expect(store().error).toBe("no slot");
		expect(store().isLoading).toBe(false);
	});

	it("keeps an agent whose removal was refused, and forgets the selected one removed", async () => {
		useMissionControlStore.setState({ agents: [{ id: "a1" }, { id: "a2" }] as never, selectedAgentId: "a1" });
		api.missionControlRemoveAgent.mockResolvedValueOnce({ success: false, error: "running" });
		await store().removeAgent("a1");
		expect(store().agents).toHaveLength(2);
		expect(store().error).toBe("running");
		api.missionControlRemoveAgent.mockResolvedValueOnce({ success: false });
		await store().removeAgent("a1");
		expect(store().error).toBeNull();

		api.missionControlRemoveAgent.mockResolvedValue({ success: true });
		await store().removeAgent("a2");
		expect(store().selectedAgentId).toBe("a1");
		await store().removeAgent("a1");
		expect(store().agents).toEqual([]);
		expect(store().selectedAgentId).toBeNull();
	});

	it("keeps a refused stop's reason and reads the state either way", async () => {
		useMissionControlStore.setState({ isActive: true });
		api.missionControlStopAgent.mockResolvedValueOnce({ success: false, error: "not running" });
		api.missionControlGetState.mockResolvedValueOnce({ success: false, error: "not running" });
		await store().stopAgent("a1");
		expect(store().error).toBe("not running");
		expect(api.missionControlGetState).toHaveBeenCalledTimes(1);
		api.missionControlStopAgent.mockResolvedValueOnce({ success: false });
		await store().stopAgent("a1");
		expect(api.missionControlGetState).toHaveBeenCalledTimes(2);
	});
});

describe("mission control store, polling", () => {
	it("starts one timer, reads the state on each tick, and stops", async () => {
		vi.useFakeTimers();
		store().startPolling();
		store().startPolling();
		expect(api.missionControlGetState).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(store().pollIntervalMs);
		expect(api.missionControlGetState).toHaveBeenCalledTimes(2);
		expect(store().agents).toEqual(state.agents);
		store().stopPolling();
		await vi.advanceTimersByTimeAsync(store().pollIntervalMs * 3);
		expect(api.missionControlGetState).toHaveBeenCalledTimes(2);
		expect(store().isPolling).toBe(false);
	});
});
