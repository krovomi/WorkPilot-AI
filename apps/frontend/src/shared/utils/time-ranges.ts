/**
 * The time-range engine: how long a task would take with the agents alone,
 * for a person helped by an AI, and for a person without AI.
 *
 * Pure and deterministic, no model call: every provider and every stack get
 * the same answer from the same board. Each scenario takes its best source
 * and falls back one step when it lacks history, the range widening as it
 * goes (types and sources: `shared/types/time-ranges.ts`).
 *
 * - Agents: the agents' working time of the project's finished tasks
 *   (`task-run-duration.ts`, machine time), as ratios to a reference curve
 *   by points; the range is the 20th–80th percentile of those ratios, as in
 *   the Smart Estimation calibration (`estimation_calibration/model.py`).
 * - Manual: the time logged on imported Jira issues, else the team's
 *   points-to-hours scale, else WorkPilot's starting scale.
 * - Mix: time declared on tasks done with an AI's help, else the manual
 *   range times the AI-help factor.
 *
 * The Python twin `apps/backend/estimation_calibration/time_ranges.py` gives
 * the same figures for server mode; both are checked against
 * `shared/time-ranges/cases.json`. Design: docs/architecture/task-time-ranges.md.
 */
import { isTaskEffectivelyComplete } from "../progress";
import defaults from "../time-ranges/defaults.json";
import type { Task, TaskCategory } from "../types/task";
import {
	DECLARED_TIME_BRACKETS,
	type DeclaredTimeBracket,
	type RangeHitRate,
	type RangeVerdict,
	type ResolvedTimeSettings,
	SCALE_POINTS,
	type ScenarioTime,
	type TaskTimeEstimate,
	type TimeHistory,
	type TimePair,
	type TimeRange,
	type TimeReliability,
	type TimeSample,
	type TimeSource,
	type TimeTotals,
} from "../types/time-ranges";
import { taskPoints } from "./sprints";
import { taskRunDurations } from "./task-run-duration";

/** The standard normal quantile at 80 %: a 20th–80th range spans ±Z80 σ. */
const Z80 = 0.8416212335729143;
/** Points past Jira's own scale are not read further. */
const MAX_POINTS = 100;
export const MIN_SAMPLES: number = defaults.minSamples;

const pair = (value: readonly number[]): TimePair => [value[0], value[1]];
const DEFAULT_AGENTS: TimePair[] = defaults.agentsMinutes.map(pair);
const DEFAULT_MANUAL: TimePair[] = defaults.manualHours.map(pair);

// ---------------------------------------------------------------- settings

function positive(value: unknown): number | undefined {
	return typeof value === "number" && Number.isFinite(value) && value > 0 ? value : undefined;
}

/** A low / high pair inside [min, max], put in order; `fallback` when unreadable. */
function checkedPair(value: unknown, min: number, max: number, fallback: TimePair): TimePair {
	if (!Array.isArray(value) || value.length !== 2) return fallback;
	const a = positive(value[0]);
	const b = positive(value[1]);
	if (a === undefined || b === undefined) return fallback;
	const clamp = (n: number) => Math.min(max, Math.max(min, n));
	return [clamp(Math.min(a, b)), clamp(Math.max(a, b))];
}

/**
 * The project's settings with every default filled in. Anything unreadable
 * falls back to the default, so a hand-edited file cannot break a board.
 */
export function resolveTimeSettings(raw: unknown): ResolvedTimeSettings {
	const value = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
	const scale = value.manualScale && typeof value.manualScale === "object" ? (value.manualScale as Record<string, unknown>) : {};
	let customScale = false;
	const manualScale = SCALE_POINTS.map((points, index) => {
		const fallback = DEFAULT_MANUAL[index];
		const checked = checkedPair(scale[String(points)], 0.1, 2000, fallback);
		if (checked[0] !== fallback[0] || checked[1] !== fallback[1]) customScale = true;
		return checked;
	});
	const hoursPerDay = positive(value.hoursPerDay);
	return {
		enabled: value.enabled !== false,
		manualScale,
		customScale,
		mixFactor: checkedPair(value.mixFactor, 0.1, 3, pair(defaults.mixFactor)),
		reviewMinutes: checkedPair(value.reviewMinutes, 1, 480, pair(defaults.reviewMinutes)),
		hoursPerDay: hoursPerDay ? Math.min(24, Math.max(1, hoursPerDay)) : defaults.hoursPerDay,
		declareTime: value.declareTime === true,
	};
}

