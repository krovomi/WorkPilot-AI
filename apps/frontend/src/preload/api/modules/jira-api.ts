import { IPC_CHANNELS, type JiraProjectStatus } from "../../../shared/constants";
import type {
	ImageAttachment,
	IPCResult,
	JiraIssuesByKey,
	JiraProjectMeta,
	JiraSearchPage,
	JiraSearchQuery,
	JiraSyncStatus,
	JiraWorkItem,
} from "../../../shared/types";
import { invokeIpc } from "./ipc-utils";

/**
 * Jira Integration API operations
 */
export interface JiraAPI {
	getJiraIssues: (
		projectId: string,
		maxItems?: number,
	) => Promise<IPCResult<JiraWorkItem[]>>;
	getJiraIssue: (
		projectId: string,
		issueKey: string,
	) => Promise<IPCResult<JiraWorkItem>>;
	checkJiraConnection: (
		projectId: string,
	) => Promise<IPCResult<JiraSyncStatus>>;
	/** One page of a search Jira runs in the project. */
	searchJiraIssues: (
		projectId: string,
		query: JiraSearchQuery,
	) => Promise<IPCResult<JiraSearchPage>>;
	/** These issues as Jira has them now (at most 100 keys). */
	getJiraIssuesByKey: (
		projectId: string,
		issueKeys: string[],
	) => Promise<IPCResult<JiraIssuesByKey>>;
	/** The project's issue types and statuses. */
	getJiraProjectMeta: (projectId: string) => Promise<IPCResult<JiraProjectMeta>>;
	/** The issue's image attachments, as task attachments (base64). */
	getJiraAttachments: (
		projectId: string,
		issueKey: string,
	) => Promise<IPCResult<ImageAttachment[]>>;
	testJiraConnection: (config: {
		/** Lets the main process use the stored token when `apiToken` is the mask. */
		projectId?: string;
		instanceUrl: string;
		email: string;
		apiToken: string;
		/** The key the screen shows, checked with the rest. */
		projectKey?: string;
		deployment?: "auto" | "cloud" | "datacenter";
		accountId?: string;
	}) => Promise<IPCResult<JiraSyncStatus>>;
	/** The statuses of the project's workflows, read with the settings the screen holds. */
	listJiraStatuses: (config: JiraScreenSettings) => Promise<IPCResult<JiraProjectStatus[]>>;
}

/** The settings screen's Jira fields, its token as the mask when not retyped. */
export interface JiraScreenSettings {
	projectId?: string;
	instanceUrl: string;
	email: string;
	apiToken: string;
	projectKey?: string;
	deployment?: "auto" | "cloud" | "datacenter";
	/** A saved Jira account: its address and token replace the fields above. */
	accountId?: string;
}

/**
 * Creates the Jira Integration API implementation
 */
export const createJiraAPI = (): JiraAPI => ({
	getJiraIssues: (
		projectId: string,
		maxItems?: number,
	): Promise<IPCResult<JiraWorkItem[]>> =>
		invokeIpc(IPC_CHANNELS.JIRA_GET_ISSUES, projectId, maxItems),

	getJiraIssue: (
		projectId: string,
		issueKey: string,
	): Promise<IPCResult<JiraWorkItem>> =>
		invokeIpc(IPC_CHANNELS.JIRA_GET_ISSUE, projectId, issueKey),

	checkJiraConnection: (
		projectId: string,
	): Promise<IPCResult<JiraSyncStatus>> =>
		invokeIpc(IPC_CHANNELS.JIRA_CHECK_CONNECTION, projectId),

	searchJiraIssues: (
		projectId: string,
		query: JiraSearchQuery,
	): Promise<IPCResult<JiraSearchPage>> =>
		invokeIpc(IPC_CHANNELS.JIRA_SEARCH_ISSUES, projectId, query),

	getJiraIssuesByKey: (
		projectId: string,
		issueKeys: string[],
	): Promise<IPCResult<JiraIssuesByKey>> =>
		invokeIpc(IPC_CHANNELS.JIRA_GET_ISSUES_BY_KEY, projectId, issueKeys),

	getJiraProjectMeta: (projectId: string): Promise<IPCResult<JiraProjectMeta>> =>
		invokeIpc(IPC_CHANNELS.JIRA_GET_PROJECT_META, projectId),

	getJiraAttachments: (
		projectId: string,
		issueKey: string,
	): Promise<IPCResult<ImageAttachment[]>> =>
		invokeIpc(IPC_CHANNELS.JIRA_GET_ATTACHMENTS, projectId, issueKey),

	testJiraConnection: (config: {
		/** Lets the main process use the stored token when `apiToken` is the mask. */
		projectId?: string;
		instanceUrl: string;
		email: string;
		apiToken: string;
		projectKey?: string;
		deployment?: "auto" | "cloud" | "datacenter";
		accountId?: string;
	}): Promise<IPCResult<JiraSyncStatus>> =>
		invokeIpc(IPC_CHANNELS.JIRA_TEST_CONNECTION, config),

	listJiraStatuses: (config: JiraScreenSettings): Promise<IPCResult<JiraProjectStatus[]>> =>
		invokeIpc(IPC_CHANNELS.JIRA_LIST_STATUSES, config),
});
