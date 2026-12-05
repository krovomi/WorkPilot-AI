/**
 * The Replay view's actions through main: a deleted session leaves the list
 * (and the view when it was open), two sessions are compared, a breakpoint is
 * removed; a refusal keeps everything and shows why.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentReplayStore } from "../agent-replay-store";

const api = {
	deleteReplaySession: vi.fn(),
	compareReplaySessions: vi.fn(),
	removeReplayBreakpoint: vi.fn(),
};
const store = () => useAgentReplayStore.getState();

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	vi.stubGlobal("window", { electronAPI: api });
	useAgentReplayStore.setState({
		sessions: [{ session_id: "a1" }, { session_id: "b2" }] as never,
		activeSession: { session_id: "a1" } as never,
		breakpoints: [{ id: "bp1" }, { id: "bp2" }] as never,
		comparison: null,
		error: null,
	});
});

describe("agent replay store, actions", () => {
	it("deletes a session and closes it when it was open", async () => {
		api.deleteReplaySession.mockResolvedValue({ success: true });
		await store().deleteSession("b2");
		expect(store().sessions.map((s) => s.session_id)).toEqual(["a1"]);
		expect(store().activeSession?.session_id).toBe("a1");
		await store().deleteSession("a1");
		expect(store().sessions).toEqual([]);
		expect(store().activeSession).toBeNull();
		expect(api.deleteReplaySession).toHaveBeenCalledWith("a1");
	});

	it("keeps a session whose deletion was refused", async () => {
		api.deleteReplaySession.mockResolvedValue({ success: false, error: "Session in use" });
		await store().deleteSession("a1");
		expect(store().sessions).toHaveLength(2);
		expect(store().error).toBe("Session in use");
	});

	it("compares two sessions and opens the comparison", async () => {
		api.compareReplaySessions.mockResolvedValue({
			success: true,
			comparison: { winner: "a" },
			session_a: { session_id: "a1" },
			session_b: { session_id: "b2" },
		});
		await store().compareSessionsAction("a1", "b2");
		expect(api.compareReplaySessions).toHaveBeenCalledWith("a1", "b2");
		expect(store().comparison).toEqual({ winner: "a" });
		expect(store().activeTab).toBe("compare");
		expect(store().compareLoading).toBe(false);

		api.compareReplaySessions.mockResolvedValue({ success: false, error: "Unknown session" });
		await store().compareSessionsAction("a1", "zz");
		expect(store().error).toBe("Unknown session");
		expect(store().compareLoading).toBe(false);
	});

	it("removes a breakpoint, and keeps it when the backend refuses", async () => {
		api.removeReplayBreakpoint.mockResolvedValueOnce({ success: true });
		await store().removeBreakpoint("a1", "bp1");
		expect(store().breakpoints).toEqual([{ id: "bp2" }]);
		expect(api.removeReplayBreakpoint).toHaveBeenCalledWith("a1", "bp1");

		api.removeReplayBreakpoint.mockResolvedValueOnce({ success: false, error: "No such breakpoint" });
		await store().removeBreakpoint("a1", "bp2");
		expect(store().breakpoints).toEqual([{ id: "bp2" }]);
		expect(store().error).toBe("No such breakpoint");
	});
});
