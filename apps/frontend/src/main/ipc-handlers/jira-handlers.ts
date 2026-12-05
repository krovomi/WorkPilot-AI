/**
 * The Jira handlers: the connection, the project's issues, one issue and its
 * images. Jira is reached through the backend runner (`jira-connector.ts`),
 * the project's credentials in its environment only. Every channel registers
 * on `jiraIpcMain` (`jira-ipc-guard.ts`), which checks what the renderer
 * sends before the handler runs. A failure the screen knows travels as its
 * code (`shared/constants/jira.ts`), anything else as Jira worded it.
 */

import path from "node:path";
import type { BrowserWindow } from "electron";
import { IPC_CHANNELS, isJiraErrorCode, MASKED_SECRET_CHAR } from "../../shared/constants";
import type { ImageAttachment, IPCResult, JiraSyncStatus, JiraWorkItem, Project } from "../../shared/types";
import type { AgentManager } from "../agent";
import { readProjectEnv } from "../project-env-file";
import { projectStore } from "../project-store";
import { SECRET_FOR_NEW_ADDRESS, sameEndpoint } from "../utils/masked-secret";
import { callJiraConnector, JiraCallError, type JiraOperation } from "./jira-connector";
import { jiraIpcMain } from "./jira-ipc-guard";
import { downloadJiraImageAttachments } from "./shared/jira-attachments";

/** The project's Jira settings, from its `.workpilot/.env`. */
interface JiraConfig {
	instanceUrl: string | null;
	email: string | null;
	apiToken: string | null;
	projectKey: string | null;
}

const NO_CONFIG: JiraConfig = { instanceUrl: null, email: null, apiToken: null, projectKey: null };

function readConfig(project: Project): JiraConfig {
	if (!project.autoBuildPath) return NO_CONFIG;
	try {
		const vars = readProjectEnv(project);
		return {
			instanceUrl: vars.JIRA_INSTANCE_URL || null,
			email: vars.JIRA_EMAIL || null,
			apiToken: vars.JIRA_API_TOKEN || null,
			projectKey: vars.JIRA_PROJECT_KEY || null,
		};
	} catch {
		return NO_CONFIG;
	}
}

const configured = (config: JiraConfig): config is JiraConfig & { instanceUrl: string; email: string; apiToken: string } =>
	Boolean(config.instanceUrl && config.email && config.apiToken);

/** What the runner's environment holds: these settings and nothing else of the project. */
function runnerEnv(config: JiraConfig): Record<string, string> {
	const env: Record<string, string> = {};
	if (config.instanceUrl) env.JIRA_URL = config.instanceUrl;
	if (config.email) env.JIRA_EMAIL = config.email;
	if (config.apiToken) env.JIRA_API_TOKEN = config.apiToken;
	if (config.projectKey) env.JIRA_PROJECT_KEY = config.projectKey;
	return env;
}

/** The code the screen translates, or the failure's own words. */
function failureOf(error: unknown): string {
	if (error instanceof JiraCallError && isJiraErrorCode(error.code)) return error.code;
	return error instanceof Error ? error.message : String(error);
}

const projectDir = (project: Project) => path.join(project.path, project.autoBuildPath || "");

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

	const run = <T>(project: Project, config: JiraConfig, operation: JiraOperation, params = {}) =>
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

	// The issue's image attachments, downloaded in the main process with the
	// project's credentials so the renderer never holds the token. Returned as
	// task attachments: TASK_CREATE writes them to attachments/, where the
	// attachments preflight reads them before planning.
	jiraIpcMain.handle(
		IPC_CHANNELS.JIRA_GET_ATTACHMENTS,
		async (_, projectId: string, issueKey: string): Promise<IPCResult<ImageAttachment[]>> => {
			const found = projectConfig(projectId);
			if ("success" in found) return found;
			const { config } = found;
			if (!configured(config)) return { success: false, error: "JIRA_NOT_CONFIGURED" };
			const images = await downloadJiraImageAttachments(
				{ instanceUrl: config.instanceUrl, email: config.email, apiToken: config.apiToken },
				issueKey,
			);
			return { success: true, data: images };
		},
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
			},
		): Promise<IPCResult<JiraSyncStatus>> => {
			// The settings screen holds the mask ENV_GET handed it, never the
			// token: a masked or empty token is the project's stored one.
			const typed = String(input?.apiToken ?? "").replaceAll(MASKED_SECRET_CHAR, "");
			const project = input?.projectId ? projectStore.getProject(input.projectId) : undefined;
			const stored = project ? readConfig(project) : null;
			// The stored token only goes to the instance it was saved for.
			if (
				!typed &&
				stored?.apiToken &&
				stored.instanceUrl &&
				!sameEndpoint(String(input?.instanceUrl ?? ""), stored.instanceUrl)
			) {
				return { success: false, error: SECRET_FOR_NEW_ADDRESS };
			}
			const config: JiraConfig = {
				instanceUrl: input?.instanceUrl || null,
				email: input?.email || null,
				apiToken: typed || (stored?.apiToken ?? null),
				projectKey: input?.projectKey === undefined ? (stored?.projectKey ?? null) : input.projectKey || null,
			};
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
}
