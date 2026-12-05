/**
 * « Actualiser depuis Jira »: imported cards read their issue again and keep
 * what Jira says now of its place in the work (status, type, story points,
 * sprint, parent, epic, components: `jiraTrackedMetadata`). The board's own
 * fields (column, sprint, labels, sub-project) stay the person's: a refresh
 * never moves a card. An issue Jira no longer knows (deleted, moved out of
 * reach) is counted, its card left as it is.
 */
import type { TFunction } from "i18next";
import type { Task } from "../../shared/types";
import { persistUpdateTask } from "../stores/task-store";
import { translatedJiraResult } from "./jira-errors";
import { jiraTrackedMetadata } from "./jira-import";

/** Keys one call reads again (the runner's bound). */
export const REFRESH_BATCH = 100;

export interface JiraRefreshOutcome {
	updated: number;
	/** Issues Jira no longer knows. */
	missing: number;
	/** Cards whose new values could not be saved. */
	failed: number;
	/** Why Jira could not be read, as the screen shows it; the counts stop there. */
	error?: string;
}

/** The cards of a project that come from Jira. */
export function jiraCards(tasks: readonly Task[]): Task[] {
	return tasks.filter((task) => typeof task.metadata?.jiraIdentifier === "string" && task.metadata.jiraIdentifier);
}

/** Reads these cards' issues again, in batches, and saves what changed. */
export async function refreshJiraCards(
	projectId: string,
	tasks: readonly Task[],
	t: TFunction,
): Promise<JiraRefreshOutcome> {
	const outcome: JiraRefreshOutcome = { updated: 0, missing: 0, failed: 0 };
	const byKey = new Map<string, Task[]>();
	for (const task of jiraCards(tasks)) {
		const key = String(task.metadata?.jiraIdentifier).toUpperCase();
		byKey.set(key, [...(byKey.get(key) ?? []), task]);
	}
	const keys = [...byKey.keys()];
	for (let start = 0; start < keys.length; start += REFRESH_BATCH) {
		const batch = keys.slice(start, start + REFRESH_BATCH);
		const result = translatedJiraResult(await globalThis.electronAPI.getJiraIssuesByKey(projectId, batch), t);
		if (!result.success || !result.data) {
			outcome.error = result.error || t("settings:jiraImport.errorUnknown");
			return outcome;
		}
		outcome.missing += result.data.missing.length;
		const refreshedAt = new Date().toISOString();
		for (const item of result.data.items) {
			for (const task of byKey.get(item.id.toUpperCase()) ?? []) {
				const saved = await persistUpdateTask(task.id, {
					metadata: { ...jiraTrackedMetadata(item), jiraRefreshedAt: refreshedAt },
				});
				if (saved) outcome.updated++;
				else outcome.failed++;
			}
		}
	}
	return outcome;
}

/** The toast that tells what a refresh did. */
export function refreshOutcomeToast(
	outcome: JiraRefreshOutcome,
	t: TFunction,
): { title: string; description?: string; variant: "default" | "destructive" } {
	if (outcome.error) {
		return { title: t("settings:jiraImport.refreshFailed"), description: outcome.error, variant: "destructive" };
	}
	const details = [
		outcome.missing > 0 ? t("settings:jiraImport.refreshMissing", { count: outcome.missing }) : null,
		outcome.failed > 0 ? t("settings:jiraImport.refreshNotSaved", { count: outcome.failed }) : null,
	].filter((line): line is string => !!line);
	return {
		title: t("settings:jiraImport.refreshDone", { count: outcome.updated }),
		description: details.length > 0 ? details.join(" ") : undefined,
		variant: outcome.failed > 0 ? "destructive" : "default",
	};
}
