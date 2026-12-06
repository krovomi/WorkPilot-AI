/**
 * Time ranges read at the scale of a sprint and of the board's reports:
 * what a sprint stands for in the three scenarios (agents alone, a person
 * helped by an AI, a person without AI), how well the agents' ranges held on
 * the finished tasks (« Estimé contre réel »), and the time the agents saved
 * week by week (« Temps gagné »).
 *
 * Pure functions over the engine of `shared/utils/time-ranges.ts`: points
 * stay the sprint's unit, these figures are read beside them. Tasks, never
 * people: nothing here is split by member (GDPR).
 *
 * Design: docs/architecture/task-time-ranges.md (lot 3).
 */
import type { Task, TaskStatusTransition } from "../../shared/types";
import type {
	RangeVerdict,
	TaskTimeEstimate,
	ResolvedTimeSettings,
	TimeHistory,
	TimeRange,
	TimeTotals,
} from "../../shared/types/time-ranges";
import { isTaskDone, taskPoints } from "../../shared/utils/sprints";
import {
	actualAgentMinutes,
	buildTimeHistory,
	estimateTaskTime,
	rangeVerdict,
	timeGain,
	timeTotals,
} from "../../shared/utils/time-ranges";
import defaults from "../../shared/time-ranges/defaults.json";
import { dayKey, doneTime, time } from "./kanban-reports";

// ---------------------------------------------------------------- sprint

export interface SprintTime {
	totals: TimeTotals;
	/** Minutes the agents save against a person without AI (medians), 0 at least. */
	gain: number;
}

/**
 * A set of cards (a sprint, or what is left of it) in the three scenarios,
 * summed as the engine sums them (log-normal, not bound by bound), and the
 * time the agents would save on it.
 */
export function sprintTime(tasks: readonly Task[], history: TimeHistory, settings: ResolvedTimeSettings): SprintTime {
	const totals = timeTotals(tasks, history, settings);
	return { totals, gain: Math.max(0, totals.manual.median - totals.agents.median) };
}

/** The cards of a sprint still to finish (all of them before it starts). */
export function sprintCardsLeft(tasks: readonly Task[], sprintId: string): Task[] {
	return tasks.filter((task) => task.metadata?.sprintId === sprintId && !isTaskDone(task));
}

// ------------------------------------------------------- estimated vs real

export interface EstimateCheck {
	task: Task;
	/** The agents' range the task would have had before it ran. */
	range: TimeRange;
	/** The agents' measured minutes. */
	actual: number;
	verdict: RangeVerdict;
}

/**
 * When a task with measured agents' time last changed: its history's last
 * entry (a measured time needs a history, `actualAgentMinutes`).
 */
function lastChangeAt(task: Task): string {
	const history = task.statusHistory as TaskStatusTransition[];
	return history[history.length - 1].at;
}

/**
 * The last finished tasks (as many as `rangeHitRate` checks, latest first),
 * each estimated from the others only, as it would have been before it ran,
 * with its measured time. Its `inside` count is `rangeHitRate`'s.
 */
export function estimatedVsActual(tasks: readonly Task[], settings: ResolvedTimeSettings): EstimateCheck[] {
	if (!settings.enabled) return [];
	const finished = tasks
		.filter((task) => taskPoints(task) > 0 && actualAgentMinutes(task) !== undefined)
		.sort((a, b) => lastChangeAt(b).localeCompare(lastChangeAt(a)))
		.slice(0, defaults.hitRateTasks);
	return finished.map((task) => {
		const others = buildTimeHistory(
			tasks.filter((other) => other !== task),
			settings,
		);
		// Both are known: the ranges are on, the task has points and a measured time.
		const { range } = (estimateTaskTime(task, others, settings) as TaskTimeEstimate).agents;
		const actual = actualAgentMinutes(task) as number;
		return { task, range, actual, verdict: rangeVerdict(range, actual) };
	});
}

/** A 20th–80th percentile range holds about 60 % of the time when it is right. */
export const TARGET_HIT_RATE = 0.6;

/**
 * What the hit rate says about the ranges: too `wide` well above the target
 * (they will narrow with history), too `narrow` well below, else `right`.
 * Null below a handful of checks, where a rate means nothing yet.
 */
export function hitRateReading(inside: number, checked: number): "wide" | "right" | "narrow" | null {
	if (checked < defaults.minSamples) return null;
	const rate = inside / checked;
	if (rate > TARGET_HIT_RATE + 0.2) return "wide";
	if (rate < TARGET_HIT_RATE - 0.2) return "narrow";
	return "right";
}

// -------------------------------------------------------------- time saved

export interface SavedWeek {
	/** The Monday that starts the week, `YYYY-MM-DD`. */
	week: string;
	/** Finished tasks with measured agents' time and points. */
	tasks: number;
	/** The agents' measured minutes. */
	agents: number;
	/** What the same tasks would take a person without AI (medians). */
	manual: number;
	/** `manual − agents`, task by task, never below 0. */
	gain: number;
}

export interface TimeSaved {
	weeks: SavedWeek[];
	total: Omit<SavedWeek, "week">;
}

/**
 * The time the agents saved on the tasks finished in the last `weeks` weeks
 * (Monday to Sunday, oldest first): their measured time against the median
 * of a person without AI, by `timeGain`.
 */
export function timeSaved(
	tasks: readonly Task[],
	history: TimeHistory,
	settings: ResolvedTimeSettings,
	now: number,
	weeks = 8,
): TimeSaved {
	const monday = new Date(now);
	monday.setHours(0, 0, 0, 0);
	monday.setDate(monday.getDate() - ((monday.getDay() + 6) % 7));
	const starts = Array.from({ length: weeks }, (_, index) => {
		const start = new Date(monday);
		start.setDate(start.getDate() - 7 * (weeks - 1 - index));
		return start.getTime();
	});
	const rows: SavedWeek[] = starts.map((start) => ({ week: dayKey(start), tasks: 0, agents: 0, manual: 0, gain: 0 }));
	const total = { tasks: 0, agents: 0, manual: 0, gain: 0 };
	if (settings.enabled) {
		for (const task of tasks) {
			const actual = actualAgentMinutes(task);
			if (actual === undefined) continue;
			const estimate = estimateTaskTime(task, history, settings);
			if (!estimate) continue;
			const done = doneTime(task) ?? time(lastChangeAt(task));
			if (done === null || done < starts[0] || done > now) continue;
			let index = starts.length - 1;
			while (index > 0 && starts[index] > done) index--;
			const row = rows[index];
			const manual = estimate.manual.range.median;
			const gain = timeGain(estimate, actual);
			for (const sum of [row, total]) {
				sum.tasks++;
				sum.agents += actual;
				sum.manual += manual;
				sum.gain += gain;
			}
		}
	}
	return { weeks: rows, total };
}
