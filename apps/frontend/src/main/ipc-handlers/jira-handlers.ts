/**
 * The Jira handlers: the connection, the project's issues, one issue and its
 * images, the project's statuses (write-back choices, `jira-write-back.ts`). Jira is reached through the backend runner (`jira-connector.ts`),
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
import type { ImageAttachment, IPCResult, JiraSyncStatus, JiraWorkItem, Project } from "../../shared/types";
import type { AgentManager } from "../agent";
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

/** The project's Jira settings, from its `.workpilot/.env`. */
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

export function readConfig(project: Project): JiraConfig {
	if (!project.autoBuildPath) return NO_CONFIG;
	try {
		const vars = readProjectEnv(project);
		return {
			instanceUrl: vars.JIRA_INSTANCE_URL || null,
			email: vars.JIRA_EMAIL || null,
			apiToken: vars.JIRA_API_TOKEN || null,
			projectKey: vars.JIRA_PROJECT_KEY || null,
			deployment: deploymentOf(vars.JIRA_DEPLOYMENT),
		};
	} catch {
		return NO_CONFIG;
	}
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

	/** The settings the screen holds: what it typed, the stored token behind its mask. */
	const typedConfig = (input: JiraScreenInput): { project?: Project; config: JiraConfig } | { error: string } => {
		// The settings screen holds the mask ENV_GET handed it, never the
		// token: a masked or empty token is the project's stored one.
		// The guard let through one object whose fields are text.
		const typed = input.apiToken.replaceAll(MASKED_SECRET_CHAR, "");
		const project = input.projectId ? projectStore.getProject(input.projectId) : undefined;
		const stored = project ? readConfig(project) : null;
		// The stored token only goes to the instance it was saved for.
		if (
			!typed &&
			stored?.apiToken &&
			stored.instanceUrl &&
			!sameEndpoint(input.instanceUrl, stored.instanceUrl)
		) {
			return { error: SECRET_FOR_NEW_ADDRESS };
		}
		return {
			project,
			config: {
				instanceUrl: input.instanceUrl || null,
				email: input.email || null,
				apiToken: typed || (stored?.apiToken ?? null),
				projectKey: input.projectKey === undefined ? (stored?.projectKey ?? null) : input.projectKey || null,
				deployment: deploymentOf(input.deployment ?? stored?.deployment),
			},
		};
	};

	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_TEST_CONNECTION,
		async (_, input: JiraScreenInput): Promise<IPCResult<JiraSyncStatus>> => {
			const typed = typedConfig(input);
			if ("error" in typed) return { success: false, error: typed.error };
			const { project, config } = typed;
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
		},
	);

	// The statuses of the project's workflows, for the write-back choices
	// (« move the issue to… »), read with what the screen holds.
	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_LIST_STATUSES,
		async (_, input: JiraScreenInput): Promise<IPCResult<JiraProjectStatus[]>> => {
			const typed = typedConfig(input);
			if ("error" in typed) return { success: false, error: typed.error };
			const { project, config } = typed;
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
