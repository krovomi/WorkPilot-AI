/**
 * What every view of one task's time reads: its three ranges, the agents'
 * real time once it is finished, their time so far while they work, and how
 * the real time compares with the range. Shared by the card's ruler, its
 * hover preview, the « Temps estimé » card of the task detail, the list
 * column and the timeline tooltip. Design: docs/architecture/task-time-ranges.md.
 */
import type { TFunction } from "i18next";
import { useEffect, useState } from "react";
import type { Task } from "../../../shared/types";
import type { RangeVerdict, ResolvedTimeSettings, TaskTimeEstimate, TimeScenario } from "../../../shared/types/time-ranges";
import { taskPoints } from "../../../shared/utils/sprints";
import { actualAgentMinutes, rangeVerdict } from "../../../shared/utils/time-ranges";
import { useTimeEstimates } from "../../hooks/useTimeEstimates";
import { formatTimeRange, formatWorkDuration } from "./time-range-format";

const WORKING: ReadonlySet<string> = new Set(["in_progress", "ai_review"]);

/** How often the live dot moves while the agents work. */
export const LIVE_TICK_MS = 30_000;

/**
 * The agents' minutes so far on a task they are working on now: every
 * finished working stretch of its history plus the open one up to `now`.
 * Undefined when the task is not working or its history does not show when
 * the open stretch began (a task older than the history).
 */
export function liveAgentMinutes(task: Pick<Task, "status" | "statusHistory">, now: number): number | undefined {
	const history = task.statusHistory;
	if (!WORKING.has(task.status) || !history?.length) return undefined;
	const last = history[history.length - 1];
	const openedAt = Date.parse(last.at);
	if (!WORKING.has(last.to) || Number.isNaN(openedAt)) return undefined;
	let ms = Math.max(0, now - openedAt);
	for (let i = 0; i < history.length - 1; i++) {
		if (!WORKING.has(history[i].to)) continue;
		const start = Date.parse(history[i].at);
		const end = Date.parse(history[i + 1].at);
		if (!Number.isNaN(start) && !Number.isNaN(end) && end >= start) ms += end - start;
	}
	return ms / 60_000;
}

/** Whether two versions of a task give the same ranges (the card's memo). */
export function sameTimeInputs(prev: Task, next: Task): boolean {
	return (
		taskPoints(prev) === taskPoints(next) &&
		prev.metadata?.category === next.metadata?.category &&
		prev.statusHistory?.length === next.statusHistory?.length
	);
}

export interface TaskTime {
	estimate: TaskTimeEstimate;
	settings: ResolvedTimeSettings;
	/** The agents' measured time once the task is finished. */
	actual?: number;
	/** The agents' time so far while they work (moves every {@link LIVE_TICK_MS}). */
	live?: number;
	/** The real time against the agents' range, once finished. */
	verdict?: RangeVerdict;
}

/** The current time, ticking only while `active`: a card at rest costs nothing. */
function useNow(active: boolean): number {
	const [now, setNow] = useState(() => Date.now());
	useEffect(() => {
		if (!active) return;
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), LIVE_TICK_MS);
		return () => clearInterval(timer);
	}, [active]);
	return now;
}

/** One task's time, or null when it has no points or the project turned ranges off. */
export function useTaskTime(task: Task): TaskTime | null {
	const { estimate, settings } = useTimeEstimates();
	const working = WORKING.has(task.status);
	const now = useNow(working);
	const value = estimate(task);
	if (!value) return null;
	const actual = actualAgentMinutes(task);
	return {
		estimate: value,
		settings,
		actual,
		live: working ? liveAgentMinutes(task, now) : undefined,
		verdict: actual !== undefined ? rangeVerdict(value.agents.range, actual) : undefined,
	};
}

/** The three ranges in one sentence, for a tooltip: « Agents seuls 25–50 min · … ». */
export function timeSummary(time: Pick<TaskTime, "estimate" | "settings" | "actual" | "verdict">, t: TFunction, language: string): string {
	const range = (scenario: TimeScenario) =>
		formatTimeRange(time.estimate[scenario].range, time.settings.hoursPerDay, t, language);
	const ranges = t("tasks:timeEstimate.summary", { agents: range("agents"), mix: range("mix"), manual: range("manual") });
	if (time.actual === undefined || !time.verdict) return ranges;
	const actual = formatWorkDuration(time.actual, time.settings.hoursPerDay, t, language);
	return `${ranges} ${t(`tasks:timeEstimate.actualSentence.${time.verdict}`, { actual })}`;
}
