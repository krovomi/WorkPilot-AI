/**
 * The saved Jira account of a project, lent to its agents' Jira MCP server
 * (`apps/backend/core/jira_mcp.py`, docs/architecture/jira-integration.md).
 *
 * The agents read their Jira settings from the project's `.workpilot/.env`.
 * A project that names a saved Jira account (`JIRA_ACCOUNT_ID`) keeps its
 * token in the account store, so its agents would get no Jira server. The
 * account's address and token are added to the agent's environment only when
 * that server can start: Jira not turned off, the server not `off`, an agent
 * of the project given `jira` (`AGENT_MCP_<agent>_ADD`), and no custom server
 * of the project named `jira` in its place. The backend reads them only to
 * build that server's own environment (`jira_mcp.sdk_server`).
 */

import type { ForgeAccountStore } from "./forge-accounts";
import { projectForgeAccountId } from "./forge-credentials";
import { withJiraAccount } from "./jira-account";

type Vars = Record<string, string>;

const AGENT_MCP_ADD = /^AGENT_MCP_.+_ADD$/i;

const listed = (value: string, id: string): boolean =>
	value.split(",").some((entry) => entry.trim().toLowerCase() === id);

/** A custom server named `jira` replaces the built-in one, which then needs no token. */
function customJira(value: string | undefined): boolean {
	if (!value) return false;
	try {
		const servers: unknown = JSON.parse(value);
		return (
			Array.isArray(servers) &&
			servers.some((server) => typeof server === "object" && server !== null && (server as { id?: unknown }).id === "jira")
		);
	} catch {
		return false;
	}
}

/** Whether an agent of the project will start the built-in Jira MCP server. */
export function agentsUseJiraMcp(vars: Vars): boolean {
	if ((vars.JIRA_ENABLED ?? "").trim().toLowerCase() === "false") return false;
	if ((vars.JIRA_MCP_SERVER ?? "").trim().toLowerCase() === "off") return false;
	if (customJira(vars.CUSTOM_MCP_SERVERS)) return false;
	return Object.entries(vars).some(([key, value]) => AGENT_MCP_ADD.test(key) && listed(value, "jira"));
}

/**
 * `vars` with the credentials of the Jira account they name when an agent's
 * Jira MCP server needs them (a copy; `vars` is never changed); unchanged
 * otherwise, without reading the account store.
 */
export function withJiraMcpAccount(vars: Vars, store?: ForgeAccountStore): Vars {
	if (!projectForgeAccountId(vars, "jira") || !agentsUseJiraMcp(vars)) return vars;
	return withJiraAccount(vars, store);
}
