/**
 * A server project's Jira, as `shared_features/jira.py` answers it: where it
 * is (never a credential), the issues the caller's own token reads, and what
 * an import did with each issue.
 */

export type JiraDeployment = "auto" | "cloud" | "datacenter";
export const JIRA_DEPLOYMENTS: readonly JiraDeployment[] = ["auto", "cloud", "datacenter"];

export interface JiraConfig {
	configured: boolean;
	siteUrl?: string;
	deployment?: JiraDeployment;
	projectKey?: string | null;
	prComment?: boolean;
	statusOnPr?: string | null;
	statusOnMerge?: string | null;
	/** False when the server's operator no longer allows the site's host. */
	siteAllowed?: boolean;
}

export interface JiraConfigInput {
	siteUrl: string;
	deployment: JiraDeployment;
	projectKey: string | null;
	prComment: boolean;
	statusOnPr: string | null;
	statusOnMerge: string | null;
}

export interface JiraIssue {
	id: string;
	title: string;
	state?: string | null;
	workItemType?: string | null;
	priority?: string | null;
	assignedTo?: string | null;
	url?: string | null;
	storyPoints?: number | null;
	sprints?: JiraSprint[] | null;
	epic?: { key: string; summary?: string | null } | null;
	/** The board's card for this issue, when it was imported already. */
	cardId: string | null;
}

export interface JiraSprint {
	id?: number;
	name: string;
	state?: string | null;
}

/** What the list asks Jira (the desktop's search): words, and three filters. */
export interface JiraSearch {
	text: string;
	mine: boolean;
	currentSprint: boolean;
	openOnly: boolean;
}

export const NO_SEARCH: JiraSearch = { text: "", mine: false, currentSprint: false, openOnly: false };

/** One page of the list, and the cursor of the next one (null: the last). */
export interface JiraIssuePage {
	items: JiraIssue[];
	next: string | null;
}

/** The sprint an issue is planned in: the open one, else the next one. */
export function plannedSprint(issue: Pick<JiraIssue, "sprints">): JiraSprint | undefined {
	const sprints = issue.sprints ?? [];
	return sprints.find((s) => s.state === "active") ?? sprints.find((s) => s.state === "future");
}

export interface JiraImportResult {
	issueKey: string;
	cardId?: string;
	created?: boolean;
	error?: string;
}

/** At most this many issues per import (the server's `MAX_IMPORT`). */
export const MAX_IMPORT = 20;

/** The issues whose key or title holds every word of `query`, case and accents aside. */
export function filterIssues(issues: readonly JiraIssue[], query: string): JiraIssue[] {
	const fold = (text: string) =>
		text
			.normalize("NFD")
			.replace(/[̀-ͯ]/g, "")
			.toLowerCase();
	const words = fold(query).split(/\s+/).filter(Boolean);
	if (!words.length) return [...issues];
	return issues.filter((issue) => {
		const text = fold(`${issue.id} ${issue.title}`);
		return words.every((word) => text.includes(word));
	});
}

/** How an import went: cards made, issues already on the board, issues that failed. */
export function importSummary(results: readonly JiraImportResult[]): { created: number; existing: number; failed: number } {
	return {
		created: results.filter((r) => r.created === true).length,
		existing: results.filter((r) => r.created === false).length,
		failed: results.filter((r) => r.error).length,
	};
}
