/**
 * @vitest-environment node
 *
 * The saved Jira account lent to the agents' Jira MCP server
 * (jira-mcp-env.ts): only when an agent will start that server.
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({ app: { getPath: () => "/unused" } }));
vi.mock("../../ipc-handlers/jira-connector", () => ({ JiraCallError: Error, callJiraConnector: vi.fn() }));

import type { ForgeAccountView } from "../../../shared/types/forge-accounts";
import type { ForgeAccountStore } from "../forge-accounts";
import { agentsUseJiraMcp, withJiraMcpAccount } from "../jira-mcp-env";

const TOKEN = "jira-mcp-test-0000";

const DATA_CENTER: ForgeAccountView = {
	id: "j2",
	forge: "jira",
	label: "Corp",
	host: "https://jira.corp.test",
	deployment: "datacenter",
	hasToken: true,
	createdAt: "",
};

function store(): ForgeAccountStore & { reads: number } {
	const s = {
		reads: 0,
		get(id: string) {
			s.reads += 1;
			return id === "j2" ? DATA_CENTER : undefined;
		},
		tokenOf: (id: string) => (id === "j2" ? TOKEN : undefined),
	};
	return s as unknown as ForgeAccountStore & { reads: number };
}

const PROJECT = {
	JIRA_ENABLED: "true",
	JIRA_ACCOUNT_ID: "j2",
	JIRA_PROJECT_KEY: "OPS",
	AGENT_MCP_coder_ADD: "context7, Jira",
};

describe("agentsUseJiraMcp", () => {
	it("needs an agent given jira", () => {
		expect(agentsUseJiraMcp(PROJECT)).toBe(true);
		expect(agentsUseJiraMcp({ ...PROJECT, AGENT_MCP_coder_ADD: "context7,jira-tools" })).toBe(false);
		expect(agentsUseJiraMcp({ ...PROJECT, AGENT_MCP_coder_ADD: "", AGENT_MCP_QA_REVIEWER_ADD: "jira" })).toBe(true);
		expect(agentsUseJiraMcp({ ...PROJECT, AGENT_MCP_coder_ADD: "", AGENT_MCP_coder_REMOVE: "jira" })).toBe(false);
	});

	it("is off when Jira or its server is turned off", () => {
		expect(agentsUseJiraMcp({ ...PROJECT, JIRA_ENABLED: "false" })).toBe(false);
		const { JIRA_ENABLED: _enabled, ...unsaid } = PROJECT;
		expect(agentsUseJiraMcp(unsaid)).toBe(true);
		expect(agentsUseJiraMcp({ ...PROJECT, JIRA_MCP_SERVER: " OFF " })).toBe(false);
		expect(agentsUseJiraMcp({ ...PROJECT, JIRA_MCP_SERVER: "community" })).toBe(true);
	});

	it("leaves the place to a custom server named jira", () => {
		expect(agentsUseJiraMcp({ ...PROJECT, CUSTOM_MCP_SERVERS: '[{"id":"jira","command":"x"}]' })).toBe(false);
		expect(agentsUseJiraMcp({ ...PROJECT, CUSTOM_MCP_SERVERS: '[{"id":"other"}, null, "jira"]' })).toBe(true);
		expect(agentsUseJiraMcp({ ...PROJECT, CUSTOM_MCP_SERVERS: '{"id":"jira"}' })).toBe(true);
		expect(agentsUseJiraMcp({ ...PROJECT, CUSTOM_MCP_SERVERS: "not json" })).toBe(true);
	});
});

describe("withJiraMcpAccount", () => {
	it("lends the account's address and token when an agent starts the server", () => {
		const accounts = store();
		const vars = { ...PROJECT, JIRA_API_TOKEN: "own-token" };
		const lent = withJiraMcpAccount(vars, accounts);
		expect(lent).toMatchObject({
			JIRA_INSTANCE_URL: "https://jira.corp.test",
			JIRA_DEPLOYMENT: "datacenter",
			JIRA_API_TOKEN: TOKEN,
			JIRA_PROJECT_KEY: "OPS",
		});
		expect(vars.JIRA_API_TOKEN).toBe("own-token");
	});

	it("lends nothing, without reading the store, when no agent needs it or no account is named", () => {
		const accounts = store();
		const idle = { ...PROJECT, AGENT_MCP_coder_ADD: "context7" };
		expect(withJiraMcpAccount(idle, accounts)).toBe(idle);
		const own = { ...PROJECT, JIRA_ACCOUNT_ID: "" };
		expect(withJiraMcpAccount(own, accounts)).toBe(own);
		expect(accounts.reads).toBe(0);
	});

	it("gives no token, never the project's own, for an account that is gone", () => {
		const lent = withJiraMcpAccount({ ...PROJECT, JIRA_ACCOUNT_ID: "gone", JIRA_API_TOKEN: "own-token" }, store());
		expect(lent.JIRA_API_TOKEN).toBe("");
	});
});
