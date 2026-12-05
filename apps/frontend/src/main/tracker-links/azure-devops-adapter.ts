/**
 * Azure DevOps' side of a card linked to a work item: the work item read by
 * its number (`get_work_item`), the discussion comment that names the card
 * written and removed (`add_comment`, `delete_comment`), all by the Azure
 * DevOps runner with the project's settings or the account it names
 * (`azure-devops-handlers.ts`). The runner's connector escapes the comment:
 * Azure Boards renders it as HTML.
 */
import type { TrackerTicket } from "../../shared/tracker-links";
import type { AzureDevOpsWorkItem, Project } from "../../shared/types";
import type { AzureDevOpsOperation } from "../ipc-handlers/azure-devops-connector";
import { call, readConfig } from "../ipc-handlers/azure-devops-handlers";
import { readProjectEnv } from "../project-env-file";
import { type TrackerAdapter, TrackerLinkError } from "./adapter";

export interface AzureDevOpsAdapterDeps {
	/** One runner call with the project's Azure DevOps; rejects on a failure. */
	call: (project: Project, operation: AzureDevOpsOperation, params: Record<string, unknown>) => Promise<unknown>;
	/** Whether the project has Azure DevOps, switched on, with an organization and a token. */
	available: (project: Project) => boolean;
}

function azureDevOpsOn(project: Project): boolean {
	if (!project.autoBuildPath) return false;
	try {
		if (readProjectEnv(project).AZURE_DEVOPS_ENABLED?.trim().toLowerCase() !== "true") return false;
	} catch {
		return false;
	}
	const { pat, orgUrl } = readConfig(project);
	return Boolean(pat && orgUrl);
}

export const defaultAzureDevOpsAdapterDeps: AzureDevOpsAdapterDeps = {
	available: azureDevOpsOn,
	call: (project, operation, params) => {
		if (!azureDevOpsOn(project)) return Promise.reject(new TrackerLinkError("TRACKER_NOT_CONFIGURED"));
		return call(project, readConfig(project), operation, params);
	},
};

/** An https or http address, else nothing: the card only opens a web page. */
const webAddress = (value: unknown): string =>
	typeof value === "string" && /^https?:\/\/\S+$/i.test(value) ? value : "";

const text = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/** The connector's own words for a work item Azure DevOps does not have (`WorkItemNotFoundError`). */
const NOT_FOUND = /^Work item \d+ not found\b/;

export function azureDevOpsAdapter(deps: AzureDevOpsAdapterDeps = defaultAzureDevOpsAdapterDeps): TrackerAdapter {
	return {
		kind: "azure-devops",
		available: (project) => deps.available(project),
		async lookup(project, key) {
			let item: Partial<AzureDevOpsWorkItem> | null;
			try {
				item = (await deps.call(project, "get_work_item", { work_item_id: Number(key) })) as typeof item;
			} catch (error) {
				if (error instanceof Error && NOT_FOUND.test(error.message)) {
					throw new TrackerLinkError("TRACKER_TICKET_NOT_FOUND");
				}
				throw error;
			}
			const id = Number(item?.id);
			const ticket: TrackerTicket = {
				tracker: "azure-devops",
				key: Number.isSafeInteger(id) && id > 0 ? String(id) : key,
				// The page in Azure Boards, never the REST address (`url`).
				url: webAddress(item?.webUrl),
				title: text(item?.title) ?? "",
				state: text(item?.state),
				type: text(item?.workItemType),
			};
			return ticket;
		},
		async addComment(project, key, comment) {
			const answer = (await deps.call(project, "add_comment", {
				work_item_id: Number(key),
				text: comment,
			})) as { id?: unknown } | null;
			if (typeof answer?.id !== "string" || !/^\d+$/.test(answer.id)) {
				throw new TrackerLinkError("TRACKER_SAVE_FAILED");
			}
			return answer.id;
		},
		async deleteComment(project, key, commentId) {
			await deps.call(project, "delete_comment", { work_item_id: Number(key), comment_id: commentId });
		},
	};
}
