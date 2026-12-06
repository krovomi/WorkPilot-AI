import { describe, expect, it } from "vitest";
import cases from "../../time-ranges/cases.json";
import type { Task, TaskStatusTransition } from "../../types/task";
import type { DeclaredTimeBracket, TimeHistory, TimeRange } from "../../types/time-ranges";
import {
	actualAgentMinutes,
	bracketMinutes,
	buildTimeHistory,
	estimateTaskTime,
	estimateTime,
	quantilesInclusive,
	rangeHitRate,
	rangeVerdict,
	resolveTimeSettings,
	scaleAt,
	splitOutliers,
	sumTimeRanges,
	timeGain,
	timeTotals,
	workDurationParts,
} from "../time-ranges";

/** Floats from Python and from JavaScript agree to the last few bits. */
function close(actual: unknown, expected: unknown, path = "$"): void {
	if (typeof expected === "number") {
		expect(typeof actual, path).toBe("number");
		const scale = Math.max(1, Math.abs(expected));
		expect(Math.abs((actual as number) - expected) / scale, path).toBeLessThan(1e-9);
		return;
	}
	if (expected === null || typeof expected !== "object") {
		expect(actual, path).toEqual(expected);
		return;
	}
	expect(actual, path).toBeTypeOf("object");
	const keys = Object.keys(expected as object);
	expect(Object.keys(actual as object).sort(), path).toEqual([...keys].sort());
	for (const key of keys) {
		close((actual as Record<string, unknown>)[key], (expected as Record<string, unknown>)[key], `${path}.${key}`);
	}
}

describe("the golden cases shared with the Python twin", () => {
	for (const item of cases.cases as Array<Record<string, unknown>>) {
		it(String(item.name), () => {
			switch (item.kind) {
				case "estimate":
					close(
						estimateTime(
							item.points as number,
							(item.category as "feature" | null) ?? undefined,
							item.history as TimeHistory,
							resolveTimeSettings(item.settings),
						),
						item.expected,
					);
					break;
				case "settings":
					close(resolveTimeSettings(item.settings), item.expected);
					break;
				case "sum":
					close(sumTimeRanges(item.ranges as TimeRange[]), item.expected);
					break;
				case "bracket":
					close(bracketMinutes(item.bracket as DeclaredTimeBracket, item.hoursPerDay as number), item.expected);
					break;
				default:
					throw new Error(`unknown case kind ${String(item.kind)}`);
			}
		});
	}
});

describe("statistics", () => {
	it("cuts quantiles as Python's statistics.quantiles(method='inclusive')", () => {
		const values = [10, 1, 9, 2, 8, 3, 7, 4, 6, 5];
		close(quantilesInclusive(values, 10), [1.9, 2.8, 3.7, 4.6, 5.5, 6.4, 7.3, 8.2, 9.1]);
		close(quantilesInclusive(values, 4), [3.25, 5.5, 7.75]);
	});

	it("leaves out a value past Tukey's fences, never below four values", () => {
		expect(splitOutliers([1, 1.1, 0.9, 1.05, 12])).toEqual([1, 1.1, 0.9, 1.05]);
		expect(splitOutliers([1, 50, 2])).toEqual([1, 50, 2]);
	});

	it("reads a scale exactly at its points and in between on a log-log line", () => {
		const table: Array<[number, number]> = [[1, 2], [2, 4], [3, 6], [5, 10], [8, 16], [13, 26]];
		close(scaleAt(5, table), [5, 10]);
		close(scaleAt(4, table), [4, 8]);
		close(scaleAt(26, table), [26, 52]);
		close(scaleAt(0.2, table), [1, 2]);
	});
});

// ---------------------------------------------------------------- the board

const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 9, 0) + minutes * 60_000).toISOString();

function ran(agentMinutes: number, startedAt = 0): TaskStatusTransition[] {
	return [
		{ from: null, to: "backlog", at: at(startedAt), actor: "user" },
		{ from: "backlog", to: "in_progress", at: at(startedAt + 1), actor: "user" },
		{ from: "in_progress", to: "human_review", reason: "completed", at: at(startedAt + 1 + agentMinutes), actor: "agent" },
		{ from: "human_review", to: "done", at: at(startedAt + 60 + agentMinutes), actor: "user" },
	];
}

let counter = 0;
function task(fields: {
	points?: number;
	category?: string;
	status?: string;
	history?: TaskStatusTransition[];
	metadata?: Record<string, unknown>;
}): Task {
	counter++;
	return {
		id: `t${counter}`,
		status: fields.status ?? (fields.history ? "done" : "backlog"),
		statusHistory: fields.history,
		metadata: {
			...(fields.points ? { smartEstimate: { complexityScore: fields.points, confidenceLevel: 0.5, riskFactors: [], at: at(0) } } : {}),
			...(fields.category ? { category: fields.category } : {}),
			...fields.metadata,
		},
	} as unknown as Task;
}

const settings = resolveTimeSettings({});

