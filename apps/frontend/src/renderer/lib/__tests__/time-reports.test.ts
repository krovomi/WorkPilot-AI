import { describe, expect, it } from "vitest";
import {
	buildTimeHistory,
	rangeHitRate,
	resolveTimeSettings,
	timeTotals,
} from "../../../shared/utils/time-ranges";
import {
	estimatedVsActual,
	hitRateReading,
	sprintCardsLeft,
	sprintTime,
	timeSaved,
} from "../time-reports";
import { card, ran } from "./time-board";

const settings = resolveTimeSettings({});
const off = resolveTimeSettings({ enabled: false });

/** Ten finished 3-point features, the agents taking 20 to 47 minutes, a day apart. */
function finishedBoard() {
	return Array.from({ length: 10 }, (_, index) =>
		card({ points: 3, category: "feature", history: ran(20 + index * 3, index * 24 * 60) }),
	);
}

describe("a sprint in time", () => {
	it("sums the sprint's cards as the engine does and counts the gain on the medians", () => {
		const board = finishedBoard();
		const history = buildTimeHistory(board, settings);
		const sprint = [card({ points: 5, sprintId: "sp" }), card({ points: 3, sprintId: "sp" }), card({ sprintId: "sp" })];
		const time = sprintTime(sprint, history, settings);
		expect(time.totals).toEqual(timeTotals(sprint, history, settings));
		expect(time.totals.estimated).toBe(2);
		expect(time.totals.unestimated).toBe(1);
		expect(time.gain).toBeCloseTo(time.totals.manual.median - time.totals.agents.median);
		expect(time.gain).toBeGreaterThan(0);
	});

	it("has no gain on a sprint without estimated cards", () => {
		const time = sprintTime([card({ sprintId: "sp" })], buildTimeHistory([], settings), settings);
		expect(time.totals.estimated).toBe(0);
		expect(time.gain).toBe(0);
	});

	it("keeps what is left of a sprint: its cards not done", () => {
		const open = card({ points: 3, sprintId: "sp", status: "in_progress" });
		const done = card({ points: 3, sprintId: "sp", status: "done" });
		const elsewhere = card({ points: 3, sprintId: "other" });
		expect(sprintCardsLeft([open, done, elsewhere], "sp")).toEqual([open]);
	});
});

describe("estimated against actual", () => {
	it("checks the last finished cards as rangeHitRate does, latest first", () => {
		const board = finishedBoard();
		// One card far off its range, and cards that never ran or have no points.
		board.push(card({ points: 3, category: "feature", history: ran(600, 20 * 24 * 60) }));
		board.push(card({ points: 3 }), card({ history: ran(30) }));
		const checks = estimatedVsActual(board, settings);
		const hits = rangeHitRate(board, settings);
		expect(checks).toHaveLength(hits.checked);
		expect(checks.filter((check) => check.verdict === "inside")).toHaveLength(hits.inside);
		expect(checks[0].actual).toBe(600);
		expect(checks[0].verdict).toBe("above");
		for (const check of checks) expect(check.range.low).toBeLessThanOrEqual(check.range.high);
	});

	it("checks nothing while the ranges are off", () => {
		expect(estimatedVsActual(finishedBoard(), off)).toEqual([]);
	});

	it("reads the hit rate against the 60 % a 20th–80th range aims for", () => {
		expect(hitRateReading(3, 4)).toBeNull();
		expect(hitRateReading(10, 10)).toBe("wide");
		expect(hitRateReading(6, 10)).toBe("right");
		expect(hitRateReading(1, 10)).toBe("narrow");
	});
});

describe("time saved", () => {
	const now = Date.parse("2026-12-14T12:00:00Z");

	it("adds the agents' measured time and the manual median by week, never a negative gain", () => {
		const board = finishedBoard();
		const history = buildTimeHistory(board, settings);
		const saved = timeSaved(board, history, settings, now);
		expect(saved.weeks).toHaveLength(8);
		expect(saved.total.tasks).toBe(10);
		expect(saved.weeks.reduce((sum, week) => sum + week.tasks, 0)).toBe(10);
		expect(saved.total.agents).toBeCloseTo(board.reduce((sum, _, index) => sum + 20 + index * 3, 0));
		expect(saved.total.gain).toBeCloseTo(saved.total.manual - saved.total.agents);
		for (const week of saved.weeks) expect(week.gain).toBeGreaterThanOrEqual(0);
	});

	it("dates a card finished in review by its last change, and leaves out one without points or a readable date", () => {
		const inReview = card({ points: 3, status: "human_review", history: ran(25, 10 * 24 * 60).slice(0, 3) });
		(inReview as { reviewReason?: string }).reviewReason = "completed";
		const unestimated = card({ history: ran(25, 10 * 24 * 60) });
		const undated = card({ points: 3, history: ran(25, 10 * 24 * 60) });
		const history = undated.statusHistory ?? [];
		history[history.length - 1] = { ...history[history.length - 1], at: "not a date" };
		const saved = timeSaved([inReview, unestimated, undated], buildTimeHistory([], settings), settings, now);
		expect(saved.total.tasks).toBe(1);
		expect(saved.total.agents).toBeCloseTo(25);
	});

	it("leaves out cards finished before the weeks shown, and everything when the ranges are off", () => {
		const board = finishedBoard();
		const history = buildTimeHistory(board, settings);
		const later = Date.parse("2027-06-01T12:00:00Z");
		expect(timeSaved(board, history, settings, later).total.tasks).toBe(0);
		expect(timeSaved(board, history, off, now).total.tasks).toBe(0);
	});
});
