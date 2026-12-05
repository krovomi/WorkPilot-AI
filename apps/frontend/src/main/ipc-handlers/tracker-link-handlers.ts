/**
 * The channels of a card linked to a ticket of any tracker
 * (docs/architecture/tracker-links.md): the trackers a project is set up
 * for, a ticket read by its key, link and unlink. They know no tracker: each
 * has its adapter in `main/tracker-links/`. What the renderer sends after the
 * project id is checked before the handler runs (`trackerLinkArgsAllowed`):
 * a tracker of the closed list, a bounded key, a task id, one known option.
 * A server project's channels go to its server, which checks them again.
 */
import { IPC_CHANNELS, isJiraErrorCode } from "../../shared/constants";
import { isTrackerKind, type TrackerKind, type TrackerLinkResult, type TrackerTicket } from "../../shared/tracker-links";
import type { IPCResult, Project, Task } from "../../shared/types";
import { getAppLanguage } from "../app-language";
import { projectStore } from "../project-store";
import { findServerCard, serverCardTask } from "../server-board-actions";
import { authedFetch } from "../server-connection";
import { getServerProject } from "../server-projects";
import { type TrackerAdapter, TrackerLinkError } from "../tracker-links/adapter";
import { azureDevOpsAdapter } from "../tracker-links/azure-devops-adapter";
import { githubAdapter } from "../tracker-links/github-adapter";
import { gitlabAdapter } from "../tracker-links/gitlab-adapter";
import { jiraAdapter } from "../tracker-links/jira-adapter";
import {
	isServerProject,
	type ServerLinkDeps,
	serverAvailableTrackers,
	serverLinkTicket,
	serverLookupTicket,
	serverUnlinkTicket,
} from "../tracker-links/server-links";
import {
	availableTrackers,
	linkTicket,
	lookupTicket,
	type TrackerLinkDeps,
	unlinkTicket,
} from "../tracker-links/service";
import { type ArgChecks, argsAllowed, guardedIpcMain, isText } from "./github/ipc-arg-guard";
import { JiraCallError } from "./jira-connector";
import { writeMetadata } from "./task/stack-handlers";

/** Longer than any key or ticket address a person pastes. */
const MAX_KEY = 2048;
const MAX_TASK_ID = 256;

const isKey = (value: unknown) => isText(value) && value.trim().length > 0 && value.length <= MAX_KEY;
const isTaskId = (value: unknown) => isText(value) && value.length > 0 && value.length <= MAX_TASK_ID;
const isLinkOptions = (value: unknown) =>
	typeof value === "object" &&
	value !== null &&
	!Array.isArray(value) &&
	Object.keys(value).length === 1 &&
	typeof (value as { comment?: unknown }).comment === "boolean";

const CHECKS: ArgChecks = {
	[IPC_CHANNELS.TRACKER_LINKS_AVAILABLE]: (args) => args.length === 0,
	[IPC_CHANNELS.TRACKER_LINKS_LOOKUP]: ([tracker, key, ...rest]) =>
		rest.length === 0 && isTrackerKind(tracker) && isKey(key),
	[IPC_CHANNELS.TRACKER_LINKS_LINK]: ([taskId, tracker, key, options, ...rest]) =>
		rest.length === 0 && isTaskId(taskId) && isTrackerKind(tracker) && isKey(key) && isLinkOptions(options),
	[IPC_CHANNELS.TRACKER_LINKS_UNLINK]: ([taskId, tracker, ...rest]) =>
		rest.length === 0 && isTaskId(taskId) && isTrackerKind(tracker),
};

/** Whether the arguments a channel received (project id first) may reach its handler. */
export const trackerLinkArgsAllowed = (channel: string, args: unknown[]): boolean =>
	isText(args[0]) && argsAllowed(CHECKS, channel, args);

/** The code the screen translates (`trackerLinks:errors.*`, `settings:jiraErrors.*`), else the tracker's words. */
export function trackerFailure(error: unknown): string {
	if (error instanceof TrackerLinkError) return error.code;
	if (error instanceof JiraCallError && isJiraErrorCode(error.code)) return error.code;
	return error instanceof Error ? error.message : String(error);
}