describe("what the engine learns from a board", () => {
	it("keeps the agents' measured time of finished, estimated cards only", () => {
		const finished = task({ points: 3, category: "feature", history: ran(25) });
		const running = task({ points: 3, status: "in_progress", history: ran(25).slice(0, 2) });
		const unestimated = task({ history: ran(25) });
		const history = buildTimeHistory([finished, running, unestimated], settings);
		expect(history.agents).toEqual([{ points: 3, category: "feature", minutes: 25 }]);
		expect(actualAgentMinutes(running)).toBeUndefined();
	});

	it("reads Jira's logged time and declared brackets, and ignores a bracket it does not know", () => {
		const jira = task({ points: 5, metadata: { jiraTimeSpentSeconds: 4 * 3600 } });
		const mix = task({ points: 2, metadata: { declaredTime: { mode: "mix", bracket: "1-2h" } } });
		const manual = task({ points: 2, metadata: { declaredTime: { mode: "manual", bracket: "2-4h" } } });
		const odd = task({ points: 2, metadata: { declaredTime: { mode: "mix", bracket: "3 weeks" } } });
		const history = buildTimeHistory([jira, mix, manual, odd], settings);
		expect(history.manual.map((s) => Math.round(s.minutes))).toEqual([240, Math.round(Math.sqrt(120 * 240))]);
		expect(history.mix.map((s) => Math.round(s.minutes))).toEqual([Math.round(Math.sqrt(60 * 120))]);
	});

	it("estimates a card from its own points and category", () => {
		const card = task({ points: 5, category: "feature" });
		const estimate = estimateTaskTime(card, { agents: [], manual: [], mix: [] }, settings);
		expect(estimate?.points).toBe(5);
		expect(estimate?.agents.source).toBe("defaults");
		expect(estimateTaskTime(task({}), { agents: [], manual: [], mix: [] }, settings)).toBeNull();
	});
});

describe("sprint totals", () => {
	it("adds the estimated cards, counts the others apart, and is narrower than the sum of bounds", () => {
		const cards = [task({ points: 3 }), task({ points: 5 }), task({ points: 8 }), task({})];
		const empty = { agents: [], manual: [], mix: [] };
		const totals = timeTotals(cards, empty, settings);
		expect(totals.estimated).toBe(3);
		expect(totals.unestimated).toBe(1);
		const each = cards.map((card) => estimateTaskTime(card, empty, settings)).filter((e) => e !== null);
		const lows = each.reduce((sum, e) => sum + e.manual.range.low, 0);
		const highs = each.reduce((sum, e) => sum + e.manual.range.high, 0);
		expect(totals.manual.low).toBeGreaterThan(lows);
		expect(totals.manual.high).toBeLessThan(highs);
	});

	it("never shows a mix slower than no AI when the AI-help factor is at most 1", () => {
		const cards = [3, 5, 5, 8, 8, 13, 13].map((points) => task({ points }));
		const empty = { agents: [], manual: [], mix: [] };
		const raw = sumTimeRanges(
			cards.map((card) => estimateTaskTime(card, empty, settings)?.mix.range).filter((r): r is TimeRange => !!r),
		);
		const totals = timeTotals(cards, empty, settings);
		expect(raw.high).toBeGreaterThan(totals.manual.high);
		expect(totals.mix.high).toBe(totals.manual.high);
		expect(totals.mix.low).toBeLessThanOrEqual(totals.manual.low);
		const faster = resolveTimeSettings({ mixFactor: [1.2, 2] });
		const loose = timeTotals(cards, empty, faster);
		expect(loose.mix.high).toBeGreaterThan(loose.manual.high);
	});

	it("says how much the agents save, from their real time once known", () => {
		const estimate = estimateTime(5, undefined, { agents: [], manual: [], mix: [] }, settings);
		if (!estimate) throw new Error("expected an estimate");
		expect(timeGain(estimate)).toBeCloseTo(estimate.manual.range.median - estimate.agents.range.median);
		expect(timeGain(estimate, 20)).toBeCloseTo(estimate.manual.range.median - 20);
		expect(timeGain(estimate, 100_000)).toBe(0);
	});
});

describe("accuracy", () => {
	it("places a real time below, inside or above a range", () => {
		const range = { low: 10, median: 20, high: 40 };
		expect(rangeVerdict(range, 5)).toBe("below");
		expect(rangeVerdict(range, 10)).toBe("inside");
		expect(rangeVerdict(range, 41)).toBe("above");
	});

	it("checks each finished card against a range made without it", () => {
		const regular = [20, 22, 25, 18, 24, 21, 23].map((minutes, i) => task({ points: 3, category: "feature", history: ran(minutes, i * 1000) }));
		const odd = task({ points: 3, category: "feature", history: ran(300, 9000) });
		const rate = rangeHitRate([...regular, odd], settings);
		expect(rate.checked).toBe(8);
		// The odd one is out of its range; the regular ones mostly in.
		expect(rate.inside).toBeGreaterThanOrEqual(3);
		expect(rate.inside).toBeLessThan(8);
	});
});

describe("workDurationParts", () => {
	it.each([
		[3, { unit: "minutes", minutes: 5 }],
		[22, { unit: "minutes", minutes: 20 }],
		[58, { unit: "minutes", minutes: 60 }],
		[80, { unit: "minutes", minutes: 80 }],
		[100, { unit: "hours", hours: 1.5 }],
		[6.8 * 60, { unit: "days", days: 1 }],
		[11 * 60, { unit: "days", days: 1.5 }],
	])("reads %d minutes as %o (7 h days)", (minutes, parts) => {
		expect(workDurationParts(minutes, 7)).toEqual(parts);
	});
});

describe("resolveTimeSettings", () => {
	it("marks a scale the team changed, and only then", () => {
		expect(resolveTimeSettings({}).customScale).toBe(false);
		expect(resolveTimeSettings({ manualScale: { "1": [1, 2] } }).customScale).toBe(false);
		expect(resolveTimeSettings({ manualScale: { "1": [1, 3] } }).customScale).toBe(true);
	});
});
