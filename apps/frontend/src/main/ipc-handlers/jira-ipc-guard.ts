/**
 * The `ipcMain` the Jira handlers (`jira-handlers.ts`) register on, as
 * `azure-devops-ipc-guard.ts` does for Azure DevOps. What the renderer sends
 * after the project id reaches the connector as a value, so it is checked
 * before the handler runs: an issue key reads `PROJ-123`, a list size is a
 * bounded positive integer, a search names known fields within the runner's
 * bounds, and the connection test carries its own texts only. A refused
 * `invoke` rejects.
 */

import { IPC_CHANNELS, isJiraDeployment } from "../../shared/constants";
import { type ArgChecks, argsAllowed, guardedIpcMain, isNumber, isText } from "./github/ipc-arg-guard";

/** More issues than one list asks Jira for. */
const MAX_ISSUES = 1000;
/** A Jira project key is at most 255 characters, the issue number follows it. */
const ISSUE_KEY = /^[A-Za-z][A-Za-z0-9_]{0,254}-\d{1,18}$/;
/** An address, an e-mail, a token or a project id the settings screen sends. */
const MAX_FIELD = 4096;
/** The runner's own bounds on a search (`src/connectors/jira/jql.py`). */
const MAX_TEXT = 200;
const MAX_JQL = 2000;
const MAX_VALUES = 20;
const MAX_VALUE = 255;
const MAX_PAGE = 100;
/** Issues one refresh reads again. */
const MAX_KEYS = 100;
/** A page cursor: Jira Cloud's `nextPageToken` or a Data Center offset, printable ASCII. */
const CURSOR = /^[\x21-\x7e]{1,4096}$/;

export const isIssueKey = (value: unknown): value is string => isText(value) && ISSUE_KEY.test(value);
const optional = (check: (value: unknown) => boolean) => (value: unknown) => value === undefined || check(value);
const isField = (value: unknown) => isText(value) && value.length <= MAX_FIELD;
const isConnectionTest = (value: unknown) =>
	typeof value === "object" &&
	value !== null &&
	!Array.isArray(value) &&
	Object.entries(value).every(
		([key, field]) =>
			((key === "projectId" || key === "projectKey" || key === "accountId") && optional(isField)(field)) ||
			((key === "instanceUrl" || key === "email" || key === "apiToken") && isField(field)) ||
			(key === "deployment" && optional(isJiraDeployment)(field)),
	);

const isShortText = (max: number) => (value: unknown) => isText(value) && value.length <= max;
const isNameList = (value: unknown) =>
	Array.isArray(value) && value.length <= MAX_VALUES && value.every(isShortText(MAX_VALUE));
const isFlag = (value: unknown) => typeof value === "boolean";
const SEARCH_FIELDS: Record<string, (value: unknown) => boolean> = {
	text: isShortText(MAX_TEXT),
	jql: isShortText(MAX_JQL),
	mine: isFlag,
	currentSprint: isFlag,
	openOnly: isFlag,
	types: isNameList,
	statuses: isNameList,
	cursor: (value) => isText(value) && CURSOR.test(value),
	maxResults: (value) => isNumber(value) && value <= MAX_PAGE,
};

/** A search of the import panel: known fields only, each within the runner's bounds. */
export const isJiraSearch = (value: unknown): boolean =>
	typeof value === "object" &&
	value !== null &&
	!Array.isArray(value) &&
	Object.entries(value).every(
		([key, field]) => Object.hasOwn(SEARCH_FIELDS, key) && optional(SEARCH_FIELDS[key])(field),
	);

const isIssueKeyList = (value: unknown) =>
	Array.isArray(value) && value.length > 0 && value.length <= MAX_KEYS && value.every(isIssueKey);

const CHECKS: ArgChecks = {
	[IPC_CHANNELS.JIRA_CHECK_CONNECTION]: (args) => args.length === 0,
	[IPC_CHANNELS.JIRA_GET_ISSUES]: ([maxItems, ...rest]) =>
		rest.length === 0 && optional((n) => isNumber(n) && n <= MAX_ISSUES)(maxItems),
	[IPC_CHANNELS.JIRA_GET_ISSUE]: ([issueKey, ...rest]) => rest.length === 0 && isIssueKey(issueKey),
	[IPC_CHANNELS.JIRA_GET_ATTACHMENTS]: ([issueKey, ...rest]) => rest.length === 0 && isIssueKey(issueKey),
	[IPC_CHANNELS.JIRA_SEARCH_ISSUES]: ([query, ...rest]) => rest.length === 0 && isJiraSearch(query),
	[IPC_CHANNELS.JIRA_GET_ISSUES_BY_KEY]: ([keys, ...rest]) => rest.length === 0 && isIssueKeyList(keys),
	[IPC_CHANNELS.JIRA_GET_PROJECT_META]: (args) => args.length === 0,
};

/** The connection test and the statuses take one object and no project id first. */
const TEST_CHECKS: ArgChecks = {
	[IPC_CHANNELS.JIRA_TEST_CONNECTION]: ([input, ...rest]) => rest.length === 0 && isConnectionTest(input),
	[IPC_CHANNELS.JIRA_LIST_STATUSES]: ([input, ...rest]) => rest.length === 0 && isConnectionTest(input),
};

/** The channels that take the screen's settings, not a project id first. */
const SCREEN_CHANNELS: readonly string[] = [IPC_CHANNELS.JIRA_TEST_CONNECTION, IPC_CHANNELS.JIRA_LIST_STATUSES];

/** Whether the arguments a channel received (project id first) may reach its handler. */
export const jiraArgsAllowed = (channel: string, args: unknown[]): boolean =>
	SCREEN_CHANNELS.includes(channel)
		? argsAllowed(TEST_CHECKS, channel, args, 0)
		: argsAllowed(CHECKS, channel, args);

const projectChannels = guardedIpcMain(CHECKS, "Invalid Jira arguments");
const testChannel = guardedIpcMain(TEST_CHECKS, "Invalid Jira arguments", 0);

export const jiraIpcMain = {
	handle: (channel: string, listener: Parameters<typeof projectChannels.handle>[1]) =>
		(SCREEN_CHANNELS.includes(channel) ? testChannel : projectChannels).handle(channel, listener),
};
