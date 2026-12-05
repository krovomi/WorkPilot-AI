/**
 * The Jira handlers: the connection, the project's issues, a search, one
 * issue and its images, issues read again by key, the project's types and
 * statuses (also the write-back choices, `jira-write-back.ts`). Jira is
 * reached through the backend runner (`jira-connector.ts`),
 * the project's credentials in its environment only. Every channel registers
 * on `jiraIpcMain` (`jira-ipc-guard.ts`), which checks what the renderer
 * sends before the handler runs. A failure the screen knows travels as its
 * code (`shared/constants/jira.ts`), anything else as Jira worded it.
 */

import path from "node:path";
import type { BrowserWindow } from "electron";
import {
	IPC_CHANNELS,
	isJiraDeployment,
	isJiraErrorCode,
	type JiraDeployment,
	type JiraProjectStatus,
	MASKED_SECRET_CHAR,
	resolvedJiraDeployment,
} from "../../shared/constants";
import type {
	ImageAttachment,
	IPCResult,
	JiraIssuesByKey,
	JiraProjectMeta,
	JiraSearchPage,
	JiraSearchQuery,
	JiraSyncStatus,
	JiraWorkItem,
	Project,
} from "../../shared/types";
import type { AgentManager } from "../agent";
import { jiraAccountVars, savedJiraAccount, withJiraAccount } from "../forge/jira-account";
import { forgeAccountStore } from "../forge/forge-accounts";
import { readProjectEnv } from "../project-env-file";
import { projectStore } from "../project-store";
import { SECRET_FOR_NEW_ADDRESS, sameEndpoint } from "../utils/masked-secret";
import { callJiraConnector, JiraCallError, type JiraOperation } from "./jira-connector";
import { jiraIpcMain } from "./jira-ipc-guard";
import { type JiraImage, toImageAttachments } from "./shared/jira-attachments";

/** What the settings screen sends to test or read Jira before its settings are saved. */
interface JiraScreenInput {
	/** Lets the main process use the stored token when `apiToken` is the mask. */
	projectId?: string;
	instanceUrl: string;
	email: string;
	apiToken: string;
	/** The key the screen shows, checked with the rest; the stored one otherwise. */
	projectKey?: string;
	/** Cloud, Data Center or chosen from the address; the stored choice otherwise. */
	deployment?: JiraDeployment;
}

/**
 * The project's Jira settings, from its `.workpilot/.env`, or those of the
 * saved Jira account it names (`forge/jira-account.ts`).
 */
export interface JiraConfig {
	instanceUrl: string | null;
	email: string | null;
	apiToken: string | null;
	projectKey: string | null;
	deployment: JiraDeployment;
}

const NO_CONFIG: JiraConfig = {
	instanceUrl: null,
	email: null,
	apiToken: null,
	projectKey: null,
	deployment: "auto",
};

const deploymentOf = (value: unknown): JiraDeployment => (isJiraDeployment(value) ? value : "auto");

/** With `ownOnly`, the project's own settings, without the account it names. */
export function readConfig(project: Project, ownOnly = false): JiraConfig {
	if (!project.autoBuildPath) return NO_CONFIG;
	try {
		const vars = readProjectEnv(project);
		return configOf(ownOnly ? vars : withJiraAccount(vars));
	} catch {
		return NO_CONFIG;
	}
}

function configOf(vars: Record<string, string>): JiraConfig {
	return {
		instanceUrl: vars.JIRA_INSTANCE_URL || null,
		email: vars.JIRA_EMAIL || null,
		apiToken: vars.JIRA_API_TOKEN || null,
		projectKey: vars.JIRA_PROJECT_KEY || null,
		deployment: deploymentOf(vars.JIRA_DEPLOYMENT),
	};
}

/** An address and a token, and the e-mail Jira Cloud also needs (Data Center reads the token alone). */
export type ConfiguredJira = JiraConfig & { instanceUrl: string; apiToken: string };

