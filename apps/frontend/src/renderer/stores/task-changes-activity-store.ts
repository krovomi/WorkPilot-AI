/**
 * What the « Changements » tab's activity rail shows: the files the agent
 * created, changed or put back, and the subtasks it finished, as the live
 * reads of `task-changes-store.ts` reveal them.
 *
 * Nothing is read from disk here: each new read of a task is compared with
 * the one before it (`activityBetween`). Recording is idempotent, so the tab
 * label and the tab itself may both record the same read. The log lives as
 * long as the window, bounded per task and in number of tasks.
 */
import { create } from "zustand";
import type { Subtask } from "../../shared/types";
import type { TaskChangesSnapshot } from "../../shared/types/task-changes";
import {
	type ActivityEvent,
	activityBetween,
	MAX_ACTIVITY,
	subtasksCompleted,
} from "../components/task-detail/task-changes/changes-view-model";

/** Most tasks whose log is kept; the oldest is dropped first. */
export const MAX_ACTIVITY_TASKS = 20;

interface ActivityState {
	/** taskId → its events, newest first. */
	byTask: Record<string, ActivityEvent[]>;
}

export const useTaskChangesActivityStore = create<ActivityState>(() => ({
	byTask: {},
}));

const lastRead = new Map<string, TaskChangesSnapshot>();
const lastPlan = new Map<string, Pick<Subtask, "id" | "status">[]>();

function push(taskId: string, events: ActivityEvent[]): void {
	if (events.length === 0) return;
	useTaskChangesActivityStore.setState((state) => {
		// Each read and each look at the plan is recorded once (see below),
		// so its events are new.
		const byTask = { ...state.byTask };
		// Re-inserting moves the task to the end: the first key is the oldest.
		const previous = byTask[taskId] ?? [];
		delete byTask[taskId];
		byTask[taskId] = [...events, ...previous].slice(0, MAX_ACTIVITY);
		const ids = Object.keys(byTask);
		for (const id of ids.slice(0, Math.max(0, ids.length - MAX_ACTIVITY_TASKS))) {
			delete byTask[id];
		}
		return { byTask };
	});
}

/** Record a new read of `taskId`; an older or already seen read is ignored. */
export function recordChangesRead(taskId: string, snapshot: TaskChangesSnapshot): void {
	const before = lastRead.get(taskId);
	if (before && before.updatedAt >= snapshot.updatedAt) return;
	lastRead.set(taskId, snapshot);
	push(taskId, activityBetween(before, snapshot));
}

/** Record the plan's subtasks as they are now; a newly completed one is an event. */
export function recordSubtasks(
	taskId: string,
	subtasks: Pick<Subtask, "id" | "title" | "status">[],
	at: string = new Date().toISOString(),
): void {
	const before = lastPlan.get(taskId);
	lastPlan.set(
		taskId,
		subtasks.map((s) => ({ id: s.id, status: s.status })),
	);
	push(taskId, subtasksCompleted(before, subtasks, at));
}

/** Test seam: forget every log. */
export function resetTaskChangesActivityForTests(): void {
	lastRead.clear();
	lastPlan.clear();
	useTaskChangesActivityStore.setState({ byTask: {} });
}