// ------------------------------------------------------------- statistics

/** Python's `statistics.quantiles(data, n=n, method="inclusive")`, at least two values. */
export function quantilesInclusive(values: readonly number[], n: number): number[] {
	const data = [...values].sort((a, b) => a - b);
	const m = data.length - 1;
	const result: number[] = [];
	for (let i = 1; i < n; i++) {
		const j = Math.floor((i * m) / n);
		const delta = i * m - j * n;
		const next = data[Math.min(j + 1, m)];
		result.push((data[j] * (n - delta) + next * delta) / n);
	}
	return result;
}

export function median(values: readonly number[]): number {
	const data = [...values].sort((a, b) => a - b);
	const mid = Math.floor(data.length / 2);
	return data.length % 2 ? data[mid] : (data[mid - 1] + data[mid]) / 2;
}

/** The values inside Tukey's fences, as `estimation_calibration.model.split_outliers`. */
export function splitOutliers(values: readonly number[]): number[] {
	if (values.length < 4) return [...values];
	const [q1, mid, q3] = quantilesInclusive(values, 4);
	const spread = Math.max(q3 - q1, 0.1 * mid);
	const low = q1 - 1.5 * spread;
	const high = q3 + 1.5 * spread;
	return values.filter((v) => low <= v && v <= high);
}

interface Fit {
	low: number;
	median: number;
	high: number;
	samples: number;
}

/** Median and 20th–80th percentile of the ratios, or null below MIN_SAMPLES. */
export function fitRatios(ratios: readonly number[]): Fit | null {
	const kept = splitOutliers(ratios);
	if (kept.length < MIN_SAMPLES) return null;
	const deciles = quantilesInclusive(kept, 10);
	return { low: deciles[1], median: median(kept), high: deciles[7], samples: kept.length };
}

// ------------------------------------------------------------------ scales

/** A table's low / high at any points, interpolated on a log-log scale. */
export function scaleAt(points: number, table: readonly TimePair[]): TimePair {
	const p = Math.min(MAX_POINTS, Math.max(SCALE_POINTS[0], points));
	let i = SCALE_POINTS.findIndex((at, index) => index > 0 && p <= at) - 1;
	if (i < 0) i = SCALE_POINTS.length - 2; // past 13: the last segment, extended
	const p0 = SCALE_POINTS[i];
	const p1 = SCALE_POINTS[i + 1];
	const t = (Math.log(p) - Math.log(p0)) / (Math.log(p1) - Math.log(p0));
	const at = (k: 0 | 1) => Math.exp(Math.log(table[i][k]) + (Math.log(table[i + 1][k]) - Math.log(table[i][k])) * t);
	return [at(0), at(1)];
}

const middle = ([low, high]: TimePair) => Math.sqrt(low * high);
const rangeOf = ([low, high]: TimePair): TimeRange => ({ low, median: middle([low, high]), high });

function reliabilityOf(fit: Fit): TimeReliability {
	return fit.samples >= defaults.highSamples && fit.high / fit.low <= defaults.highWidth ? "high" : "medium";
}

/**
 * The range from samples, as ratios to `reference` (minutes at their points):
 * the same category first, then the whole project. Null without enough.
 */
function calibrated(
	samples: readonly TimeSample[],
	category: TaskCategory | undefined,
	reference: (points: number) => TimePair,
	points: number,
	sources: [TimeSource, TimeSource],
): ScenarioTime | null {
	const ratio = (sample: TimeSample) => sample.minutes / middle(reference(sample.points));
	const scopes: Array<[TimeSample[], TimeSource]> = [
		[category ? samples.filter((sample) => sample.category === category) : [], sources[0]],
		[[...samples], sources[1]],
	];
	for (const [scope, source] of scopes) {
		const fit = fitRatios(scope.map(ratio));
		if (!fit) continue;
		const ref = middle(reference(points));
		return {
			range: { low: ref * fit.low, median: ref * fit.median, high: ref * fit.high },
			source,
			samples: fit.samples,
			reliability: reliabilityOf(fit),
		};
	}
	return null;
}

// ---------------------------------------------------------------- history

/** The minutes a declared bracket stands for: the middle of its bounds. */
export function bracketMinutes(bracket: DeclaredTimeBracket, hoursPerDay: number): number {
	const day = hoursPerDay * 60;
	const bounds: Record<DeclaredTimeBracket, TimePair> = {
		lt30m: [10, 30],
		"30m-1h": [30, 60],
		"1-2h": [60, 120],
		"2-4h": [120, 240],
		"4h-1d": [240, Math.max(240, day)],
		"1-2d": [day, 2 * day],
		"2-5d": [2 * day, 5 * day],
		gt5d: [5 * day, 10 * day],
	};
	return middle(bounds[bracket]);
}

