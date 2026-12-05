/**
 * Close the cards whose pull request was merged, and purge their worktree.
 *
 * Every few minutes, the PR of each local card waiting for review is read on
 * its forge (`pr-state.ts`). A merged one closes its card (`done`, with
 * `prMergedAt`, and resumed if it was set aside); then every card whose PR is
 * merged loses its worktree and local branch (`purge.ts`), unless changes there
 * are not committed. A PR closed without a merge sets its card aside once
 * (« Abandonnée », resolution `pr_closed`, `prClosedAt`) unless the setting
 * `kanbanAbandonClosedPrs` is off; resuming the card keeps it out of that until
 * its PR changes. A forge that does not answer changes nothing. A card
 * imported from Jira writes back to its issue (`jira-write-back.ts`): PR
 * linked while it is open, issue moved once it is merged.
 * The parts of a split are followed by `split-merge-watch.ts`, which also
 * moves the parts stacked on them; their worktree is purged here once they
 * are done. A project under the strict offline mode is never looked at.
 */
import type { BrowserWindow } from "electron";
import { IPC_CHANNELS } from "../../shared/constants";
import type { Project, Task } from "../../shared/types";
import { isServerTask, prUrlOf, splitPartOf } from "../../shared/utils/task-split";
import { appLog } from "../app-logger";
import { ciPipelineService } from "../ci-pipeline-service";
import { autoTriggerForTask } from "../ipc-handlers/cicd-triggers-handlers";
import { offlineStrict } from "../ipc-handlers/task/split-merge-watch";
import { writeMetadata } from "../ipc-handlers/task/stack-handlers";
import { safeSendToRenderer } from "../ipc-handlers/utils";
import { readSettingsFile } from "../settings-utils";
import { buildAbandonMetadata, buildResumeMetadata } from "../../shared/utils/task-lifecycle";
import { type PrState, readPrState } from "../pr-state";
import { projectStore } from "../project-store";
import { taskStateManager } from "../task-state-manager";
import { defaultWriteBackDeps, jiraPrMerged, jiraPrOpened } from "../jira-write-back";
import { mergedSpecIds, type PurgeOutcome, purgeWorktrees } from "./purge";

const FIRST_LOOK_MS = 90_000;
const EVERY_MS = 5 * 60_000;

export interface MergedWatchDeps {
	readState: (url: string, project: Project) => Promise<PrState>;
	markDone: (task: Task, project: Project) => void;
	writeMetadata: (task: Task, project: Project, patch: Record<string, unknown>) => boolean;
	purge: (project: Project, tasks: readonly Task[], specIds: readonly string[]) => Promise<PurgeOutcome[]>;
	reload: (project: Project) => void;
	/** After a card is closed for its merged PR: CI/CD Triggers' "on merge". */
	onMerged?: (task: Task, project: Project) => Promise<void>;
	/** Each card whose PR is still open: its Jira issue linked if not yet (`jira-write-back.ts`). */
	onOpen?: (task: Task, project: Project, prUrl: string) => Promise<void>;
	/** Whether a PR closed without a merge sets its card aside (`kanbanAbandonClosedPrs`). */
	abandonClosed?: () => boolean;
	now?: () => Date;
}

/** Local cards, split parts aside, whose PR may have been merged since the last look. */
export function cardsAwaitingMerge(tasks: readonly Task[]): Task[] {
	return tasks.filter(
		(task) =>
			splitPartOf(task) === null &&
			!isServerTask(task) &&
			!task.metadata?.archivedAt &&
			!task.metadata?.prMergedAt &&
			(task.status === "pr_created" || task.status === "human_review") &&
			Boolean(prUrlOf(task)),
	);
}

