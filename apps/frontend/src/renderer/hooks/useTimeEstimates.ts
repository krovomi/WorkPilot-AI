/**
 * The time ranges of the open project's cards: the history learned once per
 * board and the project's settings, with `estimate(task)` for one card.
 * Every view (card, detail, sprint, reports) reads it, so a board computes
 * its history once. Engine: `shared/utils/time-ranges.ts`.
 */
import { useCallback, useMemo } from "react";
import type { Task } from "../../shared/types";
import type { ResolvedTimeSettings, TaskTimeEstimate, TimeHistory } from "../../shared/types/time-ranges";
import { buildTimeHistory, estimateTaskTime, resolveTimeSettings } from "../../shared/utils/time-ranges";
import { useProjectStore } from "../stores/project-store";
import { useTaskStore } from "../stores/task-store";

export interface TimeEstimates {
	settings: ResolvedTimeSettings;
	history: TimeHistory;
	estimate: (task: Pick<Task, "metadata">) => TaskTimeEstimate | null;
}

/**
 * One board's settings and history, shared by every card that reads them:
 * each card calls this hook, and a board of hundreds of cards must learn its
 * history once per change of the task list, not once per card.
 */
let lastRaw: unknown;
let lastSettings: ResolvedTimeSettings | undefined;
let lastTasks: readonly Task[] | undefined;
let lastHistory: { settings: ResolvedTimeSettings; history: TimeHistory } | undefined;

function sharedSettings(raw: unknown): ResolvedTimeSettings {
	if (!lastSettings || raw !== lastRaw) {
		lastRaw = raw;
		lastSettings = resolveTimeSettings(raw);
	}
	return lastSettings;
}

function sharedHistory(tasks: readonly Task[], settings: ResolvedTimeSettings): TimeHistory {
	if (!lastHistory || tasks !== lastTasks || settings !== lastHistory.settings) {
		lastTasks = tasks;
		lastHistory = { settings, history: buildTimeHistory(tasks, settings) };
	}
	return lastHistory.history;
}

export function useTimeEstimates(): TimeEstimates {
	const tasks = useTaskStore((s) => s.tasks);
	const raw = useProjectStore((s) => {
		const id = s.activeProjectId || s.selectedProjectId;
		return s.projects.find((project) => project.id === id)?.settings?.timeEstimates;
	});
	const settings = useMemo(() => sharedSettings(raw), [raw]);
	const history = useMemo(() => sharedHistory(tasks, settings), [tasks, settings]);
	const estimate = useCallback((task: Pick<Task, "metadata">) => estimateTaskTime(task, history, settings), [history, settings]);
	return { settings, history, estimate };
}
