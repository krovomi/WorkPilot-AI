/**
 * Work items dropped from a tracker panel (Azure DevOps, Jira) become cards
 * of the column they were dropped on. Each tracker says how an item reads
 * (`jira-import.ts`); a Jira issue already on the board is skipped, never
 * imported twice, and one planned in a Jira sprint lands in the board's
 * sprint of that name (`jira-sprint-import.ts`).
 */
import type { TFunction } from "i18next";
import type { AzureDevOpsWorkItem, JiraWorkItem, Task, TaskMetadata, TaskStatus } from "../../shared/types";
import { parseAcceptanceCriteriaText } from "../../shared/utils/acceptance-criteria";
import { createTask, persistTaskStatus } from "../stores/task-store";
import { importedJiraKeys, jiraImportMetadata } from "./jira-import";
import { boardSprintsFor } from "./jira-sprint-import";

export type TrackerSource = "azure-devops" | "jira";

export interface TrackerImport {
	readonly projectId: string;
	readonly source: TrackerSource;
	readonly workItems: ReadonlyArray<AzureDevOpsWorkItem | JiraWorkItem>;
	readonly targetColumn: TaskStatus;
	readonly requireReviewBeforeCoding: boolean;
	/** The board's cards, to skip what is already imported. */
	readonly tasks: readonly Task[];
}

export interface TrackerImportOutcome {
	imported: number;
	failed: number;
	/** Items already on the board, not imported again. */
	skipped: number;
	firstTitle: string;
}

const ADO_PRIORITIES: Record<number, TaskMetadata["priority"]> = { 1: "urgent", 2: "high", 3: "medium" };
const ADO_CATEGORIES: Record<string, TaskMetadata["category"]> = {
	Bug: "bug_fix",
	"User Story": "feature",
	Task: "feature",
};

function azureDevOpsMetadata(item: AzureDevOpsWorkItem): Record<string, unknown> {
	const metadata: Record<string, unknown> = {
		azureDevOpsIdentifier: item.id.toString(),
		azureDevOpsUrl: item.webUrl ?? item.url,
		azureDevOpsState: item.state,
		azureDevOpsType: item.workItemType,
		importSource: "azure-devops",
		priority: ADO_PRIORITIES[item.priority ?? 0] ?? "low",
		category: ADO_CATEGORIES[item.workItemType] ?? "documentation",
	};
	const criteria = parseAcceptanceCriteriaText(item.acceptanceCriteria);
	if (criteria.length > 0) metadata.acceptanceCriteria = criteria;
	return metadata;
}

/**
 * The issue's screenshots and diagram exports become task attachments, which
 * the build reads before planning. A failed download costs the images, not
 * the import.
 */
async function jiraImages(projectId: string, issueKey: string): Promise<unknown[] | undefined> {
	try {
		const attachments = await globalThis.electronAPI.getJiraAttachments?.(projectId, issueKey);
		return attachments?.success && attachments.data?.length ? attachments.data : undefined;
	} catch (error) {
		console.warn("[Import] Jira attachments skipped:", issueKey.replace(/[\r\n]/g, ""), error);
		return undefined;
	}
}

/** Creates the cards, one per item not yet on the board, in the target column. */
export async function importTrackerItems(request: TrackerImport): Promise<TrackerImportOutcome> {
	const { projectId, source, targetColumn } = request;
	const outcome: TrackerImportOutcome = { imported: 0, failed: 0, skipped: 0, firstTitle: "" };
	const known = source === "jira" ? importedJiraKeys(request.tasks) : new Set<string>();
	const items =
		source === "jira"
			? request.workItems.filter((item) => {
					const fresh = !known.has(String(item.id).toUpperCase());
					if (!fresh) outcome.skipped++;
					return fresh;
				})
			: request.workItems;
	const sprints =
		source === "jira" ? await boardSprintsFor(projectId, items as JiraWorkItem[]) : new Map<number, string>();

	for (const workItem of items) {
		try {
			const metadata: Record<string, unknown> = { sourceType: "imported" };
			if (source === "jira") {
				const issue = workItem as JiraWorkItem;
				Object.assign(metadata, jiraImportMetadata(issue));
				const sprintId = issue.sprints?.map((sprint) => sprints.get(sprint.id)).find(Boolean);
				if (sprintId) metadata.sprintId = sprintId;
				const images = await jiraImages(projectId, issue.id);
				if (images) metadata.attachedImages = images;
			} else {
				Object.assign(metadata, azureDevOpsMetadata(workItem as AzureDevOpsWorkItem));
			}
			if (request.requireReviewBeforeCoding) metadata.requireReviewBeforeCoding = true;

			// task.description = raw description from the tracker; the
			// AcceptanceCriteriaSection component renders metadata.acceptanceCriteria
			// in its own UI block. Concatenating them here would double the
			// criteria the user sees (once in description, once in the AC list).
			const task = await createTask(projectId, workItem.title, workItem.description || "", metadata as TaskMetadata);
			if (!task) {
				outcome.failed++;
				console.error("[Import] Failed to persist the task of imported item #", outcome.imported + outcome.failed);
				continue;
			}
			if (outcome.imported === 0) outcome.firstTitle = workItem.title;
			outcome.imported++;
			const status = await persistTaskStatus(task.id, targetColumn);
			if (!status.success) {
				console.error("[Import] Task created but status update failed:", task.id, status.error);
			}
		} catch (error) {
			outcome.failed++;
			console.error("[Import] Failed to create the task of imported item #", outcome.imported + outcome.failed, error);
		}
	}
	return outcome;
}

/** The toast that tells what an import did. */
export function importOutcomeToast(
	outcome: TrackerImportOutcome,
	t: TFunction,
): { title: string; description?: string; variant: "default" | "destructive" } {
	const skipped =
		outcome.skipped > 0 ? t("settings:jiraImport.skippedAlreadyImported", { count: outcome.skipped }) : undefined;
	if (outcome.imported > 0) {
		return {
			title:
				outcome.imported === 1
					? t("settings:azureDevOpsImport.importSuccessSingle", { title: outcome.firstTitle })
					: t("settings:azureDevOpsImport.importSuccess", { count: outcome.imported }),
			description: skipped,
			variant: "default",
		};
	}
	if (outcome.failed === 0 && skipped) return { title: skipped, variant: "default" };
	return { title: t("settings:azureDevOpsImport.errorImportFailed"), description: skipped, variant: "destructive" };
}