/** One look at one project: cards closed, then merged worktrees purged. */
export async function followMergedPrs(
	project: Project,
	deps: MergedWatchDeps,
): Promise<{ closed: number; abandoned: number; purged: number; freed: number }> {
	let closed = 0;
	let abandoned = 0;
	for (const task of cardsAwaitingMerge(projectStore.getTasks(project.id))) {
		const url = prUrlOf(task);
		if (!url) continue;
		const state = await deps.readState(url, project);
		const at = (deps.now?.() ?? new Date()).toISOString();
		if (state === "closed") {
			// Once per closing: a person who resumes the card keeps it.
			if (task.metadata?.prClosedAt || task.metadata?.abandoned || !deps.abandonClosed?.()) continue;
			const patch = { ...buildAbandonMetadata({ resolution: "pr_closed" }, new Date(at)), prClosedAt: at };
			deps.writeMetadata(task, project, patch);
			appLog.info(`[MERGED] ${task.specId}: its PR was closed without a merge, the card is set aside`);
			abandoned += 1;
			continue;
		}
		// Reopened: a later closing sets it aside again.
		if (state === "open" && task.metadata?.prClosedAt) {
			deps.writeMetadata(task, project, { prClosedAt: undefined });
			continue;
		}
		// A PR opened another way than the app's « Create PR ».
		if (state === "open") await deps.onOpen?.(task, project, url);
		if (state !== "merged") continue;
		deps.writeMetadata(task, project, {
			prMergedAt: at,
			...(task.metadata?.abandoned ? buildResumeMetadata() : {}),
		});
		deps.markDone(task, project);
		appLog.info(`[MERGED] ${task.specId}: its PR was merged, the card is done`);
		await deps.onMerged?.(task, project);
		closed += 1;
	}
	if (closed > 0 || abandoned > 0) projectStore.invalidateTasksCache(project.id);

	const tasks = projectStore.getTasks(project.id);
	const outcomes = await deps.purge(project, tasks, mergedSpecIds(project, tasks));
	const purged = outcomes.filter((o) => o.purged);
	for (const o of outcomes) {
		if (o.error === "dirty") {
			appLog.info(`[MERGED] ${o.specId}: worktree kept, it has changes that are not committed`);
		}
	}
	const freed = purged.reduce((sum, o) => sum + o.bytes, 0);
	if (purged.length > 0) {
		appLog.info(`[MERGED] ${purged.length} merged worktree(s) purged, ${freed} bytes freed`);
	}
	if (closed > 0 || abandoned > 0 || purged.length > 0) deps.reload(project);
	return { closed, abandoned, purged: purged.length, freed };
}

/** Close a card whose PR was merged: the app's doing, in its status history. */
export function closeMergedCard(task: Task, project: Project): void {
	taskStateManager.handleManualStatusChange(task.id, "done", task, project, "system");
}

/** The setting `kanbanAbandonClosedPrs`, on unless the person turned it off. */
export function abandonClosedPrs(): boolean {
	return readSettingsFile()?.kanbanAbandonClosedPrs !== false;
}

let timer: ReturnType<typeof setInterval> | null = null;
let first: ReturnType<typeof setTimeout> | null = null;
let looking = false;

export function startMergedWatch(getMainWindow: () => BrowserWindow | null): void {
	if (timer) return;
	const deps: MergedWatchDeps = {
		readState: readPrState,
		markDone: closeMergedCard,
		writeMetadata,
		abandonClosed: abandonClosedPrs,
		purge: (project, tasks, specIds) => purgeWorktrees(project, tasks, specIds),
		onOpen: (task, project, url) => jiraPrOpened(task, project, url, defaultWriteBackDeps(writeMetadata)),
		onMerged: async (task, project) => {
			const url = prUrlOf(task);
			// Linked first if the PR was opened and merged between two looks.
			if (url) await jiraPrOpened(task, project, url, defaultWriteBackDeps(writeMetadata));
			await jiraPrMerged(task, project, defaultWriteBackDeps(writeMetadata));
			if (!url) return;
			const cicdRun = await autoTriggerForTask(project, "merge", {
				prUrl: url,
				// The branch the PR went into: the pipeline runs on what was merged.
				branch: task.metadata?.baseBranch || project.settings?.mainBranch || undefined,
				taskId: task.id,
				specId: task.specId,
			});
			if (cicdRun) writeMetadata(task, project, { cicdRun });
			// The base moved on the forge: the other green cards take it.
			await ciPipelineService.refreshAfterMerge(project, task.id).catch((error: unknown) => {
				appLog.warn(`[MERGED] ${task.specId}: green cards not refreshed: ${String(error)}`);
			});
		},
		reload: (project) => {
			projectStore.invalidateTasksCache(project.id);
			safeSendToRenderer(getMainWindow, IPC_CHANNELS.TASK_SPLIT_EVENT, "", project.id, 0);
		},
	};
	const look = async () => {
		if (looking) return;
		looking = true;
		try {
			for (const project of projectStore.getProjects()) {
				if (!project.path || project.remote || offlineStrict(project.path)) continue;
				await followMergedPrs(project, deps);
			}
		} catch (error) {
			appLog.warn(
				`[MERGED] Following the cards' PRs failed: ${error instanceof Error ? error.message : String(error)}`,
			);
		} finally {
			looking = false;
		}
	};
	first = setTimeout(() => void look(), FIRST_LOOK_MS);
	timer = setInterval(() => void look(), EVERY_MS);
	first.unref?.();
	timer.unref?.();
}

export function stopMergedWatch(): void {
	if (first) clearTimeout(first);
	if (timer) clearInterval(timer);
	first = null;
	timer = null;
}
