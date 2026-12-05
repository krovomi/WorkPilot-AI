/**
 * What a Jira call failed on, as the main process names it
 * (`apps/backend/runners/jira/connector_call.py`): the screen shows each in
 * the app's language (`settings:jiraErrors.<code>`), and any other failure
 * as Jira worded it.
 */
export const JIRA_ERROR_CODES = [
	"JIRA_NOT_CONFIGURED",
	"JIRA_PROJECT_KEY_REQUIRED",
	"JIRA_AUTH_FAILED",
	"JIRA_PROJECT_NOT_FOUND",
	"JIRA_ISSUE_NOT_FOUND",
	"JIRA_UNREACHABLE",
	"JIRA_INVALID_PROJECT_KEY",
	"JIRA_INVALID_ISSUE_KEY",
	"JIRA_PYTHON_UNAVAILABLE",
	"JIRA_INVALID_QUERY",
] as const;

export type JiraErrorCode = (typeof JIRA_ERROR_CODES)[number];

export const isJiraErrorCode = (value: unknown): value is JiraErrorCode =>
	typeof value === "string" && (JIRA_ERROR_CODES as readonly string[]).includes(value);

/**
 * Where a Jira lives: `cloud` (Atlassian-hosted, e-mail + API token),
 * `datacenter` (Data Center or Server, personal access token), `auto`
 * (Cloud for an Atlassian address, Data Center otherwise). Same rule as the
 * backend client (`src/connectors/jira/client.py`).
 */
export const JIRA_DEPLOYMENTS = ["auto", "cloud", "datacenter"] as const;

export type JiraDeployment = (typeof JIRA_DEPLOYMENTS)[number];

export const isJiraDeployment = (value: unknown): value is JiraDeployment =>
	typeof value === "string" && (JIRA_DEPLOYMENTS as readonly string[]).includes(value);

const CLOUD_HOST_SUFFIXES = [".atlassian.net", ".jira.com", ".jira-dev.com"];

/** Whether an address is a site Atlassian hosts. */
export function isJiraCloudAddress(url: string): boolean {
	try {
		const host = new URL(url).hostname.toLowerCase();
		return CLOUD_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix));
	} catch {
		return false;
	}
}

/** The deployment a setting resolves to for an address. */
export function resolvedJiraDeployment(url: string, deployment: unknown): "cloud" | "datacenter" {
	if (deployment === "cloud" || deployment === "datacenter") return deployment;
	return isJiraCloudAddress(url) ? "cloud" : "datacenter";
}
