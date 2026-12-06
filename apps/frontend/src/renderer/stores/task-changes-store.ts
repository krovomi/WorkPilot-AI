/**
 * The live « Changements » of the tasks someone is looking at: the future
 * PR's files, read by the main process from each task's worktree and pushed
 * again while the agent writes.
 *
 * A view calls `retainTaskChanges(taskId)` while it shows a task and the
 * release it got back when it stops; the watch in the main process lives as
 * long as one view holds it (the task panel, the « En ce moment » card…).
 * The pushed reads land here through `setupTaskChangesListeners`, registered
 * once by `global-listeners.ts`, so a view only reads the store.
 */
import { create } from "zustand";
import type { TaskChangesSnapshot } from "../../shared/types/task-changes";

interface TaskChangesState {
	/** taskId → its last read. */
	byTask: Record<string, TaskChangesSnapshot>;
	/** taskId → the watch could not start (unknown task, bridge refused). */
	errors: Record<string, string>;
	put: (snapshot: TaskChangesSnapshot) => void;
	fail: (taskId: string, error: string) => void;
	forget: (taskId: string) => void;
}

export const useTaskChangesStore = create<TaskChangesState>((set) => ({
	byTask: {},
	errors: {},
	put: (snapshot) =>
		set((state) => {
			const previous = state.byTask[snapshot.taskId];
			// A slow first read must not overwrite a newer pushed one.
			if (previous && previous.updatedAt > snapshot.updatedAt) return state;
			const errors = { ...state.errors };
			delete errors[snapshot.taskId];
			return {
				byTask: { ...state.byTask, [snapshot.taskId]: snapshot },
				errors,
			};
		}),
	fail: (taskId, error) =>
		set((state) => ({ errors: { ...state.errors, [taskId]: error } })),
	forget: (taskId) =>
		set((state) => {
			if (!(taskId in state.byTask) && !(taskId in state.errors)) return state;
			const byTask = { ...state.byTask };
			const errors = { ...state.errors };
			delete byTask[taskId];
			delete errors[taskId];
			return { byTask, errors };
		}),
}));

const holders = new Map<string, number>();

/**
 * Watch `taskId`'s changes for as long as the returned release is not
 * called. Several views may hold the same task: the watch stops with the
 * last release.
 */
export function retainTaskChanges(taskId: string): () => void {
	const count = holders.get(taskId) ?? 0;
	holders.set(taskId, count + 1);
	if (count === 0) {
		const watch = globalThis.electronAPI?.watchTaskChanges;
		if (watch) {
			watch(taskId)
				.then((result) => {
					if (!holders.has(taskId)) return;
					const store = useTaskChangesStore.getState();
					if (result.success && result.data) store.put(result.data);
					else store.fail(taskId, result.error ?? "");
				})
				.catch((error: unknown) => {
					if (!holders.has(taskId)) return;
					useTaskChangesStore
						.getState()
						.fail(taskId, error instanceof Error ? error.message : "");
				});
		}
	}
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const left = (holders.get(taskId) ?? 1) - 1;
		if (left > 0) {
			holders.set(taskId, left);
			return;
		}
		holders.delete(taskId);
		useTaskChangesStore.getState().forget(taskId);
		globalThis.electronAPI
			?.unwatchTaskChanges?.(taskId)
			?.catch(() => undefined);
	};
}

let teardown: (() => void) | null = null;

/** Registered once by `global-listeners.ts`; idempotent. */
export function setupTaskChangesListeners(): () => void {
	if (teardown) return teardown;
	const subscribe = globalThis.electronAPI?.onTaskChangesUpdated;
	const unsubscribe = subscribe
		? subscribe((snapshot) => {
				// Only tasks a view still holds: a late event must not resurrect one.
				if (holders.has(snapshot.taskId)) {
					useTaskChangesStore.getState().put(snapshot);
				}
			})
		: () => undefined;
	teardown = () => {
		unsubscribe();
		teardown = null;
	};
	return teardown;
}

/** Test seam: forget every holder and listener. */
export function resetTaskChangesForTests(): void {
	holders.clear();
	teardown?.();
	teardown = null;
	useTaskChangesStore.setState({ byTask: {}, errors: {} });
}