function categoryOf(task: Pick<Task, "metadata">): TaskCategory | undefined {
	return task.metadata?.category || undefined;
}

/** The agents' minutes on a finished task, measured; undefined when unknown. */
export function actualAgentMinutes(task: Pick<Task, "status" | "reviewReason" | "statusHistory">): number | undefined {
	if (!isTaskEffectivelyComplete(task.status, task.reviewReason)) return undefined;
	const { agentMs } = taskRunDurations(task.statusHistory);
	return agentMs && agentMs > 0 ? agentMs / 60_000 : undefined;
}

/** What the engine learns from on a board: finished, estimated tasks only. */
export function buildTimeHistory(tasks: readonly Task[], settings: ResolvedTimeSettings): TimeHistory {
	const history: TimeHistory = { agents: [], manual: [], mix: [] };
	for (const task of tasks) {
		const points = taskPoints(task);
		if (points <= 0) continue;
		const category = categoryOf(task);
		const agents = actualAgentMinutes(task);
		if (agents !== undefined) history.agents.push({ points, category, minutes: agents });
		const jira = positive(task.metadata?.jiraTimeSpentSeconds);
		if (jira !== undefined) history.manual.push({ points, category, minutes: jira / 60 });
		const declared = task.metadata?.declaredTime;
		if (declared && DECLARED_TIME_BRACKETS.includes(declared.bracket) && (declared.mode === "mix" || declared.mode === "manual")) {
			history[declared.mode].push({ points, category, minutes: bracketMinutes(declared.bracket, settings.hoursPerDay) });
		}
	}
	return history;
}

// --------------------------------------------------------------- estimate

/** The three ranges for a card with `points` (and its category), or null without points. */
export function estimateTime(
	points: number,
	category: TaskCategory | undefined,
	history: TimeHistory,
	settings: ResolvedTimeSettings,
): TaskTimeEstimate | null {
	if (!settings.enabled || !(points > 0)) return null;
	const p = Math.min(MAX_POINTS, points);
	const agentsRef = (at: number) => scaleAt(at, DEFAULT_AGENTS);
	const manualRef = (at: number): TimePair => {
		const [low, high] = scaleAt(at, settings.manualScale);
		return [low * 60, high * 60];
	};

	const agents: ScenarioTime = calibrated(history.agents, category, agentsRef, p, ["measured", "measured_project"]) ?? {
		range: rangeOf(agentsRef(p)),
		source: "defaults",
		samples: 0,
		reliability: "low",
	};
	const manual: ScenarioTime = calibrated(history.manual, category, manualRef, p, ["jira", "jira"]) ?? {
		range: rangeOf(manualRef(p)),
		source: settings.customScale ? "scale" : "defaults",
		samples: 0,
		reliability: settings.customScale ? "medium" : "low",
	};
	const [f0, f1] = settings.mixFactor;
	const mix: ScenarioTime = calibrated(history.mix, category, manualRef, p, ["declared", "declared"]) ?? {
		range: { low: manual.range.low * f0, median: manual.range.median * Math.sqrt(f0 * f1), high: manual.range.high * f1 },
		source: "factor",
		samples: 0,
		reliability: "low",
	};
	return { points: p, agents: { ...agents, review: rangeOf(settings.reviewMinutes) }, mix, manual };
}

/** The ranges of one card, read from its points and category. */
export function estimateTaskTime(
	task: Pick<Task, "metadata">,
	history: TimeHistory,
	settings: ResolvedTimeSettings,
): TaskTimeEstimate | null {
	return estimateTime(taskPoints(task), categoryOf(task), history, settings);
}

// ------------------------------------------------------------------ totals

/**
 * The sum of ranges, each read as a log-normal law (20th–80th percentile),
 * summed by Fenton–Wilkinson: errors partly cancel, so the total is narrower
 * than the sum of the bounds, which would be a best case that never happens.
 */
