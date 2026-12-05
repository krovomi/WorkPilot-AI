/**
 * What a card imported from Jira writes back to its issue
 * (docs/architecture/jira-integration.md):
 *
 * - its PR opens: the PR is linked from the issue (« Web links », the same
 *   link updated rather than a second one), the issue gets one comment with
 *   the link unless `JIRA_PR_COMMENT=false`, and moves to the status
 *   `JIRA_STATUS_ON_PR` names, if any;
 * - its PR is merged: the issue moves to `JIRA_STATUS_ON_MERGE`, if any.
 *
 * The statuses are ids the settings screen read from the project's workflows
 * (`jira:listStatuses`); the move takes the transition that leads there and
 * does nothing when the workflow has none from where the issue is.
 *
 * Each step is done once per card and PR: the card keeps what was done
 * (`jiraPrLinked`, `jiraMovedOnPr`, `jiraMovedOnMerge`). It runs right after
 * the app opens a PR, and again from the PR watch for a PR opened another way
 * (`worktree-purge/merged-watch.ts`). Jira that does not answer changes
 * nothing and is tried again on the next look, three times at most per run of
 * the app. Nothing is sent but the PR address, the card title and the issue
 * key, with the project's own credentials, never in a log.
 */
import { isJiraStatusId } from "../shared/constants/jira";
import type { Project, Task } from "../shared/types";
import { appLog } from "./app-logger";
import { getAppLanguage } from "./app-language";
import { callJiraConnector, type JiraOperation } from "./ipc-handlers/jira-connector";
import { configured, projectDir, readConfig, runnerEnv } from "./ipc-handlers/jira-handlers";
import { isIssueKey } from "./ipc-handlers/jira-ipc-guard";
import { readProjectEnv } from "./project-env-file";

export interface JiraWriteBackDeps {
	/** One runner call with the project's Jira settings; rejects on a failure. */
	call: (project: Project, operation: JiraOperation, params: Record<string, unknown>) => Promise<unknown>;
	/** The project's `.workpilot/.env` variables. */
	vars: (project: Project) => Record<string, string>;
	writeMetadata: (task: Task, project: Project, patch: Record<string, unknown>) => boolean;
	language?: () => string;
}

/** Failed attempts per card and step in this run of the app. */
const failures = new Map<string, number>();
const MAX_ATTEMPTS = 3;

/** The project's Jira, enabled and complete, or null. */
function jiraOf(project: Project) {
	if (!project.autoBuildPath) return null;
	const config = readConfig(project);
	return configured(config) ? config : null;
}

export const defaultWriteBackDeps = (
	writeMetadata: JiraWriteBackDeps["writeMetadata"],
): JiraWriteBackDeps => ({
	call: (project, operation, params) => {
		const config = jiraOf(project);
		if (!config) return Promise.reject(new Error("JIRA_NOT_CONFIGURED"));
		return callJiraConnector(projectDir(project), operation, params, runnerEnv(config));
	},
	vars: (project) => (project.autoBuildPath ? readProjectEnv(project) : {}),
	writeMetadata,
	language: getAppLanguage,
});

/** The issue key of a card imported from Jira, when its project writes back to Jira. */
function issueOf(task: Task, vars: Record<string, string>): string | null {
	const key = task.metadata?.jiraIdentifier;
	if (vars.JIRA_ENABLED?.toLowerCase() !== "true") return null;
	return isIssueKey(key) ? key.toUpperCase() : null;
}

async function attempt(
	key: string,
	step: () => Promise<void>,
): Promise<void> {
	if ((failures.get(key) ?? 0) >= MAX_ATTEMPTS) return;
	try {
		await step();
		failures.delete(key);
	} catch (error) {
		failures.set(key, (failures.get(key) ?? 0) + 1);
		const reason = error instanceof Error ? (error as { code?: string }).code || error.message : String(error);
		appLog.warn(`[JIRA] ${key}: not written back to Jira (${reason})`);
	}
}

async function move(
	task: Task,
	project: Project,
	issue: string,
	status: string | undefined,
	marker: "jiraMovedOnPr" | "jiraMovedOnMerge",
	deps: JiraWriteBackDeps,
): Promise<void> {
	if (!isJiraStatusId(status) || task.metadata?.[marker] === status) return;
	await attempt(`${task.id}:${marker}`, async () => {
		const answer = (await deps.call(project, "move_issue", { issue_key: issue, status_id: status })) as {
			moved?: boolean;
			reason?: string;
		};
		// Moved, already there, or no transition from where it is: the
		// choice was applied as far as the workflow lets it, once.
		deps.writeMetadata(task, project, { [marker]: status });
		appLog.info(
			`[JIRA] ${issue}: ${answer?.moved ? "moved" : `not moved (${answer?.reason ?? "unknown"})`} for ${task.specId}`,
		);
	});
}

/** The card's PR is open: link it from the issue, comment, move. Never throws. */
export async function jiraPrOpened(
	task: Task,
	project: Project,
	prUrl: string,
	deps: JiraWriteBackDeps,
): Promise<void> {
	const vars = deps.vars(project);
	const issue = issueOf(task, vars);
	if (!issue || !prUrl) return;
	if (task.metadata?.jiraPrLinked !== prUrl) {
		await attempt(`${task.id}:link`, async () => {
			await deps.call(project, "link_pull_request", {
				issue_key: issue,
				pr_url: prUrl,
				title: task.title,
				comment: vars.JIRA_PR_COMMENT?.toLowerCase() !== "false",
				language: deps.language?.() === "fr" ? "fr" : "en",
			});
			deps.writeMetadata(task, project, { jiraPrLinked: prUrl });
			appLog.info(`[JIRA] ${issue}: PR of ${task.specId} linked`);
		});
	}
	await move(task, project, issue, vars.JIRA_STATUS_ON_PR?.trim(), "jiraMovedOnPr", deps);
}

/** The card's PR was merged: move the issue. Never throws. */
export async function jiraPrMerged(task: Task, project: Project, deps: JiraWriteBackDeps): Promise<void> {
	const vars = deps.vars(project);
	const issue = issueOf(task, vars);
	if (!issue) return;
	await move(task, project, issue, vars.JIRA_STATUS_ON_MERGE?.trim(), "jiraMovedOnMerge", deps);
}

/** For tests: forget the failed attempts. */
export function resetJiraWriteBackAttempts(): void {
	failures.clear();
}
