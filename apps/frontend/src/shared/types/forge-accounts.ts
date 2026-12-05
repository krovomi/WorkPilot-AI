/**
 * Saved accounts: several GitHub, GitLab, Azure DevOps, Bitbucket or Jira
 * accounts saved once for the app, each project picking the one it works with
 * (`main/forge/forge-accounts.ts`). The renderer only ever sees whether an
 * account has a token, never the token.
 */

export const FORGE_KINDS = ["github", "gitlab", "azure_devops", "bitbucket"] as const;

export type ForgeKind = (typeof FORGE_KINDS)[number];

/**
 * What an account can be for: a forge, or Jira. A Jira account is lent to
 * the Jira calls only (`main/forge/jira-account.ts`), never to the forge
 * readers (`withForgeAccounts`).
 */
export const ACCOUNT_KINDS = [...FORGE_KINDS, "jira"] as const;

export type AccountKind = (typeof ACCOUNT_KINDS)[number];

/** A Jira account's instance type: e-mail + API token, or a personal access token. */
export type JiraAccountDeployment = "cloud" | "datacenter";

/** An account as the renderer sees it. */
export interface ForgeAccountView {
	id: string;
	forge: AccountKind;
	/** The name the person gave it ("Work", "Client X"). */
	label: string;
	/**
	 * Where the token is valid: `https://github.com`, a GitLab instance
	 * origin, `https://dev.azure.com/<org>` (or `<org>.visualstudio.com`), or
	 * `https://bitbucket.org`, or a Jira site.
	 */
	host: string;
	/** The forge login, when known (filled by a connection test); a Jira Cloud account's e-mail. */
	username?: string;
	/** Jira only: Cloud or Data Center / Server, as detected or chosen when saved. */
	deployment?: JiraAccountDeployment;
	hasToken: boolean;
	createdAt: string;
}

/** What the renderer sends to create (no id) or update an account. */
export interface ForgeAccountInput {
	id?: string;
	forge: AccountKind;
	label: string;
	host?: string;
	username?: string;
	/** Jira only: `auto` (or nothing) detects it from the address. */
	deployment?: JiraAccountDeployment | "auto";
	/** A new token; the mask or nothing keeps the saved one. */
	token?: string;
}

export interface ForgeAccountTestResult {
	ok: boolean;
	/** The login the forge answered with. */
	username?: string;
	/** A short reason when `ok` is false (never the token, never the forge's raw body). */
	error?: string;
}
