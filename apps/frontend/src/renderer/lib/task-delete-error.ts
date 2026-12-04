import type { TFunction } from "i18next";
import { TASK_DELETE_ERRORS } from "../../shared/constants/task-delete";

/** A card the main process did not delete, and its reason as sent. */
export interface TaskDeleteFailure {
	id: string;
	/** The card's title, so the person knows which one stayed. */
	title: string;
	error?: string;
}

/**
 * Why a task was not deleted, in the app's language. A reason the main
 * process does not name (a team server's answer) is shown as it came.
 */
export function describeDeleteError(error: string | undefined, t: TFunction): string {
	if (!error) return t("tasks:kanban.deleteReasons.unknown");
	if (error === TASK_DELETE_ERRORS.notFound) return t("tasks:kanban.deleteReasons.notFound");
	if (error === TASK_DELETE_ERRORS.stillRunning) return t("tasks:kanban.deleteReasons.stillRunning");
	if (error.startsWith(TASK_DELETE_ERRORS.filesPrefix)) {
		return t("tasks:kanban.deleteReasons.files", {
			detail: error.slice(TASK_DELETE_ERRORS.filesPrefix.length),
		});
	}
	return error;
}

/** One line per card that stayed: « title » : reason. */
export function describeDeleteFailures(
	failures: readonly TaskDeleteFailure[],
	t: TFunction,
): string[] {
	return failures.map((failure) =>
		t("tasks:kanban.deleteFailedItem", {
			title: failure.title,
			reason: describeDeleteError(failure.error, t),
		}),
	);
}

/** The toast shown when some cards could not be deleted. */
export function deleteFailureToast(
	failures: readonly TaskDeleteFailure[] | undefined,
	t: TFunction,
) {
	const stayed = failures ?? [];
	return {
		title: t("tasks:kanban.deleteFailed", { count: Math.max(stayed.length, 1) }),
		description: describeDeleteFailures(stayed, t).join("\n"),
		variant: "destructive" as const,
		className: "whitespace-pre-line",
	};
}
