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
] as const;

export type JiraErrorCode = (typeof JIRA_ERROR_CODES)[number];

export const isJiraErrorCode = (value: unknown): value is JiraErrorCode =>
	typeof value === "string" && (JIRA_ERROR_CODES as readonly string[]).includes(value);