export const configured = (config: JiraConfig): config is ConfiguredJira =>
	Boolean(
		config.instanceUrl &&
			config.apiToken &&
			(config.email || resolvedJiraDeployment(config.instanceUrl, config.deployment) === "datacenter"),
	);

/** What the runner's environment holds: these settings and nothing else of the project. */
export function runnerEnv(config: ConfiguredJira): Record<string, string> {
	const env: Record<string, string> = {
		JIRA_URL: config.instanceUrl,
		JIRA_API_TOKEN: config.apiToken,
		JIRA_DEPLOYMENT: config.deployment,
	};
	if (config.email) env.JIRA_EMAIL = config.email;
	if (config.projectKey) env.JIRA_PROJECT_KEY = config.projectKey;
	return env;
}

/** The code the screen translates, or the failure's own words. */
function failureOf(error: unknown): string {
	if (error instanceof JiraCallError && isJiraErrorCode(error.code)) return error.code;
	return error instanceof Error ? error.message : String(error);
}

export const projectDir = (project: Project) => path.join(project.path, project.autoBuildPath || "");

/**
 * Register all Jira-related IPC handlers
 */
export function registerJiraHandlers(_agentManager: AgentManager, _getMainWindow: () => BrowserWindow | null): void {
	/** The project and its settings, or the refusal the renderer gets. */
	const projectConfig = (
		projectId: string,
	): { project: Project; config: JiraConfig } | { success: false; error: string } => {
		const project = projectStore.getProject(projectId);
		if (!project) return { success: false, error: "Project not found" };
		return { project, config: readConfig(project) };
	};

	const run = <T>(project: Project, config: ConfiguredJira, operation: JiraOperation, params = {}) =>
		callJiraConnector(projectDir(project), operation, params, runnerEnv(config)) as Promise<T>;

	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_CHECK_CONNECTION,
		async (_, projectId: string): Promise<IPCResult<JiraSyncStatus>> => {
			const found = projectConfig(projectId);
			if ("success" in found) return found;
			const { project, config } = found;
			if (!configured(config)) {
				return { success: true, data: { connected: false, error: "JIRA_NOT_CONFIGURED" } };
			}
			try {
				const info = await run<{ projectKey?: string | null }>(project, config, "test_connection");
				return {
					success: true,
					data: {
						connected: true,
						instanceUrl: config.instanceUrl,
						projectKey: info?.projectKey || config.projectKey || undefined,
					},
				};
			} catch (error: unknown) {
				return { success: true, data: { connected: false, error: failureOf(error) } };
			}
		},
	);

	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_GET_ISSUES,
		async (_, projectId: string, maxItems?: number): Promise<IPCResult<JiraWorkItem[]>> => {
			const found = projectConfig(projectId);
			if ("success" in found) return found;
			const { project, config } = found;
			if (!configured(config)) return { success: false, error: "JIRA_NOT_CONFIGURED" };
			if (!config.projectKey) return { success: false, error: "JIRA_PROJECT_KEY_REQUIRED" };
			try {
				const items = await run<JiraWorkItem[]>(project, config, "list_issues", {
					project_key: config.projectKey,
					max_results: maxItems || 100,
				});
				return { success: true, data: items };
			} catch (error: unknown) {
				return { success: false, error: failureOf(error) };
			}
		},
	);

	// Fetch a single issue directly by its key. Unlike GET_ISSUES (which lists
	// the project backlog and is capped), this resolves any issue — including
	// sub-tasks/custom types or issues outside the listed window — so the
	// import search can find it by key.
	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_GET_ISSUE,
		async (_, projectId: string, issueKey: string): Promise<IPCResult<JiraWorkItem>> => {
			const found = projectConfig(projectId);
			if ("success" in found) return found;
			const { project, config } = found;
			if (!configured(config)) return { success: false, error: "JIRA_NOT_CONFIGURED" };
			try {
				const item = await run<JiraWorkItem>(project, config, "get_issue", { issue_key: issueKey });
				return { success: true, data: item };
			} catch (error: unknown) {
				return { success: false, error: failureOf(error) };
			}
		},
	);

	// The issue's image attachments, downloaded by the runner with the
	// project's credentials so the renderer never holds the token. Returned as
	// task attachments: TASK_CREATE writes them to attachments/, where the
	// attachments preflight reads them before planning. An import never fails
	// on its images: none come back when they cannot be read.
	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_GET_ATTACHMENTS,
		async (_, projectId: string, issueKey: string): Promise<IPCResult<ImageAttachment[]>> => {
			const found = projectConfig(projectId);
			if ("success" in found) return found;
			const { project, config } = found;
			if (!configured(config)) return { success: false, error: "JIRA_NOT_CONFIGURED" };
			try {
				const images = await run<JiraImage[]>(project, config, "get_image_attachments", { issue_key: issueKey });
				return { success: true, data: toImageAttachments(issueKey, images) };
			} catch {
				return { success: true, data: [] };
			}
		},
	);

	/** A configured project's call, its answer or its failure as the screen reads it. */
	const answer = async <T>(
		projectId: string,
		operation: JiraOperation,
		params: (config: ConfiguredJira) => Record<string, unknown> | IPCResult<T>,
	): Promise<IPCResult<T>> => {
		const found = projectConfig(projectId);
		if ("success" in found) return found;
		const { project, config } = found;
		if (!configured(config)) return { success: false, error: "JIRA_NOT_CONFIGURED" };
		const values = params(config);
		if ("success" in values) return values as IPCResult<T>;
		try {
			return { success: true, data: await run<T>(project, config, operation, values) };
		} catch (error: unknown) {
			return { success: false, error: failureOf(error) };
		}
	};

	// A search run by Jira (words, JQL, my tickets, open sprints, types,
	// statuses), one page at a time: the JQL is written by the runner
	// (`src/connectors/jira/jql.py`), never here.
	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_SEARCH_ISSUES,
		(_, projectId: string, query: JiraSearchQuery): Promise<IPCResult<JiraSearchPage>> =>
			answer<JiraSearchPage>(projectId, "search_issues", (config) =>
				config.projectKey
					? {
							project_key: config.projectKey,
							text: query.text,
							jql: query.jql,
							mine: query.mine,
							current_sprint: query.currentSprint,
							open_only: query.openOnly,
							types: query.types,
							statuses: query.statuses,
							cursor: query.cursor,
							max_results: query.maxResults,
						}
					: { success: false, error: "JIRA_PROJECT_KEY_REQUIRED" },
			),
	);

	// Imported cards read again: their status, sprint, points and epic as
	// Jira has them now, and the keys Jira no longer knows.
	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_GET_ISSUES_BY_KEY,
		(_, projectId: string, issueKeys: string[]): Promise<IPCResult<JiraIssuesByKey>> =>
			answer<JiraIssuesByKey>(projectId, "get_issues", () => ({ issue_keys: issueKeys })),
	);

	// The project's issue types and statuses, for the panel's filters.
	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_GET_PROJECT_META,
		(_, projectId: string): Promise<IPCResult<JiraProjectMeta>> =>
			answer<JiraProjectMeta>(projectId, "project_meta", (config) =>
				config.projectKey
					? { project_key: config.projectKey }
					: { success: false, error: "JIRA_PROJECT_KEY_REQUIRED" },
			),
	);

	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_TEST_CONNECTION,
		async (
			_,
			input: {
				projectId?: string;
				instanceUrl: string;
				email: string;
				apiToken: string;
				/** The key the screen shows, checked with the rest; the stored one otherwise. */
				projectKey?: string;
				/** Cloud, Data Center or chosen from the address; the stored choice otherwise. */
				deployment?: JiraDeployment;
				/** A saved Jira account: its address and token replace the fields above. */
				accountId?: string;
			},
		): Promise<IPCResult<JiraSyncStatus>> => {
			// The settings screen holds the mask ENV_GET handed it, never the
			// token: a masked or empty token is the project's stored one.
			// The guard let through one object whose fields are text.
			const typed = input.apiToken.replaceAll(MASKED_SECRET_CHAR, "");
			const project = input.projectId ? projectStore.getProject(input.projectId) : undefined;
			// The fields' masked token is the project's own, never its account's.
			const stored = project ? readConfig(project, true) : null;
			const projectKey =
				input.projectKey === undefined ? (stored?.projectKey ?? null) : input.projectKey || null;
			if (input.accountId) {
				const account = savedJiraAccount(input.accountId);
				if (!account) return { success: false, error: "JIRA_NOT_CONFIGURED" };
				const config = configOf({
					...jiraAccountVars(account, forgeAccountStore().tokenOf(account.id) ?? ""),
					JIRA_PROJECT_KEY: projectKey ?? "",
				});
				return testConnection(project, config);
			}
			// The stored token only goes to the instance it was saved for.
			if (
				!typed &&
				stored?.apiToken &&
				stored.instanceUrl &&
				!sameEndpoint(input.instanceUrl, stored.instanceUrl)
			) {
				return { success: false, error: SECRET_FOR_NEW_ADDRESS };
			}
			const config: JiraConfig = {
				instanceUrl: input.instanceUrl || null,
				email: input.email || null,
				apiToken: typed || (stored?.apiToken ?? null),
				projectKey,
				deployment: deploymentOf(input.deployment ?? stored?.deployment),
			};
			return testConnection(project, config);
		},
	);

	// The statuses of the project's workflows, for the write-back choices
	// (« move the issue to… »), read with what the screen holds.
	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_LIST_STATUSES,
		async (_, input: JiraScreenInput): Promise<IPCResult<JiraProjectStatus[]>> => {
			// The settings screen holds the mask ENV_GET handed it, never the
			// token: a masked or empty token is the project's stored one.
			const typedToken = input.apiToken.replaceAll(MASKED_SECRET_CHAR, "");
			const project = input.projectId ? projectStore.getProject(input.projectId) : undefined;
			const stored = project ? readConfig(project) : null;
			// The stored token only goes to the instance it was saved for.
			if (
				!typedToken &&
				stored?.apiToken &&
				stored.instanceUrl &&
				!sameEndpoint(input.instanceUrl, stored.instanceUrl)
			) {
				return { success: false, error: SECRET_FOR_NEW_ADDRESS };
			}
			const config: JiraConfig = {
				instanceUrl: input.instanceUrl || null,
				email: input.email || null,
				apiToken: typedToken || (stored?.apiToken ?? null),
				projectKey: input.projectKey === undefined ? (stored?.projectKey ?? null) : input.projectKey || null,
				deployment: deploymentOf(input.deployment ?? stored?.deployment),
			};
			if (!configured(config)) return { success: false, error: "JIRA_NOT_CONFIGURED" };
			if (!config.projectKey) return { success: false, error: "JIRA_PROJECT_KEY_REQUIRED" };
			try {
				const statuses = await callJiraConnector(
					project ? projectDir(project) : process.cwd(),
					"list_statuses",
					{ project_key: config.projectKey },
					runnerEnv(config),
				);
				return { success: true, data: statuses as JiraProjectStatus[] };
			} catch (error: unknown) {
				return { success: false, error: failureOf(error) };
			}
		},
	);
}

/** The connection test the settings screen runs, from the project's folder when there is one. */
async function testConnection(project: Project | undefined, config: JiraConfig): Promise<IPCResult<JiraSyncStatus>> {
	if (!configured(config)) return { success: false, error: "JIRA_NOT_CONFIGURED" };
	try {
		const info = await callJiraConnector(
			project ? projectDir(project) : process.cwd(),
			"test_connection",
			{},
			runnerEnv(config),
		);
		const projectKey = (info as { projectKey?: string | null } | undefined)?.projectKey;
		return {
			success: true,
			data: { connected: true, instanceUrl: config.instanceUrl, projectKey: projectKey || undefined },
		};
	} catch (error: unknown) {
		return { success: true, data: { connected: false, error: failureOf(error) } };
	}
}
