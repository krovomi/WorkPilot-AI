import { describe, expect, it } from "vitest";
import type { Subtask } from "../../../../../shared/types";
import type {
	TaskChangeEntry,
	TaskChangesSnapshot,
} from "../../../../../shared/types/task-changes";
import {
	activityBetween,
	changesEntries,
	changesPhase,
	groupByFolder,
	groupBySubtask,
	recordedFiles,
	splitPath,
	subtasksCompleted,
} from "../changes-view-model";

function file(path: string, extra: Partial<TaskChangeEntry> = {}): TaskChangeEntry {
	return { path, status: "modified", additions: 1, deletions: 0, uncommitted: false, ...extra };
}

function snapshot(files: TaskChangeEntry[], updatedAt = "2026-12-06T10:00:00.000Z"): TaskChangesSnapshot {
	return {
		taskId: "t1",
		exists: true,
		files,
		additions: 0,
		deletions: 0,
		baseBranch: "develop",
		lastChangedPath: null,
		updatedAt,
		source: "worktree",
	};
}

function subtask(id: string, status: Subtask["status"], files: string[] = []): Subtask {
	return { id, title: `Step ${id}`, description: "", status, files };
}

describe("changesPhase", () => {
	it("tells the moments of the task apart", () => {
		expect(changesPhase({ status: "in_progress", isRunning: true, fileCount: 0 })).toBe("waiting");
		expect(changesPhase({ status: "in_progress", isRunning: true, fileCount: 2 })).toBe("live");
		expect(changesPhase({ status: "human_review", isRunning: false, fileCount: 2 })).toBe("review");
		expect(changesPhase({ status: "pr_created", isRunning: false, fileCount: 2 })).toBe("prOpen");
		expect(changesPhase({ status: "pr_created", isRunning: false, fileCount: 0 })).toBe("waiting");
		// A done task is merged, with or without files left to show.
		expect(changesPhase({ status: "done", isRunning: false, fileCount: 0 })).toBe("merged");
	});
});

describe("changesEntries and recordedFiles", () => {
	const subtasks = [subtask("1", "completed", ["src\\b.ts", " ./a.ts ", ""]), subtask("2", "completed", ["a.ts"])];

	it("shows the live files whenever there are some", () => {
		const live = snapshot([file("x.ts")]);
		expect(changesEntries(live, subtasks, true)).toEqual({ entries: live.files, recorded: false });
	});

	it("falls back to the subtasks' record only once merged", () => {
		expect(changesEntries(snapshot([]), subtasks, false)).toEqual({ entries: [], recorded: false });
		expect(changesEntries(undefined, subtasks, true)).toEqual({
			entries: [
				{ path: "a.ts", status: "unknown" },
				{ path: "src/b.ts", status: "unknown" },
			],
			recorded: true,
		});
		expect(changesEntries(undefined, undefined, true)).toEqual({ entries: [], recorded: false });
	});

	it("skips what is not a path", () => {
		expect(recordedFiles([{ files: [42 as unknown as string] }, {} as Subtask])).toEqual([]);
	});
});

describe("groupByFolder", () => {
	it("puts each file under its folder, root first, in path order", () => {
		const groups = groupByFolder([file("src/z.ts"), file("README.md"), file("src/a.ts"), file("docs/x.md")]);
		expect(groups.map((g) => [g.folder, g.files.map((f) => f.path)])).toEqual([
			["", ["README.md"]],
			["docs", ["docs/x.md"]],
			["src", ["src/a.ts", "src/z.ts"]],
		]);
	});
});

describe("groupBySubtask", () => {
	it("names every subtask in plan order, and the unclaimed files last", () => {
		const sections = groupBySubtask(
			[file("a.ts"), file("b.ts", { uncommitted: true }), file("c.ts")],
			[subtask("1", "completed", ["a.ts"]), subtask("2", "in_progress"), subtask("3", "pending")],
		);
		expect(sections.map((s) => [s.number, s.title, s.status, s.files.map((f) => f.path)])).toEqual([
			[1, "Step 1", "completed", ["a.ts"]],
			[2, "Step 2", "in_progress", ["b.ts", "c.ts"]],
			[3, "Step 3", "pending", []],
		]);
	});

	it("keeps a recorded entry as it is and lists an unclaimed file apart", () => {
		const sections = groupBySubtask(
			[{ path: "a.ts", status: "unknown" }, { path: "z.ts", status: "unknown" }],
			[subtask("1", "completed", ["a.ts"])],
		);
		expect(sections[0].files).toEqual([{ path: "a.ts", status: "unknown" }]);
		expect(sections[1]).toMatchObject({ subtaskId: null, number: null, title: "", status: null });
		expect(sections[1].files.map((f) => f.path)).toEqual(["z.ts"]);
	});
});

describe("activityBetween", () => {
	it("starts the log at the first read", () => {
		expect(activityBetween(undefined, snapshot([file("a.ts")]))).toEqual([]);
	});

	it("says what each changed file went through, a file back to its base included", () => {
		const before = snapshot([file("a.ts"), file("gone.ts"), file("same.ts")]);
		const after = snapshot(
			[
				file("a.ts", { additions: 4 }),
				file("new.ts", { status: "added", additions: 3 }),
				file("old.ts", { status: "deleted", additions: 0, deletions: 2 }),
				file("moved.ts", { status: "renamed", oldPath: "m.ts" }),
				file("same.ts"),
			],
			"2026-12-06T10:00:05.000Z",
		);
		const events = activityBetween(before, after);
		expect(events.map((e) => [e.kind, e.label, e.additions, e.deletions])).toEqual([
			["modified", "a.ts", 4, 0],
			["created", "new.ts", 3, 0],
			["deleted", "old.ts", 0, 2],
			["renamed", "moved.ts", 1, 0],
			["reverted", "gone.ts", undefined, undefined],
		]);
		expect(events[0]).toMatchObject({ id: "2026-12-06T10:00:05.000Z:a.ts", at: after.updatedAt });
	});
});

describe("subtasksCompleted", () => {
	it("names a subtask once it turns completed, never at the first look", () => {
		const at = "2026-12-06T10:00:00.000Z";
		expect(subtasksCompleted(undefined, [subtask("1", "completed")], at)).toEqual([]);
		const events = subtasksCompleted(
			[subtask("1", "in_progress"), subtask("2", "completed")],
			[subtask("1", "completed"), subtask("2", "completed"), subtask("3", "completed")],
			at,
		);
		expect(events).toEqual([{ id: `${at}:subtask:1`, at, kind: "subtaskDone", label: "Step 1" }]);
	});
});

describe("splitPath", () => {
	it("cuts a path into its name and folder", () => {
		expect(splitPath("src/app/main.ts")).toEqual({ name: "main.ts", folder: "src/app" });
		expect(splitPath("README.md")).toEqual({ name: "README.md", folder: "" });
	});
});
