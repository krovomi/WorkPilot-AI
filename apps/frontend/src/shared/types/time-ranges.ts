/**
 * Time ranges of a task: how long it would take with the agents alone, for a
 * person helped by an AI (« mix ») and for a person without AI (« manual »).
 *
 * Every figure is a range in minutes (20th to 80th percentile, with its
 * median), never a single number, and says where it comes from and how much
 * to trust it. Points stay the sprint's unit: a range is derived from a
 * card's points and the project's history, shown beside them.
 *
 * Engine: `shared/utils/time-ranges.ts` (and its Python twin
 * `apps/backend/estimation_calibration/time_ranges.py` for server mode).
 * Design: docs/architecture/task-time-ranges.md.
 */
import type { TaskCategory } from "./task";

/** The three ways a task can be done. */
export const TIME_SCENARIOS = ["agents", "mix", "manual"] as const;
export type TimeScenario = (typeof TIME_SCENARIOS)[number];

/** A range in minutes: 20th percentile, median, 80th percentile. */
export interface TimeRange {
	low: number;
	median: number;
	high: number;
}

/**
 * Where a scenario's range comes from, best first:
 * - `measured`: finished tasks of the same category in this project;
 * - `measured_project`: finished tasks of any category in this project;
 * - `jira`: time logged on the project's Jira issues (manual only);
 * - `declared`: time the team declared on tasks done by hand (mix only);
 * - `scale`: the points-to-hours scale the team set (manual only);
 * - `factor`: the manual range times the AI-help factor (mix only);
 * - `defaults`: WorkPilot's starting values, before any history.
 */
export type TimeSource =
	| "measured"
	| "measured_project"
	| "jira"
	| "declared"
	| "scale"
	| "factor"
	| "defaults";

/** How much to trust a range: `high` needs many close samples, `low` is a guess. */
export type TimeReliability = "high" | "medium" | "low";

export interface ScenarioTime {
	range: TimeRange;
	source: TimeSource;
	/** Tasks the range was calibrated on (0 for a scale or the defaults). */
	samples: number;
	reliability: TimeReliability;
}

export interface TaskTimeEstimate {
	/** The points the ranges were derived from. */
	points: number;
	agents: ScenarioTime & {
		/** The person's review of the agents' pull request, shown apart. */
		review: TimeRange;
	};
	mix: ScenarioTime;
	manual: ScenarioTime;
}

/** One finished task the engine learns from. */
export interface TimeSample {
	points: number;
	category?: TaskCategory;
	minutes: number;
}

/** What the engine learns from, gathered once per board. */
export interface TimeHistory {
	/** Agents' working time of finished tasks (measured, machine time). */
	agents: TimeSample[];
	/** Time logged on imported Jira issues: the team without AI. */
	manual: TimeSample[];
	/** Time declared on tasks a person did with an AI's help. */
	mix: TimeSample[];
}

/**
 * The brackets a person may declare, never exact minutes (GDPR: a coarse,
 * anonymous figure about a task, not a record of someone's day).
 */
export const DECLARED_TIME_BRACKETS = [
	"lt30m",
	"30m-1h",
	"1-2h",
	"2-4h",
	"4h-1d",
	"1-2d",
	"2-5d",
	"gt5d",
] as const;
export type DeclaredTimeBracket = (typeof DECLARED_TIME_BRACKETS)[number];

/**
 * Time a person declared on a finished task, kept on the card without any
 * author. `mix` when they worked with an AI's help, `manual` without.
 */
export interface DeclaredTaskTime {
	mode: "mix" | "manual";
	bracket: DeclaredTimeBracket;
}

/** A low / high pair, as the settings store it. */
export type TimePair = [number, number];

/** The points the scale is set at; other points are interpolated. */
export const SCALE_POINTS = [1, 2, 3, 5, 8, 13] as const;
export type ScalePoint = (typeof SCALE_POINTS)[number];

/** Per-project settings, as stored in the project's settings (all optional). */
export interface TimeEstimateSettings {
	/** Show the ranges at all (default: on). */
	enabled?: boolean;
	/** Hours a person without AI takes, by points (the team's scale). */
	manualScale?: Partial<Record<`${ScalePoint}`, TimePair>>;
	/** The mix range is the manual range times this factor (default 0.5–1.0). */
	mixFactor?: TimePair;
	/** Minutes a person spends reviewing the agents' work (default 10–30). */
	reviewMinutes?: TimePair;
	/** Working hours in a day, for « 1,5 j » (default 7). */
	hoursPerDay?: number;
	/** Let people declare the time they spent on a task (default: off). */
	declareTime?: boolean;
}

/** The settings with every default filled in and every value checked. */
export interface ResolvedTimeSettings {
	enabled: boolean;
	/** Hours, low / high, at each of {@link SCALE_POINTS}. */
	manualScale: TimePair[];
	/** Whether the team changed the scale (its ranges then read « scale »). */
	customScale: boolean;
	mixFactor: TimePair;
	reviewMinutes: TimePair;
	hoursPerDay: number;
	declareTime: boolean;
}

/** A sprint (or any set of cards) in the three scenarios. */
export interface TimeTotals {
	agents: TimeRange;
	mix: TimeRange;
	manual: TimeRange;
	/** Cards that have points and so a range. */
	estimated: number;
	/** Cards without points: not counted. */
	unestimated: number;
}

/** How the agents' real time compares with the range that was shown. */
export type RangeVerdict = "below" | "inside" | "above";

/** How often the agents' range held on the last finished tasks. */
export interface RangeHitRate {
	checked: number;
	inside: number;
}
