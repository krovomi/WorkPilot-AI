/**
 * @vitest-environment node
 *
 * What a card imported from Jira writes back to its issue: the PR linked and
 * commented once, the issue moved to the status the project chose when the
 * PR opens and when it is merged, each step once per card; nothing for a
 * card not from Jira, a project that turned Jira off, or a malformed key; a
 * Jira that does not answer is tried again, three times at most.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() }, app: undefined }));
vi.mock("../app-logger", () => ({ appLog: { info: vi.fn(), warn: vi.fn() } }));
// The runner and the project's settings are the deps under test's own.
vi.mock("../ipc-handlers/jira-connector", () => ({ callJiraConnector: vi.fn() }));
vi.mock("../ipc-handlers/jira-handlers", () => ({
	configured: () => true,
	projectDir: () => "/p",
	readConfig: () => ({}),
	runnerEnv: () => ({}),
}));
vi.mock("../project-env-file", () => ({ readProjectEnv: () => ({}) }));

import {
	type JiraWriteBackDeps,
	jiraPrMerged,
	jiraPrOpened,
	resetJiraWriteBackAttempts,
} from "../jira-write-back";

const PR = "https://github.com/acme/shop/pull/42";
const project = { id: "p1", path: "/p", autoBuildPath: ".workpilot" } as Project;

const card = (metadata: Record<string, unknown> = {}): Task =>
	({ id: "t1", specId: "001-cart", title: "Fix the cart", metadata: { jiraIdentifier: "wp-7", ...metadata } }) as unknown as Task;

let vars: Record<string, string>;
let deps: JiraWriteBackDeps & { call: ReturnType<typeof vi.fn>; writeMetadata: ReturnType<typeof vi.fn> };

beforeEach(() => {
	resetJiraWriteBackAttempts();
	vars = { JIRA_ENABLED: "true" };
	deps = {
		call: vi.fn(async (_p: Project, operation: string) =>
			operation === "move_issue" ? { moved: true, status: "In Review" } : { linked: true, commented: true },
		),
		vars: () => vars,
		writeMetadata: vi.fn((task: Task, _p: Project, patch: Record<string, unknown>) => {
			Object.assign(task.metadata as object, patch);
			return true;
		}),
		language: () => "fr",
	};
});

const calls = () => deps.call.mock.calls.map(([, operation, params]) => [operation, params]);

describe("jiraPrOpened", () => {
	it("links the PR and comments in the app's language, then remembers it", async () => {
		const task = card();
		await jiraPrOpened(task, project, PR, deps);

		expect(calls()).toEqual([
			[
				"link_pull_request",
				{ issue_key: "WP-7", pr_url: PR, title: "Fix the cart", comment: true, language: "fr" },
			],
		]);
		expect(task.metadata?.jiraPrLinked).toBe(PR);

		await jiraPrOpened(task, project, PR, deps);
		expect(deps.call).toHaveBeenCalledTimes(1);
	});

	it("does not comment when the project says so", async () => {
		vars.JIRA_PR_COMMENT = "false";
		await jiraPrOpened(card(), project, PR, deps);
		expect(calls()[0][1]).toMatchObject({ comment: false });
	});

	it("links a new PR of the same card again", async () => {
		const task = card({ jiraPrLinked: "https://github.com/acme/shop/pull/1" });
		await jiraPrOpened(task, project, PR, deps);
		expect(calls()[0][0]).toBe("link_pull_request");
	});

	it("moves the issue to the status chosen for an open PR, once", async () => {
		vars.JIRA_STATUS_ON_PR = "3";
		const task = card();
		await jiraPrOpened(task, project, PR, deps);
		await jiraPrOpened(task, project, PR, deps);

		expect(calls()).toEqual([
			["link_pull_request", expect.any(Object)],
			["move_issue", { issue_key: "WP-7", status_id: "3" }],
		]);
		expect(task.metadata?.jiraMovedOnPr).toBe("3");
	});

	it("applies a choice the workflow cannot reach once, without trying forever", async () => {
		vars.JIRA_STATUS_ON_PR = "3";
		deps.call.mockImplementation(async (_p: Project, operation: string) =>
			operation === "move_issue" ? { moved: false, reason: "no_transition" } : {},
		);
		const task = card();
		await jiraPrOpened(task, project, PR, deps);
		expect(task.metadata?.jiraMovedOnPr).toBe("3");
	});

	it.each([
		["a card not from Jira", { jiraIdentifier: undefined }, {}],
		["a malformed issue key", { jiraIdentifier: "../WP-7" }, {}],
		["a project with Jira turned off", {}, { JIRA_ENABLED: "false" }],
	])("writes nothing for %s", async (_name, metadata, env) => {
		Object.assign(vars, env);
		await jiraPrOpened(card(metadata), project, PR, deps);
		expect(deps.call).not.toHaveBeenCalled();
	});

	it("ignores a status that is not a Jira status id", async () => {
		vars.JIRA_STATUS_ON_PR = "Done; rm -rf";
		await jiraPrOpened(card(), project, PR, deps);
		expect(calls().map(([operation]) => operation)).toEqual(["link_pull_request"]);
	});

	it("never throws, keeps nothing on a failure, and stops after three attempts", async () => {
		deps.call.mockRejectedValue(Object.assign(new Error("down"), { code: "JIRA_UNREACHABLE" }));
		const task = card();
		for (let i = 0; i < 5; i += 1) await jiraPrOpened(task, project, PR, deps);

		expect(deps.call).toHaveBeenCalledTimes(3);
		expect(task.metadata?.jiraPrLinked).toBeUndefined();
	});
});

describe("jiraPrMerged", () => {
	it("moves the issue to the status chosen for a merge, once", async () => {
		vars.JIRA_STATUS_ON_MERGE = "10001";
		const task = card();
		await jiraPrMerged(task, project, deps);
		await jiraPrMerged(task, project, deps);

		expect(calls()).toEqual([["move_issue", { issue_key: "WP-7", status_id: "10001" }]]);
		expect(task.metadata?.jiraMovedOnMerge).toBe("10001");
	});

	it("does nothing when no status was chosen", async () => {
		await jiraPrMerged(card(), project, deps);
		expect(deps.call).not.toHaveBeenCalled();
	});
});
