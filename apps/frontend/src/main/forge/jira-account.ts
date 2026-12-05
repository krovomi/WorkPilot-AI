/**
 * A Jira account saved for the app (`forge-accounts.ts`, kind `jira`), lent
 * to a project's Jira calls only.
 *
 * A project names it in its `.workpilot/.env` (`JIRA_ACCOUNT_ID`); the token
 * stays in the account store. `withJiraAccount` puts the account's address,
 * instance type, e-mail and token in place of the project's own Jira
 * settings, for `jira-handlers.ts` alone: the forge readers
 * (`withForgeAccounts`) never see a Jira token, and the settings page, which
 * reads and writes the project file, never saves it there.
 *
 * A project that names an account which no longer exists, or one of another
 * kind, gets no Jira token rather than its own or another credential.
 */

import { isJiraErrorCode } from "../../shared/constants/jira";
import type { ForgeAccountTestResult, ForgeAccountView } from "../../shared/types/forge-accounts";
import { callJiraConnector, JiraCallError } from "../ipc-handlers/jira-connector";
import { type ForgeAccountStore, forgeAccountStore } from "./forge-accounts";
import { projectForgeAccountId } from "./forge-credentials";

type Vars = Record<string, string>;

/** The saved Jira account `id` names, or undefined (none, or not a Jira one). */
export function savedJiraAccount(id: string, store?: ForgeAccountStore): ForgeAccountView | undefined {
	const found = (store ?? forgeAccountStore()).get(id);
	return found?.forge === "jira" ? found : undefined;
}

/** The project's Jira variables an account sets, its token included ("" when none). */
export function jiraAccountVars(account: ForgeAccountView | undefined, token: string): Vars {
	const vars: Vars = { JIRA_API_TOKEN: token, JIRA_EMAIL: account?.username ?? "" };
	if (account) {
		vars.JIRA_INSTANCE_URL = account.host;
		vars.JIRA_DEPLOYMENT = account.deployment ?? "auto";
	}
	return vars;
}

/**
 * `vars` with the credentials of the Jira account they name (a copy; `vars`
 * itself is never changed). Unchanged when they name none, without reading
 * the account store.
 */
export function withJiraAccount(vars: Vars, store?: ForgeAccountStore): Vars {
	const id = projectForgeAccountId(vars, "jira");
	if (!id) return vars;
	const accounts = store ?? forgeAccountStore();
	const account = savedJiraAccount(id, accounts);
	return { ...vars, ...jiraAccountVars(account, (account && accounts.tokenOf(id)) || "") };
}

type JiraCall = typeof callJiraConnector;

/**
 * Tries a saved Jira account through the Jira runner, which also reaches a
 * Cloud token created with scopes through Atlassian's gateway. The error is
 * the code the screen translates, or Jira's words.
 */
export async function testJiraAccount(
	account: ForgeAccountView,
	token: string | undefined,
	call: JiraCall = callJiraConnector,
): Promise<ForgeAccountTestResult> {
	if (!token) return { ok: false, error: "No token saved" };
	const vars = jiraAccountVars(account, token);
	const env: Vars = {
		JIRA_URL: vars.JIRA_INSTANCE_URL,
		JIRA_API_TOKEN: token,
		JIRA_DEPLOYMENT: vars.JIRA_DEPLOYMENT,
	};
	if (vars.JIRA_EMAIL) env.JIRA_EMAIL = vars.JIRA_EMAIL;
	try {
		await call(process.cwd(), "test_connection", {}, env);
		return { ok: true, username: account.username ?? account.label };
	} catch (error) {
		return {
			ok: false,
			error:
				error instanceof JiraCallError && isJiraErrorCode(error.code)
					? error.code
					: error instanceof Error
						? error.message
						: String(error),
		};
	}
}
