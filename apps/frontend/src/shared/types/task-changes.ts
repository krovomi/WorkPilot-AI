/**
 * The task panel's « Changements »: the files of the future PR, read from the
 * task's worktree against its base branch and pushed again each time the
 * agent writes (TASK_CHANGES_WATCH / TASK_CHANGES_UPDATED).
 *
 * Light on purpose: paths, status and line counts only. A file's patch is
 * read when the person opens it (TASK_FILE_DIFF), so a refresh stays cheap
 * while the agent writes.
 */

export type TaskChangeStatus = "added" | "modified" | "deleted" | "renamed";

export interface TaskChangeEntry {
	/** Path relative to the repository root, "/" separators. */
	path: string;
	status: TaskChangeStatus;
	additions: number;
	deletions: number;
	/** Path before a rename. */
	oldPath?: string;
	/** Binary file: no line counts. */
	binary?: boolean;
	/** Not committed yet (staged, unstaged or untracked): still being written. */
	uncommitted: boolean;
}

export interface TaskChangesSnapshot {
	taskId: string;
	/** False while the task has no worktree yet (planning, backlog). */
	exists: boolean;
	files: TaskChangeEntry[];
	additions: number;
	deletions: number;
	/** The branch the changes are compared with, when known. */
	baseBranch: string | null;
	/** The file that changed last, to follow the agent; null when unknown. */
	lastChangedPath: string | null;
	/** ISO time of the read. */
	updatedAt: string;
	/** Where the list comes from: this machine's worktree or the team server. */
	source: "worktree" | "server";
	/** More files than the list keeps: the list is cut. */
	truncated?: boolean;
	/** Git (or the server) could not read the changes; the list is empty then. */
	error?: string;
}
