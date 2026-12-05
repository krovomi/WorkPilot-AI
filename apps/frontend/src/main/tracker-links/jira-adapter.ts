/**
 * Jira's side of a card linked to an issue: the issue read by its key
 * (`get_issue`), the comment that names the card written and removed
 * (`add_comment`, `delete_comment`), all by the Jira runner with the project's
 * settings or the Jira account it names (`jira-handlers.ts`).
 */
import type { TrackerTicket } from "../../shared/tracker-links";
import type { JiraWorkItem, Project } from "../../shared/types";
import { callJiraConnector, type JiraOperation } from "../ipc-handlers/jira-connector";
import { configured, projectDir, readConfig, runnerEnv } from "../ipc-handlers/jira-handlers";
import { readProjectEnv } from "../project-env-file";
import { type TrackerAdapter, TrackerLinkError } from "./adapter";

export interface JiraAdapterDeps {
	/** One runner call with the project's Jira; rejects on a failure. */
	call: (project: Project, operation: JiraOperation, params: Record<string, unknown>) => Promise<unknown>;
	/** Whether the project has a Jira, switched on and complete. */
	available: (project: Project) => boolean;
}

function jiraOn(project: Project): boolean {
	if (!project.autoBuildPath) return false;
	try {
		if (readProjectEnv(project).JIRA_ENABLED?.trim().toLowerCase() !== "true") return false;
	} catch {
		return false;
	}
	return configured(readConfig(project));
}

export const defaultJiraAdapterDeps: JiraAdapterDeps = {
	available: jiraOn,
	call: (project, operation, params) => {
		const config = readConfig(project);
		if (!jiraOn(project) || !configured(config)) {
			return Promise.reject(new TrackerLinkError("TRACKER_NOT_CONFIGURED"));
		}
		return callJiraConnector(projectDir(project), operation, params, runnerEnv(config));
	},
};

/** An https or http address, else nothing: the card only opens a web page. */
const webAddress = (value: unknown): string =>
	typeof value === "string" && /^https?:\/\/\S+$/i.test(value) ? value : "";

export function jiraAdapter(deps: JiraAdapterDeps = defaultJiraAdapterDeps): TrackerAdapter {
	return {
		kind: "jira",
		available: (project) => deps.available(project),
		async lookup(project, key) {
			const item = (await deps.call(project, "get_issue", { issue_key: key })) as JiraWorkItem;
			const ticket: TrackerTicket = {
				tracker: "jira",
				key: String(item?.id ?? key).toUpperCase(),
				url: webAddress(item?.url),
				title: typeof item?.title === "string" ? item.title : "",
				state: typeof item?.state === "string" ? item.state : undefined,
				type: typeof item?.workItemType === "string" ? item.workItemType : undefined,
			};
			return ticket;
		},
		async addComment(project, key, text) {
			const answer = (await deps.call(project, "add_comment", { issue_key: key, text })) as { id?: unknown };
			if (typeof answer?.id !== "string" || !answer.id) throw new TrackerLinkError("TRACKER_SAVE_FAILED");
			return answer.id;
		},
		async deleteComment(project, key, commentId) {
			await deps.call(project, "delete_comment", { issue_key: key, comment_id: commentId });
		},
	};
}
