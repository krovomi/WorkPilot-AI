/**
 * A server project's time ranges (`shared_board/time_estimates.py`), the same
 * figures the desktop draws on its « Règle des temps ». Minutes, 20th to 80th
 * percentile with the median; never a single number. Only the agents' working
 * time is measured; nothing is counted per person.
 */

export type TimeScenario = "agents" | "mix" | "manual";
export const TIME_SCENARIOS: readonly TimeScenario[] = ["agents", "mix", "manual"];

export interface TimeRange {
	low: number;
	median: number;
	high: number;
}

export type TimeSource = "measured" | "measured_project" | "jira" | "declared" | "scale" | "factor" | "defaults";
export type TimeReliability = "high" | "medium" | "low";

export interface ScenarioTime {
	range: TimeRange;
	source: TimeSource;
	samples: number;
	reliability: TimeReliability;
}

export interface TaskTimeEstimate {
	points: number;
	agents: ScenarioTime & { review: TimeRange };
	mix: ScenarioTime;
	manual: ScenarioTime;
}

export interface CardTime {
	estimate: TaskTimeEstimate | null;
	/** The agents' real minutes once the card is finished. */
	actualMinutes: number | null;
}

export interface CardTimes {
	enabled: boolean;
	hoursPerDay: number;
	cards: Record<string, CardTime>;
}
