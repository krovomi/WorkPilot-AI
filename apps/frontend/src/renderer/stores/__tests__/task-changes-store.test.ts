/**
 * The renderer side of the live « Changements »: views hold a task's watch
 * (the main process is asked once, and let go after the last view), pushed
 * reads land in the store only for a task still held, and a late first
 * read never overwrites a newer push.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TaskChangesSnapshot } from "../../../shared/types/task-changes";
import {
	resetTaskChangesForTests,
	retainTaskChanges,
	setupTaskChangesListeners,
	useTaskChangesStore,
} from "../task-changes-store";

const snap = (taskId: string, at: number, files = 1): TaskChangesSnapshot => ({
	taskId,
	exists: true,
	files: Array.from({ length: files }, (_, i) => ({
		path: `f${i}.cs`,
		status: "modified" as const,
		additions: 1,
		deletions: 0,
		uncommitted: false,
	})),
	additions: files,
	deletions: 0,
	baseBranch: "main",
	lastChangedPath: null,
	updatedAt: new Date(Date.UTC(2026, 11, 6, 10, 0, at)).toISOString(),
	source: "worktree",
});

let push: ((s: TaskChangesSnapshot) => void) | null = null;
const api = {
	watchTaskChanges: vi.fn(async (taskId: string) => ({ success: true, data: snap(taskId, 1) })),
	unwatchTaskChanges: vi.fn(async () => ({ success: true })),
	onTaskChangesUpdated: vi.fn((cb: (s: TaskChangesSnapshot) => void) => {
		push = cb;
		return () => {
			push = null;
		};
	}),
};

beforeEach(() => {
	resetTaskChangesForTests();
	vi.clearAllMocks();
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
});
afterEach(() => {
	resetTaskChangesForTests();
});

describe("task changes store", () => {
	it("asks the main process once per task and lets go after the last holder", async () => {
		const a = retainTaskChanges("t1");
		const b = retainTaskChanges("t1");
		expect(api.watchTaskChanges).toHaveBeenCalledTimes(1);
		await vi.waitFor(() => expect(useTaskChangesStore.getState().byTask.t1).toBeDefined());
		a();
		a();
		expect(api.unwatchTaskChanges).not.toHaveBeenCalled();
		b();
		expect(api.unwatchTaskChanges).toHaveBeenCalledWith("t1");
		expect(useTaskChangesStore.getState().byTask.t1).toBeUndefined();
	});

	it("keeps pushed reads of held tasks only, newest first", async () => {
		const teardown = setupTaskChangesListeners();
		expect(setupTaskChangesListeners()).toBe(teardown);
		const release = retainTaskChanges("t1");
		push?.(snap("t1", 5, 3));
		push?.(snap("other", 5));
		await Promise.resolve();
		await Promise.resolve();
		// The first read (at second 1) answered after the push (second 5).
		expect(useTaskChangesStore.getState().byTask.t1.files).toHaveLength(3);
		expect(useTaskChangesStore.getState().byTask.other).toBeUndefined();
		release();
		teardown();
		expect(push).toBeNull();
	});

	it("records a refused watch", async () => {
		api.watchTaskChanges.mockResolvedValueOnce({ success: false, error: "Task not found" } as never);
		const release = retainTaskChanges("t2");
		await vi.waitFor(() =>
			expect(useTaskChangesStore.getState().errors.t2).toBe("Task not found"),
		);
		useTaskChangesStore.getState().put(snap("t2", 2));
		expect(useTaskChangesStore.getState().errors.t2).toBeUndefined();
		release();
	});

	it("records a watch that throws, and survives a missing bridge", async () => {
		api.watchTaskChanges.mockRejectedValueOnce(new Error("bridge gone"));
		const release = retainTaskChanges("t3");
		await vi.waitFor(() => expect(useTaskChangesStore.getState().errors.t3).toBe("bridge gone"));
		release();
		(globalThis as { electronAPI?: unknown }).electronAPI = undefined;
		const again = retainTaskChanges("t4");
		again();
		const teardown = setupTaskChangesListeners();
		teardown();
		useTaskChangesStore.getState().forget("never-held");
	});
});
