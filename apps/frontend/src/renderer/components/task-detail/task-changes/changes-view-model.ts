/**
 * Pure model of the task panel's « Changements » tab: what moment of the
 * task the tab shows, the files grouped by folder or by subtask, the list a
 * merged task falls back to, and the activity read from two live snapshots.
 *
 * Nothing here knows the project's language or the AI provider: every list
 * comes from git (the live snapshot) or from the subtasks' record.
 */
import type { Subtask, Task } from "../../../../shared/types";
import type {
	TaskChangeEntry,
	TaskChangeStatus,
	TaskChangesSnapshot,
} from "../../../../shared/types/task-changes";
import {
	changedPaths,
	groupChangesBySubtask,
	normalizeChangePath,
} from "../../../../shared/utils/task-changes";

/** A file of the list: a live entry, or one only the subtasks recorded. */
export interface ChangeViewEntry {
	path: string;
	/** "unknown": recorded by a subtask, no diff left to read (merged). */
	status: TaskChangeStatus | "unknown";
	additions?: number;
	deletions?: number;
	oldPath?: string;
	binary?: boolean;
	uncommitted?: boolean;
}

/**
 * The moment of the task the tab shows.
 * - waiting: no project file changed yet (planning, queue, backlog);
 * - live: the agent is running and the list follows it;
 * - review: the agent stopped, the changes wait for a person;
 * - prOpen: the task's pull request is open;
 * - merged: the task is done, its branch merged.
 */
export type ChangesPhase = "waiting" | "live" | "review" | "prOpen" | "merged";

export function changesPhase(input: {
	status: Task["status"];
	isRunning: boolean;
	fileCount: number;
}): ChangesPhase {
	if (input.status === "done") return "merged";
	if (input.fileCount === 0) return "waiting";
	if (input.status === "pr_created") return "prOpen";
	if (input.isRunning) return "live";
	return "review";
}

/** The live snapshot's files, or, once merged with nothing left to diff, the subtasks' record. */
export function changesEntries(
	snapshot: TaskChangesSnapshot | undefined,
	subtasks: Pick<Subtask, "files">[] | undefined,
	merged: boolean,
): { entries: ChangeViewEntry[]; recorded: boolean } {
	const files = snapshot?.files ?? [];
	if (files.length > 0 || !merged) return { entries: files, recorded: false };
	const recorded = recordedFiles(subtasks);
	return { entries: recorded, recorded: recorded.length > 0 };
}

/**
 * The files the subtasks recorded (`files_changed`, from each one's commits),
 * once each, in path order: what a merged task's branch changed when the
 * worktree has no diff left.
 */
export function recordedFiles(
	subtasks: Pick<Subtask, "files">[] | undefined,
): ChangeViewEntry[] {
	const paths = new Set<string>();
	for (const subtask of subtasks ?? []) {
		for (const raw of subtask.files ?? []) {
			if (typeof raw !== "string" || raw.trim() === "") continue;
			paths.add(normalizeChangePath(raw.trim()));
		}
	}
	return [...paths]
		.sort((a, b) => a.localeCompare(b))
		.map((path) => ({ path, status: "unknown" }));
}

export interface FolderGroup {
	/** The folder, "/" separators; "" for the repository root. */
	folder: string;
	files: ChangeViewEntry[];
}

/** One group per folder, folders and files in path order. */
export function groupByFolder(entries: ChangeViewEntry[]): FolderGroup[] {
	const byFolder = new Map<string, ChangeViewEntry[]>();
	for (const entry of entries) {
		const cut = entry.path.lastIndexOf("/");
		const folder = cut === -1 ? "" : entry.path.slice(0, cut);
		const list = byFolder.get(folder) ?? [];
		list.push(entry);
		byFolder.set(folder, list);
	}
	return [...byFolder.entries()]
		.sort(([a], [b]) => a.localeCompare(b))
		.map(([folder, files]) => ({
			folder,
			files: [...files].sort((a, b) => a.path.localeCompare(b.path)),
		}));
}

