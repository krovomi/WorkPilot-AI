/**
 * @vitest-environment node
 *
 * Jira's side of a linked card: the issue read by key, the comment written
 * and removed, all by the Jira runner with the project's settings.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../shared/types";

const env = vi.hoisted(() => ({ vars: {} as Record<string, string>, throws: false }));
const runner = vi.hoisted(() => vi.fn());

vi.mock("../../project-env-file", () => ({
	readProjectEnv: () => {
		if (env.throws) throw new Error("unreadable");
		return env.vars;
	},
}));
vi.mock("../../ipc-handlers/jira-connector", () => ({ callJiraConnector: runner }));
vi.mock("../../ipc-handlers/jira-handlers", () => ({
	readConfig: () => ({
		instanceUrl: env.vars.JIRA_INSTANCE_URL || null,
		email: env.vars.JIRA_EMAIL || null,
		apiToken: env.vars.JIRA_API_TOKEN || null,
		projectKey: null,
		deployment: "auto",
	}),
	configured: (config: { instanceUrl: string | null; apiToken: string | null }) =>
		Boolean(config.instanceUrl && config.apiToken),
	projectDir: (project: Project) => `${project.path}/${project.autoBuildPath}`,
	runnerEnv: (config: { instanceUrl: string }) => ({ JIRA_URL: config.instanceUrl }),
}));

import { TrackerLinkError } from "../adapter";
import { defaultJiraAdapterDeps, jiraAdapter } from "../jira-adapter";

const project = { id: "p1", name: "Shop", path: "/repo", autoBuildPath: ".workpilot" } as Project;
const ON = { JIRA_ENABLED: "true", JIRA_INSTANCE_URL: "https://acme.atlassian.net", JIRA_API_TOKEN: "t" };

beforeEach(() => {
	env.vars = { ...ON };
	env.throws = false;
	runner.mockReset();
});

describe("whether a project has Jira", () => {
	it("needs Jira switched on and complete, in a project with its settings folder", () => {
		const jira = jiraAdapter();
		expect(jira.kind).toBe("jira");
		expect(jira.available(project)).toBe(true);
		env.vars = { ...ON, JIRA_ENABLED: "false" };
		expect(jira.available(project)).toBe(false);
		env.vars = { JIRA_ENABLED: "true" };
		expect(jira.available(project)).toBe(false);
		env.vars = {};
		expect(jira.available(project)).toBe(false);
		env.throws = true;
		expect(jira.available(project)).toBe(false);
		expect(jira.available({ ...project, autoBuildPath: undefined } as unknown as Project)).toBe(false);
	});
});

describe("the runner calls", () => {
	it("run with the project's settings, and not at all without Jira", async () => {
		runner.mockResolvedValue({ id: "WP-1" });
		await defaultJiraAdapterDeps.call(project, "get_issue", { issue_key: "WP-1" });
		expect(runner).toHaveBeenCalledWith(
			"/repo/.workpilot",
			"get_issue",
			{ issue_key: "WP-1" },
			{ JIRA_URL: "https://acme.atlassian.net" },
		);
		env.vars = {};
		await expect(defaultJiraAdapterDeps.call(project, "get_issue", {})).rejects.toBeInstanceOf(TrackerLinkError);
	});
});

describe("the issue read by key", () => {
	it("becomes a ticket of the model", async () => {
		runner.mockResolvedValue({
			id: "wp-3",
			title: "Checkout fails",
			state: "In Progress",
			workItemType: "Bug",
			url: "https://acme.atlassian.net/browse/WP-3",
		});
		expect(await jiraAdapter().lookup(project, "WP-3")).toEqual({
			tracker: "jira",
			key: "WP-3",
			url: "https://acme.atlassian.net/browse/WP-3",
			title: "Checkout fails",
			state: "In Progress",
			type: "Bug",
		});
	});

	it("keeps no address that is not a web page, and fills what Jira left out", async () => {
		runner.mockResolvedValue({ url: "javascript:alert(1)", title: 3 });
		expect(await jiraAdapter().lookup(project, "WP-3")).toEqual({
			tracker: "jira",
			key: "WP-3",
			url: "",
			title: "",
			state: undefined,
			type: undefined,
		});
		runner.mockResolvedValue(null);
		expect((await jiraAdapter().lookup(project, "WP-4")).key).toBe("WP-4");
	});
});

describe("the comment naming the card", () => {
	it("is written by the runner and named by its id", async () => {
		const call = vi.fn().mockResolvedValue({ id: "10001" });
		const jira = jiraAdapter({ call, available: () => true });
		expect(await jira.addComment(project, "WP-3", "Linked")).toBe("10001");
		expect(call).toHaveBeenCalledWith(project, "add_comment", { issue_key: "WP-3", text: "Linked" });
	});

	it("is refused when Jira gives back no id", async () => {
		for (const answer of [{}, { id: "" }, { id: 4 }, null]) {
			const jira = jiraAdapter({ call: vi.fn().mockResolvedValue(answer), available: () => true });
			await expect(jira.addComment(project, "WP-3", "x")).rejects.toMatchObject({ code: "TRACKER_SAVE_FAILED" });
		}
	});

	it("is removed by its id", async () => {
		const call = vi.fn().mockResolvedValue({ deleted: false });
		await jiraAdapter({ call, available: () => true }).deleteComment(project, "WP-3", "10001");
		expect(call).toHaveBeenCalledWith(project, "delete_comment", { issue_key: "WP-3", comment_id: "10001" });
	});
});