/**
 * One adapter per tracker; the others join as their lots land. Bitbucket has
 * none: Atlassian removed Bitbucket Cloud's issue tracker (UI and API) on
 * 2026-08-20, so its issues are in Jira, which has its adapter.
 */
export function defaultAdapters(): Partial<Record<TrackerKind, TrackerAdapter>> {
	return {
		jira: jiraAdapter(),
		"azure-devops": azureDevOpsAdapter(),
		github: githubAdapter(),
		gitlab: gitlabAdapter(),
	};
}

export function defaultTrackerLinkDeps(): TrackerLinkDeps {
	return {
		adapters: defaultAdapters(),
		project: (projectId) => projectStore.getProject(projectId),
		find: (projectId, taskId) => {
			const project: Project | undefined = projectStore.getProject(projectId);
			const task: Task | undefined = project
				? projectStore.getTasks(projectId).find((t) => t.id === taskId)
				: undefined;
			return project && task ? { project, task } : null;
		},
		writeMetadata,
		language: getAppLanguage,
		failure: trackerFailure,
	};
}

/** A server project's links go to its server (`tracker-links/server-links.ts`). */
export function defaultServerLinkDeps(): ServerLinkDeps {
	return {
		fetch: (pathName, method, body) => authedFetch(pathName, method, body),
		project: getServerProject,
		card: findServerCard,
		reread: serverCardTask,
		language: getAppLanguage,
	};
}

async function answer<T>(work: () => Promise<T> | T): Promise<IPCResult<T>> {
	try {
		return { success: true, data: await work() };
	} catch (error) {
		return { success: false, error: trackerFailure(error) };
	}
}

export function registerTrackerLinkHandlers(
	deps: TrackerLinkDeps = defaultTrackerLinkDeps(),
	server: ServerLinkDeps = defaultServerLinkDeps(),
): void {
	const trackerLinkIpcMain = guardedIpcMain(CHECKS, "Invalid tracker link arguments");
	const onServer = (projectId: string) => isServerProject(projectId, server);

	trackerLinkIpcMain.handle(
		IPC_CHANNELS.TRACKER_LINKS_AVAILABLE,
		(_, projectId: string): Promise<IPCResult<TrackerKind[]>> =>
			answer(() =>
				onServer(projectId) ? serverAvailableTrackers(projectId, server) : availableTrackers(projectId, deps),
			),
	);
	trackerLinkIpcMain.handle(
		IPC_CHANNELS.TRACKER_LINKS_LOOKUP,
		(_, projectId: string, tracker: TrackerKind, key: string): Promise<IPCResult<TrackerTicket>> =>
			answer(() =>
				onServer(projectId)
					? serverLookupTicket(projectId, tracker, key, server)
					: lookupTicket(projectId, tracker, key, deps),
			),
	);
	trackerLinkIpcMain.handle(
		IPC_CHANNELS.TRACKER_LINKS_LINK,
		(
			_,
			projectId: string,
			taskId: string,
			tracker: TrackerKind,
			key: string,
			options: { comment: boolean },
		): Promise<IPCResult<TrackerLinkResult>> =>
			answer(() =>
				onServer(projectId)
					? serverLinkTicket(projectId, taskId, tracker, key, { comment: options.comment }, server)
					: linkTicket(projectId, taskId, tracker, key, { comment: options.comment }, deps),
			),
	);
	trackerLinkIpcMain.handle(
		IPC_CHANNELS.TRACKER_LINKS_UNLINK,
		(_, projectId: string, taskId: string, tracker: TrackerKind): Promise<IPCResult<TrackerLinkResult>> =>
			answer(() =>
				onServer(projectId)
					? serverUnlinkTicket(projectId, taskId, tracker, server)
					: unlinkTicket(projectId, taskId, tracker, deps),
			),
	);
}
