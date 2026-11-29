/**
 * Replay playback: a session plays step by step at the recorded pace (clamped
 * and scaled by the speed), stops on a breakpoint, and can be stepped, jumped,
 * paused, stopped or closed. Loading, heatmap and breakpoint refusals keep the
 * view and say why.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAgentReplayStore } from "../agent-replay-store";

const api = {
	getReplaySession: vi.fn(),
	getReplayHeatmap: vi.fn(),
	compareReplaySessions: vi.fn(),
	addReplayBreakpoint: vi.fn(),
};
const store = () => useAgentReplayStore.getState();

function step(id: string, timestamp: number, is_breakpoint = false) {
	return { id, timestamp, is_breakpoint };
}

function openSession(steps: ReturnType<typeof step>[]) {
	useAgentReplayStore.setState({
		activeSession: { session_id: "s1", steps } as never,
		currentStepIndex: 0,
		selectedStepId: null,
		isPlaying: false,
		playbackTimer: null,
		playbackSpeed: 1,
	});
}

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	vi.stubGlobal("window", { electronAPI: api });
	useAgentReplayStore.setState({
		activeSession: null,
		currentStepIndex: 0,
		selectedStepId: null,
		error: null,
		heatmap: [],
		breakpoints: [],
		comparison: null,
	});
});

afterEach(() => {
	store().pause();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("loading a session", () => {
	it("opens it on the timeline with its breakpoints, none when it has none", async () => {
		api.getReplaySession.mockResolvedValue({
			success: true,
			session: { session_id: "s1", steps: [] },
		});
		const loading = store().loadSession("s1");
		expect(store().activeSessionLoading).toBe(true);
		await loading;
		expect(store()).toMatchObject({
			activeSessionLoading: false,
			breakpoints: [],
			activeTab: "timeline",
		});
		expect(store().activeSession?.session_id).toBe("s1");
	});

	it("shows the refusal and stops loading", async () => {
		api.getReplaySession.mockResolvedValue({ success: false, error: "gone" });
		await store().loadSession("s1");
		expect(store()).toMatchObject({ error: "gone", activeSessionLoading: false });
	});
});

describe("playback", () => {
	it("advances at the recorded pace, clamped between 100 ms and 3 s", () => {
		vi.useFakeTimers();
		// 0 → 0.01 s (below the floor), 0.01 → 10 s (above the ceiling), → 11 s.
		openSession([step("a", 0), step("b", 0.01), step("c", 10), step("d", 11)]);
		store().play();
		expect(store()).toMatchObject({
			isPlaying: true,
			currentStepIndex: 1,
			selectedStepId: "b",
		});
		vi.advanceTimersByTime(99);
		expect(store().currentStepIndex).toBe(1);
		vi.advanceTimersByTime(1);
		expect(store().currentStepIndex).toBe(2);
		vi.advanceTimersByTime(2999);
		expect(store().currentStepIndex).toBe(2);
		vi.advanceTimersByTime(1);
		expect(store().currentStepIndex).toBe(3);
		// The last step reached: the next tick stops the playback.
		vi.advanceTimersByTime(1000);
		expect(store()).toMatchObject({ isPlaying: false, playbackTimer: null });
	});

	it("plays faster at a higher speed", () => {
		vi.useFakeTimers();
		openSession([step("a", 0), step("b", 1), step("c", 2)]);
		store().setPlaybackSpeed(4);
		store().play();
		vi.advanceTimersByTime(250);
		expect(store().currentStepIndex).toBe(2);
	});

	it("stops on a breakpoint", () => {
		vi.useFakeTimers();
		openSession([step("a", 0), step("b", 1), step("c", 2, true), step("d", 3)]);
		store().play();
		vi.advanceTimersByTime(1000);
		expect(store()).toMatchObject({
			currentStepIndex: 2,
			selectedStepId: "c",
			isPlaying: false,
			playbackTimer: null,
		});
		vi.advanceTimersByTime(5000);
		expect(store().currentStepIndex).toBe(2);
	});

	it("does not start without a session or on the last step", () => {
		store().play();
		expect(store().isPlaying).toBe(false);
		openSession([step("a", 0)]);
		store().play();
		expect(store().isPlaying).toBe(false);
	});

	it("halts on pause, and a paused tick does not advance", () => {
		vi.useFakeTimers();
		openSession([step("a", 0), step("b", 1), step("c", 2)]);
		store().play();
		store().pause();
		expect(store()).toMatchObject({ isPlaying: false, playbackTimer: null });
		vi.advanceTimersByTime(5000);
		expect(store().currentStepIndex).toBe(1);
	});

	it("ends a tick that finds playback turned off", () => {
		vi.useFakeTimers();
		openSession([step("a", 0), step("b", 1), step("c", 2)]);
		store().play();
		// Turned off without clearing the timer (another view closing it).
		useAgentReplayStore.setState({ isPlaying: false });
		vi.advanceTimersByTime(1000);
		expect(store()).toMatchObject({ currentStepIndex: 1, playbackTimer: null });
	});

	it("goes back to the first step on stop", () => {
		vi.useFakeTimers();
		openSession([step("a", 0), step("b", 1), step("c", 2)]);
		store().play();
		store().stop();
		expect(store()).toMatchObject({
			isPlaying: false,
			playbackTimer: null,
			currentStepIndex: 0,
			selectedStepId: null,
		});
		// Pause and stop without a timer are harmless.
		store().pause();
		store().stop();
		expect(store().isPlaying).toBe(false);
	});
});

describe("moving through steps", () => {
	it("steps forward and back within the session", () => {
		store().stepForward();
		store().stepBackward();
		expect(store().currentStepIndex).toBe(0);

		openSession([step("a", 0), step("b", 1)]);
		store().stepBackward();
		expect(store().currentStepIndex).toBe(0);
		store().stepForward();
		expect(store()).toMatchObject({ currentStepIndex: 1, selectedStepId: "b" });
		store().stepForward();
		expect(store().currentStepIndex).toBe(1);
		store().stepBackward();
		expect(store()).toMatchObject({ currentStepIndex: 0, selectedStepId: "a" });
	});

	it("jumps only to a step that exists", () => {
		store().goToStep(0);
		expect(store().selectedStepId).toBeNull();
		openSession([step("a", 0), step("b", 1), step("c", 2)]);
		store().goToStep(2);
		expect(store()).toMatchObject({ currentStepIndex: 2, selectedStepId: "c" });
		store().goToStep(-1);
		store().goToStep(3);
		expect(store().currentStepIndex).toBe(2);
	});

	it("selects a step by id, keeping the position for an unknown one", () => {
		openSession([step("a", 0), step("b", 1)]);
		store().selectStep("b");
		expect(store()).toMatchObject({ currentStepIndex: 1, selectedStepId: "b" });
		store().selectStep("zz");
		expect(store()).toMatchObject({ currentStepIndex: 1, selectedStepId: "zz" });
		store().selectStep(null);
		expect(store().selectedStepId).toBeNull();
	});

	it("clears the selection when no session is open", () => {
		useAgentReplayStore.setState({ selectedStepId: "x" });
		store().selectStep("a");
		expect(store().selectedStepId).toBeNull();
	});

	it("switches tabs", () => {
		store().setActiveTab("heatmap");
		expect(store().activeTab).toBe("heatmap");
	});
});

describe("closing", () => {
	it("forgets the session, its playback and its comparison", () => {
		vi.useFakeTimers();
		openSession([step("a", 0), step("b", 1), step("c", 2)]);
		useAgentReplayStore.setState({
			heatmap: [{ file: "x" }] as never,
			comparison: { winner: "a" } as never,
		});
		store().play();
		store().closeSession();
		expect(store()).toMatchObject({
			activeSession: null,
			currentStepIndex: 0,
			isPlaying: false,
			playbackTimer: null,
			selectedStepId: null,
			heatmap: [],
			comparison: null,
			comparisonSessionA: null,
			comparisonSessionB: null,
		});
		vi.advanceTimersByTime(5000);
		expect(store().currentStepIndex).toBe(0);
		store().closeSession();
		expect(store().activeSession).toBeNull();
	});

	it("clears a comparison on its own", () => {
		useAgentReplayStore.setState({
			comparison: { winner: "a" } as never,
			comparisonSessionA: { session_id: "a" } as never,
		});
		store().clearComparison();
		expect(store().comparison).toBeNull();
		expect(store().comparisonSessionA).toBeNull();
	});
});

describe("refusals", () => {
	it("keeps the heatmap it read, and shows why when refused", async () => {
		api.getReplayHeatmap.mockResolvedValueOnce({
			success: true,
			heatmap: [{ file: "a.ts" }],
		});
		await store().fetchHeatmap("s1");
		expect(store().heatmap).toEqual([{ file: "a.ts" }]);

		api.getReplayHeatmap.mockResolvedValueOnce({ success: false, error: "no data" });
		await store().fetchHeatmap("s1");
		expect(store().error).toBe("no data");
		expect(store().heatmap).toEqual([{ file: "a.ts" }]);
	});

	it("stops the comparison spinner on a refusal", async () => {
		api.compareReplaySessions.mockResolvedValue({ success: false, error: "mismatch" });
		await store().compareSessionsAction("a", "b");
		expect(store()).toMatchObject({ error: "mismatch", compareLoading: false });
		expect(store().comparison).toBeNull();
	});

	it("keeps the breakpoints when one cannot be added", async () => {
		api.addReplayBreakpoint.mockResolvedValue({ success: false, error: "bad type" });
		await store().addBreakpoint("s1", "tool", "x > 1");
		expect(api.addReplayBreakpoint).toHaveBeenCalledWith("s1", {
			breakpoint_type: "tool",
			condition: "x > 1",
			description: "",
		});
		expect(store().breakpoints).toEqual([]);
		expect(store().error).toBe("bad type");
	});
});
