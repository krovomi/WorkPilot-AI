/**
 * @vitest-environment node
 *
 * What the renderer may send to the Jira handlers: an issue key, a bounded
 * list size, the connection test's own four fields; anything else is refused
 * before a handler runs.
 */
import { describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = vi.hoisted(() => new Map<string, Handler>());

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: Handler) => handlers.set(channel, handler),
	},
}));

import { isIssueKey, jiraArgsAllowed, jiraIpcMain } from "../jira-ipc-guard";

const allowed = (channel: string, ...args: unknown[]) => jiraArgsAllowed(channel, ["p-1", ...args]);

describe("what the renderer may send to Jira", () => {
	it("reads an issue key as PROJ-123 only", () => {
		for (const key of ["WP-1", "wp-12", "AB_C2-99"]) expect(isIssueKey(key)).toBe(true);
		for (const key of ["", "WP", "WP-", "1-2", "WP-1/x", "../WP-1", "WP-1?fields=x", "WP 1", 7, null]) {
			expect(isIssueKey(key)).toBe(false);
		}
	});

	it("takes nothing but the project id to check the connection", () => {
		expect(allowed(IPC_CHANNELS.JIRA_CHECK_CONNECTION)).toBe(true);
		expect(allowed(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "extra")).toBe(false);
	});

	it("takes a bounded list size", () => {
		const list = IPC_CHANNELS.JIRA_GET_ISSUES;
		expect(allowed(list)).toBe(true);
		expect(allowed(list, 100)).toBe(true);
		expect(allowed(list, 1000)).toBe(true);
		expect(allowed(list, 1001)).toBe(false);
		expect(allowed(list, 0)).toBe(false);
		expect(allowed(list, "100")).toBe(false);
		expect(allowed(list, 100, "extra")).toBe(false);
	});

	it("takes one issue key to read an issue or its images", () => {
		for (const channel of [IPC_CHANNELS.JIRA_GET_ISSUE, IPC_CHANNELS.JIRA_GET_ATTACHMENTS]) {
			expect(allowed(channel, "WP-7")).toBe(true);
			expect(allowed(channel, "WP-7/comment")).toBe(false);
			expect(allowed(channel)).toBe(false);
			expect(allowed(channel, "WP-7", "extra")).toBe(false);
		}
	});

	it("takes a search of known fields, each within the runner's bounds", () => {
		const search = IPC_CHANNELS.JIRA_SEARCH_ISSUES;
		expect(allowed(search, {})).toBe(true);
		expect(
			allowed(search, {
				text: "login",
				jql: "labels = a",
				mine: true,
				currentSprint: false,
				openOnly: true,
				types: ["Bug"],
				statuses: ["To Do"],
				cursor: "eyJ0b2tlbiI6MX0=",
				maxResults: 50,
			}),
		).toBe(true);
		for (const bad of [
			{ other: 1 },
			{ text: "x".repeat(201) },
			{ jql: "x".repeat(2001) },
			{ mine: "yes" },
			{ types: "Bug" },
			{ types: Array(21).fill("Bug") },
			{ statuses: ["s".repeat(256)] },
			{ cursor: "a b" },
			{ cursor: "" },
			{ maxResults: 101 },
			{ maxResults: 0 },
			null,
			[],
			"text",
		]) {
			expect(allowed(search, bad)).toBe(false);
		}
		expect(allowed(search)).toBe(false);
		expect(allowed(search, {}, "extra")).toBe(false);
	});

	it("takes 1 to 100 issue keys to read again, and nothing to read the project's types", () => {
		const keys = IPC_CHANNELS.JIRA_GET_ISSUES_BY_KEY;
		expect(allowed(keys, ["WP-1", "WP-2"])).toBe(true);
		expect(allowed(keys, [])).toBe(false);
		expect(allowed(keys, Array(101).fill("WP-1"))).toBe(false);
		expect(allowed(keys, ["WP-1/x"])).toBe(false);
		expect(allowed(keys, "WP-1")).toBe(false);
		expect(allowed(IPC_CHANNELS.JIRA_GET_PROJECT_META)).toBe(true);
		expect(allowed(IPC_CHANNELS.JIRA_GET_PROJECT_META, "x")).toBe(false);
	});

	it("takes the connection test's own fields, project id optional", () => {
		const test = (...args: unknown[]) => jiraArgsAllowed(IPC_CHANNELS.JIRA_TEST_CONNECTION, args);
		const fields = { instanceUrl: "https://x.atlassian.net", email: "a@b.c", apiToken: "t" };
		expect(test(fields)).toBe(true);
		expect(test({ ...fields, projectId: "p-1" })).toBe(true);
		expect(test({ ...fields, projectId: undefined })).toBe(true);
		expect(test({ ...fields, extra: "x" })).toBe(false);
		expect(test({ ...fields, apiToken: 7 })).toBe(false);
		expect(test({ ...fields, deployment: "datacenter" })).toBe(true);
		expect(test({ ...fields, deployment: undefined })).toBe(true);
		expect(test({ ...fields, deployment: "mainframe" })).toBe(false);
		expect(test({ ...fields, accountId: "acc-1" })).toBe(true);
		expect(test({ ...fields, accountId: 7 })).toBe(false);
		expect(test({ ...fields, email: "x".repeat(4097) })).toBe(false);
		expect(test([fields])).toBe(false);
		expect(test(null)).toBe(false);
		expect(test(fields, "extra")).toBe(false);
	});

	it("takes the screen's fields to read the statuses, nothing else", () => {
		const statuses = (...args: unknown[]) => jiraArgsAllowed(IPC_CHANNELS.JIRA_LIST_STATUSES, args);
		const fields = { instanceUrl: "https://x.atlassian.net", email: "a@b.c", apiToken: "t", projectKey: "WP" };
		expect(statuses(fields)).toBe(true);
		expect(statuses({ ...fields, projectId: "p-1" })).toBe(true);
		expect(statuses({ ...fields, statusId: "3" })).toBe(false);
		expect(statuses("p-1", fields)).toBe(false);
		expect(statuses(fields, "extra")).toBe(false);
	});

	it("refuses before the handler runs, on both kinds of channel", async () => {
		const listener = vi.fn(async () => "ran");
		jiraIpcMain.handle(IPC_CHANNELS.JIRA_GET_ISSUE, listener);
		jiraIpcMain.handle(IPC_CHANNELS.JIRA_TEST_CONNECTION, listener);
		// Electron turns a handler's throw into the invoke's rejection.
		const invoke = (channel: string) => async (...args: unknown[]) => (handlers.get(channel) as Handler)({}, ...args);
		const issue = invoke(IPC_CHANNELS.JIRA_GET_ISSUE);
		const test = invoke(IPC_CHANNELS.JIRA_TEST_CONNECTION);
		await expect(issue("p-1", "../x")).rejects.toThrow("Invalid Jira arguments");
		await expect(test("not an object")).rejects.toThrow("Invalid Jira arguments");
		expect(listener).not.toHaveBeenCalled();
		await expect(issue("p-1", "WP-1")).resolves.toBe("ran");
		await expect(test({ instanceUrl: "u", email: "e", apiToken: "t" })).resolves.toBe("ran");
	});
});