export interface SubtaskSection {
	/** null: files no subtask claims. */
	subtaskId: string | null;
	/** 1-based position in the plan; null for the unclaimed files. */
	number: number | null;
	title: string;
	status: Subtask["status"] | null;
	files: ChangeViewEntry[];
}

/** The files under the subtask that wrote them, every subtask in plan order. */
export function groupBySubtask(
	entries: ChangeViewEntry[],
	subtasks: Pick<Subtask, "id" | "title" | "status" | "files">[],
): SubtaskSection[] {
	const byId = new Map(subtasks.map((s, index) => [s.id, { s, index }]));
	// A recorded entry has no live state: "unknown" files are neither
	// committed nor pending, so the helper only sees committed files.
	const asChanges = entries.map(
		(entry): TaskChangeEntry => ({
			path: entry.path,
			status: entry.status === "unknown" ? "modified" : entry.status,
			additions: entry.additions ?? 0,
			deletions: entry.deletions ?? 0,
			uncommitted: entry.uncommitted ?? false,
		}),
	);
	const original = new Map(entries.map((entry) => [entry.path, entry]));
	return groupChangesBySubtask(asChanges, subtasks).map((group) => {
		const found = group.subtaskId ? byId.get(group.subtaskId) : undefined;
		return {
			subtaskId: group.subtaskId,
			number: found ? found.index + 1 : null,
			title: found ? found.s.title : "",
			status: found ? found.s.status : null,
			files: group.files.map((file) => original.get(file.path) as ChangeViewEntry),
		};
	});
}

/** What happened to a file between two reads. */
export type ActivityKind =
	| "created"
	| "modified"
	| "deleted"
	| "renamed"
	| "reverted"
	| "subtaskDone";

export interface ActivityEvent {
	/** Unique within a task's log. */
	id: string;
	/** ISO time of the read that saw it. */
	at: string;
	kind: ActivityKind;
	/** The file; the subtask's title for "subtaskDone". */
	label: string;
	additions?: number;
	deletions?: number;
}

/** The newest events a task keeps. */
export const MAX_ACTIVITY = 40;

const KIND_OF: Record<TaskChangeStatus, ActivityKind> = {
	added: "created",
	modified: "modified",
	deleted: "deleted",
	renamed: "renamed",
};

/**
 * The files a new read shows as changed, newest first: created, modified,
 * deleted or renamed, or back to the base ("reverted") when a path leaves
 * the list. The first read of a task gives none: it is where the log
 * starts, not something that happened.
 */
export function activityBetween(
	before: TaskChangesSnapshot | undefined,
	after: TaskChangesSnapshot,
): ActivityEvent[] {
	if (!before) return [];
	const current = new Map(after.files.map((file) => [file.path, file]));
	return changedPaths(before.files, after.files).map((path) => {
		const file = current.get(path);
		return {
			id: `${after.updatedAt}:${path}`,
			at: after.updatedAt,
			kind: file ? KIND_OF[file.status] : "reverted",
			label: path,
			additions: file?.additions,
			deletions: file?.deletions,
		};
	});
}

/** Subtasks completed between two looks at the plan. */
export function subtasksCompleted(
	before: Pick<Subtask, "id" | "status">[] | undefined,
	after: Pick<Subtask, "id" | "title" | "status">[],
	at: string,
): ActivityEvent[] {
	if (!before) return [];
	const was = new Map(before.map((s) => [s.id, s.status]));
	return after
		.filter((s) => s.status === "completed" && was.has(s.id) && was.get(s.id) !== "completed")
		.map((s) => ({ id: `${at}:subtask:${s.id}`, at, kind: "subtaskDone", label: s.title }));
}

/** The file's name and its folder, for a row of the list. */
export function splitPath(path: string): { name: string; folder: string } {
	const cut = path.lastIndexOf("/");
	return cut === -1
		? { name: path, folder: "" }
		: { name: path.slice(cut + 1), folder: path.slice(0, cut) };
}