export function sumTimeRanges(ranges: readonly TimeRange[]): TimeRange {
	let mean = 0;
	let variance = 0;
	for (const range of ranges) {
		if (!(range.low > 0 && range.high > 0 && range.median > 0)) continue;
		const sigma = (Math.log(range.high) - Math.log(range.low)) / (2 * Z80);
		const mu = Math.log(range.median);
		const s2 = sigma * sigma;
		mean += Math.exp(mu + s2 / 2);
		variance += (Math.exp(s2) - 1) * Math.exp(2 * mu + s2);
	}
	if (mean <= 0) return { low: 0, median: 0, high: 0 };
	const s2 = Math.log(1 + variance / (mean * mean));
	const mu = Math.log(mean) - s2 / 2;
	const s = Math.sqrt(s2);
	return { low: Math.exp(mu - Z80 * s), median: Math.exp(mu), high: Math.exp(mu + Z80 * s) };
}

/** A set of cards (a sprint) in the three scenarios; cards without points are counted apart. */
export function timeTotals(tasks: readonly Task[], history: TimeHistory, settings: ResolvedTimeSettings): TimeTotals {
	const estimates: TaskTimeEstimate[] = [];
	let unestimated = 0;
	for (const task of tasks) {
		const estimate = estimateTaskTime(task, history, settings);
		if (estimate) estimates.push(estimate);
		else unestimated++;
	}
	const manual = sumTimeRanges(estimates.map((e) => e.manual.range));
	let mix = sumTimeRanges(estimates.map((e) => e.mix.range));
	// With an AI-help factor of at most 1, each card's mix is at most its manual
	// time, so their sums are too: the approximation, which widens the mix by
	// the factor's spread, must not show a mix slower than no AI at all.
	if (settings.mixFactor[1] <= 1) {
		mix = {
			low: Math.min(mix.low, manual.low),
			median: Math.min(mix.median, manual.median),
			high: Math.min(mix.high, manual.high),
		};
	}
	return {
		agents: sumTimeRanges(estimates.map((e) => e.agents.range)),
		mix,
		manual,
		estimated: estimates.length,
		unestimated,
	};
}

/**
 * The time the agents save against a person without AI, in minutes: the
 * manual median minus the agents' real time once known, else their median.
 */
export function timeGain(estimate: Pick<TaskTimeEstimate, "agents" | "manual">, actualAgents?: number): number {
	return Math.max(0, estimate.manual.range.median - (actualAgents ?? estimate.agents.range.median));
}

// ---------------------------------------------------------------- accuracy

export function rangeVerdict(range: TimeRange, actual: number): RangeVerdict {
	if (actual < range.low) return "below";
	return actual > range.high ? "above" : "inside";
}

function finishedAt(task: Pick<Task, "statusHistory">): string {
	const history = task.statusHistory;
	return history?.length ? history[history.length - 1].at : "";
}

/**
 * How often the agents' range held on the last finished tasks. Each task is
 * estimated from the others only, as it would have been before it ran.
 */
export function rangeHitRate(tasks: readonly Task[], settings: ResolvedTimeSettings): RangeHitRate {
	const finished = tasks
		.filter((task) => taskPoints(task) > 0 && actualAgentMinutes(task) !== undefined)
		.sort((a, b) => finishedAt(b).localeCompare(finishedAt(a)))
		.slice(0, defaults.hitRateTasks);
	let inside = 0;
	for (const task of finished) {
		const others = buildTimeHistory(
			tasks.filter((other) => other !== task),
			settings,
		);
		const estimate = estimateTaskTime(task, others, settings);
		const actual = actualAgentMinutes(task);
		if (estimate && actual !== undefined && rangeVerdict(estimate.agents.range, actual) === "inside") inside++;
	}
	return { checked: finished.length, inside };
}

// ------------------------------------------------------------------ display

/** A duration in the unit a person reads: minutes, hours, or working days. */
export type WorkDurationParts =
	| { unit: "minutes"; minutes: number }
	| { unit: "hours"; hours: number }
	| { unit: "days"; days: number };

/**
 * `minutes` rounded for reading: to 5 minutes up to an hour and a half
 * (« 20–75 min » reads better than « 20 min – 1 h »), to half an hour under a
 * working day, to half a day past it (a day is `hoursPerDay` hours).
 */
export function workDurationParts(minutes: number, hoursPerDay: number): WorkDurationParts {
	if (minutes < 87.5) return { unit: "minutes", minutes: Math.max(5, Math.round(minutes / 5) * 5) };
	const hours = minutes / 60;
	if (hours < hoursPerDay - 0.25) return { unit: "hours", hours: Math.max(1.5, Math.round(hours * 2) / 2) };
	return { unit: "days", days: Math.max(1, Math.round((hours / hoursPerDay) * 2) / 2) };
}
