/**
 * The live « Changements » of a task (TASK_CHANGES_WATCH / UNWATCH, event
 * TASK_CHANGES_UPDATED): the files of the future PR, read from the task's
 * worktree against its base branch and pushed again while the agent writes.
 *
 * The renderer names a task id and nothing else: the worktree, the base
 * branch and the git binary come from the main process (rule S6). A server
 * card is read from the team server, polled until the server pushes its own
 * changes events.
 */
import { promises as fsPromises } from "node:fs";
import path from "node:path";
import { app, ipcMain, type BrowserWindow } from "electron";
import { IPC_CHANNELS } from "../../../shared/constants";
import type {
	IPCResult,
	TaskChangeEntry,
	TaskChangesSnapshot,
} from "../../../shared/types";
import { isBuildOutputPath } from "../../../shared/utils/build-output-paths";
import { getToolPath } from "../../cli-tool-manager";
import { type ServerCard, findServerCard } from "../../server-board-actions";
import { serverWorktreeDiff } from "../../server-board-review";
import { startChokidarWatcher } from "../../task-changes/chokidar-watcher";
import { makeRunGit, readTaskChanges } from "../../task-changes/read-changes";
import {
	type ChangesSource,
	TaskChangesService,
} from "../../task-changes/task-changes-service";
import {
	currentWatchModeProbe,
	needsPolling,
} from "../../task-changes/watch-mode";
import { isValidTaskId } from "../../utils/spec-path-helpers";
import { findTaskWorktree } from "../../worktree-paths";
import { findTaskAndProject } from "./shared";
import { isWorkpilotArtifact } from "./worktree-diff-handlers";
import { getEffectiveBaseBranch, gitRefExists } from "./worktree-git-refs";

/** A server is asked less often than a local disk is read. */
const SERVER_POLL_MS = 4000;
/** Longest task id accepted from the renderer. */
const MAX_TASK_ID_LENGTH = 300;

const probe = currentWatchModeProbe();

export const taskChangesService = new TaskChangesService({
	startWatcher: startChokidarWatcher,
	needsPolling: (root) => needsPolling(root, probe),
});

/** Files the person discarded in the review, listed in the worktree. */
async function readDiscardList(worktreePath: string): Promise<Set<string>> {
	try {
		const content = await fsPromises.readFile(
			path.join(worktreePath, ".workpilot-discard-list"),
			"utf-8",
		);
		return new Set(
			content
				.split("\n")
				.map((line) => line.trim())
				.filter((line) => line && !line.startsWith("#")),
		);
	} catch {
		return new Set();
	}
}

/** A local task: its worktree, compared with the merge-base of its base branch. */
export function localChangesSource(
	projectPath: string,
	specId: string,
	mainBranch: string | undefined,
): ChangesSource {
	const runGit = makeRunGit(getToolPath("git"));
	return {
		kind: "worktree",
		watchRoot: () => findTaskWorktree(projectPath, specId),
		read: async () => {
			const worktreePath = findTaskWorktree(projectPath, specId);
			if (!worktreePath) return null;
			const baseBranch = getEffectiveBaseBranch(projectPath, specId, mainBranch);
			const remoteBase = `origin/${baseBranch}`;
			const baseRef = gitRefExists(worktreePath, remoteBase)
				? remoteBase
				: baseBranch;
			const discarded = await readDiscardList(worktreePath);
			const { files, truncated } = await readTaskChanges({
				worktreePath,
				baseRef,
				runGit,
				isHidden: (p) =>
					isWorkpilotArtifact(p) || isBuildOutputPath(p) || discarded.has(p),
			});
			return { files, truncated, baseBranch };
		},
	};
}

/** A server card: the server's view of its workspace, polled. */
export function serverChangesSource(card: ServerCard): ChangesSource {
	return {
		kind: "server",
		pollMs: SERVER_POLL_MS,
		watchRoot: () => null,
		read: async () => {
			const result = await serverWorktreeDiff(card);
			if (!result.success || !result.data) {
				if (result.error === "No worktree found for this task") return null;
				throw new Error(result.error || "Server changes unavailable");
			}
			const files: TaskChangeEntry[] = result.data.files.map((file) => ({
				path: file.path,
				status: file.status,
				additions: file.additions,
				deletions: file.deletions,
				uncommitted: false,
			}));
			return { files, baseBranch: null };
		},
	};
}

/** The task id as the renderer sent it, if it is one. */
export function parseTaskIdArg(taskId: unknown): string | null {
	if (typeof taskId !== "string") return null;
	if (taskId.length === 0 || taskId.length > MAX_TASK_ID_LENGTH) return null;
	// A server card id names its project and card; a local id is a spec name.
	if (findServerCard(taskId)) return taskId;
	return isValidTaskId(taskId) ? taskId : null;
}

/** Where a task's changes are read from, or null for an unknown task. */
export function changesSourceFor(taskId: string): ChangesSource | null {
	const card = findServerCard(taskId);
	if (card) return serverChangesSource(card);
	const { task, project } = findTaskAndProject(taskId);
	if (!task || !project) return null;
	return localChangesSource(
		project.path,
		task.specId,
		project.settings?.mainBranch,
	);
}

export function registerTaskChangesHandlers(
	getMainWindow: () => BrowserWindow | null,
): void {
	taskChangesService.on("updated", (snapshot: TaskChangesSnapshot) => {
		getMainWindow()?.webContents.send(
			IPC_CHANNELS.TASK_CHANGES_UPDATED,
			snapshot,
		);
	});

	ipcMain.handle(
		IPC_CHANNELS.TASK_CHANGES_WATCH,
		async (_, rawTaskId: unknown): Promise<IPCResult<TaskChangesSnapshot>> => {
			const taskId = parseTaskIdArg(rawTaskId);
			if (!taskId) return { success: false, error: "Invalid task id" };
			const source = changesSourceFor(taskId);
			if (!source) return { success: false, error: "Task not found" };
			try {
				return { success: true, data: await taskChangesService.watch(taskId, source) };
			} catch (error) {
				return {
					success: false,
					error: error instanceof Error ? error.message : "Watch failed",
				};
			}
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.TASK_CHANGES_UNWATCH,
		async (_, rawTaskId: unknown): Promise<IPCResult> => {
			const taskId = parseTaskIdArg(rawTaskId);
			if (!taskId) return { success: false, error: "Invalid task id" };
			taskChangesService.unwatch(taskId);
			return { success: true };
		},
	);

	// Watchers hold file handles: let them go with the app.
	app?.on?.("will-quit", () => taskChangesService.closeAll());
}
