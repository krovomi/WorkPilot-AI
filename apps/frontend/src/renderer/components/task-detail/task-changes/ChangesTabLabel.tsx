/**
 * The « Changements » tab's label: a green dot while the agent writes and
 * the number of files of the future PR. It holds the task's live watch for as
 * long as the panel is open, so the count is right before the tab is opened
 * and the activity rail misses nothing.
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Task } from "../../../../shared/types";
import { changesEntries, changesPhase } from "./changes-view-model";
import { useTaskChanges } from "./use-task-changes";

export function ChangesTabLabel({ task, isRunning }: { task: Task; isRunning: boolean }) {
	const { t } = useTranslation(["tasks"]);
	const subtasks = task.subtasks ?? [];
	const { snapshot } = useTaskChanges(task.id, subtasks);
	const { entries } = useMemo(
		() => changesEntries(snapshot, subtasks, task.status === "done"),
		[snapshot, subtasks, task.status],
	);
	const live =
		changesPhase({ status: task.status, isRunning, fileCount: entries.length }) === "live";
	return (
		<span className="inline-flex items-center gap-1.5">
			{live && (
				<span
					role="img"
					className="h-1.5 w-1.5 animate-pulse rounded-full bg-success"
					aria-label={t("tasks:changes.phase.live")}
				/>
			)}
			{t("tasks:changes.tab")}
			{entries.length > 0 && (
				<span className="rounded-full bg-muted px-1.5 text-3xs font-semibold tabular-nums text-foreground">
					{entries.length}
				</span>
			)}
		</span>
	);
}
