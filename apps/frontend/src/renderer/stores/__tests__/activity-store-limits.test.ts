/**
 * Activity registry limits: only the fifty most recent finished jobs are kept
 * (running ones always stay), and a badge counts every job at its worst
 * state, on one menu entry or across a collapsed group.
 */
import { beforeEach, describe, expect, it } from "vitest";
import { type Activity, selectGroupBadge, selectViewBadge, startActivity, useActivityStore } from "../activity-store";

const job = (id: string, status: Activity["status"], view = "kanban", endedAt = 0): Activity =>
	({ id, view, projectId: "p1", labelKey: "k", status, startedAt: 0, endedAt, seen: false }) as Activity;

beforeEach(() => useActivityStore.setState({ activities: [], activeView: null, attention: null }));

describe("finished jobs kept", () => {
	it("are the fifty most recent, with every running job", () => {
		const finished = Array.from({ length: 51 }, (_, i) => job(`f${i}`, "success", "kanban", i + 1));
		useActivityStore.setState({ activities: [job("r0", "running"), ...finished] });
		startActivity({ id: "r1", view: "ideation" as never, projectId: "p1", labelKey: "k" });
		const ids = useActivityStore.getState().activities.map((a) => a.id);
		expect(ids).toHaveLength(52);
		expect(ids).toContain("r0");
		expect(ids).toContain("r1");
		expect(ids).not.toContain("f0");
		expect(ids).toContain("f1");
	});
});

describe("badges", () => {
	it("count every job at the worst state of a menu entry", () => {
		const jobs = [job("a", "error"), job("b", "success"), job("c", "error"), job("d", "running")];
		expect(selectViewBadge(jobs, "kanban" as never, "p1")).toMatchObject({ status: "error", count: 2, activity: { id: "a" } });
	});

	it("add up entries that share the worst state of a group", () => {
		const jobs = [job("a", "error", "kanban"), job("b", "error", "ideation"), job("c", "error", "ideation"), job("d", "success", "insights")];
		const views = ["insights", "kanban", "ideation"] as never;
		expect(selectGroupBadge(jobs, views, "p1")).toMatchObject({ status: "error", count: 3, activity: { id: "a" } });
	});
});
