import { beforeEach, describe, expect, it } from "vitest";
import type { TaskChangesSnapshot } from "../../../shared/types/task-changes";
import {
	MAX_ACTIVITY_TASKS,
	recordChangesRead,
	recordSubtasks,
	resetTaskChangesActivityForTests,
	useTaskChangesActivityStore,
} from "../task-changes-activity-store";

function read(taskId: string, paths: string[], updatedAt: string): TaskChangesSnapshot {
	return {
		taskId,
		exists: true,
		files: paths.map((path) => ({ path, status: "added", additions: 1, deletions: 0, uncommitted: true })),
		additions: paths.length,
		deletions: 0,
		baseBranch: "main",
		lastChangedPath: paths.at(-1) ?? null,
		updatedAt,
		source: "worktree",
	};
}

const log = (taskId: string) => useTaskChangesActivityStore.getState().byTask[taskId] ?? [];

beforeEach(() => resetTaskChangesActivityForTests());

describe("task changes activity", () => {
	it("records what each new read changed, newest first, once", () => {
		recordChangesRead("t", read("t", ["a.ts"], "2026-12-06T10:00:00Z"));
		expect(log("t")).toEqual([]);
		const second = read("t", ["a.ts", "b.ts"], "2026-12-06T10:00:01Z");
		recordChangesRead("t", second);
		// The same read recorded by the tab label and by the tab.
		recordChangesRead("t", second);
		recordChangesRead("t", read("t", ["a.ts"], "2026-12-06T09:00:00Z"));
		recordChangesRead("t", read("t", ["a.ts", "b.ts", "c.ts"], "2026-12-06T10:00:02Z"));
		expect(log("t").map((e) => [e.kind, e.label])).toEqual([
			["created", "c.ts"],
			["created", "b.ts"],
		]);
	});

	it("records a subtask finished between two looks at the plan, not twice", () => {
		recordSubtasks("t", [{ id: "1", title: "Build", status: "in_progress" }], "2026-12-06T10:00:00Z");
		recordSubtasks("t", [{ id: "1", title: "Build", status: "completed" }], "2026-12-06T10:00:09Z");
		recordSubtasks("t", [{ id: "1", title: "Build", status: "completed" }], "2026-12-06T10:00:09Z");
		expect(log("t").map((e) => [e.kind, e.label, e.at])).toEqual([
			["subtaskDone", "Build", "2026-12-06T10:00:09Z"],
		]);
		// A default time is now.
		recordSubtasks("u", []);
		expect(log("u")).toEqual([]);
	});

	it("keeps the logs of the most recent tasks only", () => {
		for (let i = 0; i <= MAX_ACTIVITY_TASKS; i++) {
			const id = `t${i}`;
			recordChangesRead(id, read(id, [], "2026-12-06T10:00:00Z"));
			recordChangesRead(id, read(id, ["x.ts"], "2026-12-06T10:00:01Z"));
		}
		const kept = Object.keys(useTaskChangesActivityStore.getState().byTask);
		expect(kept).toHaveLength(MAX_ACTIVITY_TASKS);
		expect(kept).not.toContain("t0");
		expect(kept).toContain(`t${MAX_ACTIVITY_TASKS}`);
	});
});
