/**
 * Hold a task's live « Changements » while a view shows it, and feed the
 * activity rail from each read. Several views (the tab label, the tab) may
 * use it for the same task: the watch is shared and recording is idempotent.
 */
import { useEffect } from "react";
import type { Subtask } from "../../../../shared/types";
import type { TaskChangesSnapshot } from "../../../../shared/types/task-changes";
import {
	recordChangesRead,
	recordSubtasks,
} from "../../../stores/task-changes-activity-store";
import {
	retainTaskChanges,
	useTaskChangesStore,
} from "../../../stores/task-changes-store";

export interface TaskChangesView {
	snapshot: TaskChangesSnapshot | undefined;
	/** The watch could not start (unknown task, bridge refused). */
	error: string | undefined;
}

export function useTaskChanges(
	taskId: string,
	subtasks: Pick<Subtask, "id" | "title" | "status">[],
): TaskChangesView {
	useEffect(() => retainTaskChanges(taskId), [taskId]);

	const snapshot = useTaskChangesStore((s) => s.byTask[taskId]);
	const error = useTaskChangesStore((s) => s.errors[taskId]);

	useEffect(() => {
		if (snapshot) recordChangesRead(taskId, snapshot);
	}, [taskId, snapshot]);

	// By value: the task object is replaced on every progress event.
	const planKey = JSON.stringify(
		subtasks.map((s) => ({ id: s.id, status: s.status, title: s.title })),
	);
	useEffect(() => {
		recordSubtasks(
			taskId,
			JSON.parse(planKey) as Pick<Subtask, "id" | "title" | "status">[],
		);
	}, [taskId, planKey]);

	return { snapshot, error };
}
