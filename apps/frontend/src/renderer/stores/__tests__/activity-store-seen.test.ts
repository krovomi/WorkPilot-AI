/**
 * A visit marks only the unseen entries of that page as read, and leaving
 * every page (no active view) reads nothing.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { useActivityStore } from "../activity-store";

const entry = (id: string, view: "kanban" | "ideation", seen: boolean) => ({
	id,
	view,
	projectId: "p1",
	labelKey: "navigation:activity.kinds.build",
	status: "success" as const,
	startedAt: 1,
	endedAt: 2,
	seen,
});

beforeEach(() => {
	useActivityStore.setState({
		activities: [entry("a", "kanban", false), entry("b", "kanban", true), entry("c", "ideation", false)],
		activeView: null,
		attention: { view: "ideation", status: "success", at: 1 },
	});
});

describe("markViewSeen", () => {
	it("reads the unseen entries of the visited page and keeps the others as they were", () => {
		const before = useActivityStore.getState().activities;
		useActivityStore.getState().markViewSeen("kanban");
		const after = useActivityStore.getState().activities;
		expect(after.map((a) => a.seen)).toEqual([true, true, false]);
		expect(after[1]).toBe(before[1]);
		expect(after[2]).toBe(before[2]);
		// The animation was asking about another page: it stays.
		expect(useActivityStore.getState().attention?.view).toBe("ideation");
	});

	it("answers the animation of the page it visits", () => {
		useActivityStore.getState().setActiveView("ideation");
		expect(useActivityStore.getState().attention).toBeNull();
		expect(useActivityStore.getState().activities[2].seen).toBe(true);
	});

	it("reads nothing when no page is active", () => {
		useActivityStore.getState().setActiveView(null);
		expect(useActivityStore.getState().activeView).toBeNull();
		expect(useActivityStore.getState().activities.map((a) => a.seen)).toEqual([false, true, false]);
	});

	it("clears the animation on demand", () => {
		useActivityStore.getState().clearAttention();
		expect(useActivityStore.getState().attention).toBeNull();
	});
});
