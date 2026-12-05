/**
 * @vitest-environment node
 *
 * A saved Jira account (jira-account.ts): lent to the Jira calls only, with
 * the address it was saved for; a missing or foreign account lends no token;
 * the connection test runs through the Jira runner.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/unused" } }));
vi.mock("../../ipc-handlers/jira-connector", () => {
	class JiraCallError extends Error {
		constructor(
			message: string,
			readonly code: string,
		) {
			super(message);
		}
	}
	return { JiraCallError, callJiraConnector: vi.fn() };
});

import type { ForgeAccountView } from "../../../shared/types/forge-accounts";
import { JiraCallError } from "../../ipc-handlers/jira-connector";
import type { ForgeAccountStore } from "../forge-accounts";
import { withForgeAccounts } from "../forge-credentials";
import { jiraAccountVars, savedJiraAccount, testJiraAccount, withJiraAccount } from "../jira-account";

const TOKEN = "jira-test-0000";

const CLOUD: ForgeAccountView = {
	id: "j1",
	forge: "jira",
	label: "Client",
	host: "https://client.atlassian.net",
	username: "me@client.test",
	deployment: "cloud",
	hasToken: true,
	createdAt: "",
};
const DATA_CENTER: ForgeAccountView = {
	id: "j2",
	forge: "jira",
	label: "Corp",
	host: "https://jira.corp.test",
	hasToken: true,
	createdAt: "",
};
const GITLAB: ForgeAccountView = { ...DATA_CENTER, id: "g1", forge: "gitlab" };

function store(): ForgeAccountStore {
	const accounts = [CLOUD, DATA_CENTER, GITLAB];
	return {
		get: (id: string) => accounts.find((account) => account.id === id),
		tokenOf: (id: string) => (id === "j1" || id === "g1" ? TOKEN : undefined),
	} as unknown as ForgeAccountStore;
}

const OWN = {
	JIRA_INSTANCE_URL: "https://own.atlassian.net",
	JIRA_EMAIL: "own@example.com",
	JIRA_API_TOKEN: "own-token",
	JIRA_PROJECT_KEY: "WP",
};

describe("withJiraAccount", () => {
	it("leaves a project without an account as it is", () => {
		expect(withJiraAccount(OWN, store())).toBe(OWN);
	});

	it("puts the account's address, type, e-mail and token in place of the project's own", () => {
		const vars = { ...OWN, JIRA_ACCOUNT_ID: "j1" };
		expect(withJiraAccount(vars, store())).toEqual({
			...vars,
			JIRA_INSTANCE_URL: CLOUD.host,
			JIRA_DEPLOYMENT: "cloud",
			JIRA_EMAIL: CLOUD.username,
			JIRA_API_TOKEN: TOKEN,
		});
		expect(vars.JIRA_API_TOKEN).toBe("own-token");
	});

	it("gives a Data Center account no e-mail, and an undecryptable token as none", () => {
		const lent = withJiraAccount({ ...OWN, JIRA_ACCOUNT_ID: "j2" }, store());
		expect(lent).toMatchObject({ JIRA_DEPLOYMENT: "auto", JIRA_EMAIL: "", JIRA_API_TOKEN: "" });
	});

	it("lends no token for a missing account or one of a forge", () => {
		for (const id of ["gone", "g1"]) {
			const lent = withJiraAccount({ ...OWN, JIRA_ACCOUNT_ID: id }, store());
			expect(lent.JIRA_API_TOKEN).toBe("");
			expect(lent.JIRA_EMAIL).toBe("");
			expect(lent.JIRA_INSTANCE_URL).toBe(OWN.JIRA_INSTANCE_URL);
		}
		expect(savedJiraAccount("g1", store())).toBeUndefined();
		expect(savedJiraAccount("j1", store())).toBe(CLOUD);
	});

	it("is never lent to the forge readers", () => {
		const vars = { ...OWN, JIRA_ACCOUNT_ID: "j1" };
		expect(withForgeAccounts(vars, store())).toBe(vars);
	});

	it("names nothing but Jira's own variables", () => {
		expect(Object.keys(jiraAccountVars(undefined, ""))).toEqual(["JIRA_API_TOKEN", "JIRA_EMAIL"]);
	});
});

describe("testJiraAccount", () => {
	it("runs the runner's connection test with the account alone", async () => {
		const call = vi.fn(async () => ({ instanceUrl: CLOUD.host }));
		await expect(testJiraAccount(CLOUD, TOKEN, call)).resolves.toEqual({ ok: true, username: CLOUD.username });
		expect(call).toHaveBeenCalledWith(process.cwd(), "test_connection", {}, {
			JIRA_URL: CLOUD.host,
			JIRA_API_TOKEN: TOKEN,
			JIRA_DEPLOYMENT: "cloud",
			JIRA_EMAIL: CLOUD.username,
		});
	});

	it("says ok with the account's name when it has no e-mail, and sends none", async () => {
		const call = vi.fn(async (..._args: unknown[]) => ({}));
		await expect(testJiraAccount(DATA_CENTER, TOKEN, call)).resolves.toEqual({ ok: true, username: "Corp" });
		expect(call.mock.calls[0][3]).not.toHaveProperty("JIRA_EMAIL");
	});

	it("reports the code the screen translates, or the words of the failure", async () => {
		const refused = vi.fn(async () => {
			throw new JiraCallError("refused", "JIRA_AUTH_FAILED");
		});
		await expect(testJiraAccount(CLOUD, TOKEN, refused)).resolves.toEqual({ ok: false, error: "JIRA_AUTH_FAILED" });
		const other = vi.fn(async () => {
			throw new JiraCallError("Jira says no", "JIRA_API_ERROR");
		});
		await expect(testJiraAccount(CLOUD, TOKEN, other)).resolves.toEqual({ ok: false, error: "Jira says no" });
		const broken = vi.fn(async () => {
			throw new Error("spawn failed");
		});
		await expect(testJiraAccount(CLOUD, TOKEN, broken)).resolves.toEqual({ ok: false, error: "spawn failed" });
		const odd = vi.fn(async () => {
			throw "odd";
		});
		await expect(testJiraAccount(CLOUD, TOKEN, odd)).resolves.toEqual({ ok: false, error: "odd" });
	});

	it("does not run without a token", async () => {
		const call = vi.fn();
		await expect(testJiraAccount(CLOUD, undefined, call)).resolves.toEqual({ ok: false, error: "No token saved" });
		expect(call).not.toHaveBeenCalled();
	});
});
