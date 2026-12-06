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

export function useTimeEstimates(): TimeEstimates {
	const tasks = useTaskStore((s) => s.tasks);
	const raw = useProjectStore((s) => {
		const id = s.activeProjectId || s.selectedProjectId;
		return s.projects.find((project) => project.id === id)?.settings?.timeEstimates;
	});
	const settings = useMemo(() => resolveTimeSettings(raw), [raw]);
	const history = useMemo(() => buildTimeHistory(tasks, settings), [tasks, settings]);
	const estimate = useCallback((task: Pick<Task, "metadata">) => estimateTaskTime(task, history, settings), [history, settings]);
	return { settings, history, estimate };
}
