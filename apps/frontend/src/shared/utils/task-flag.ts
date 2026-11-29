/**
 * « Bloquée »: a task a person flagged as impeded (Jira's flag).
 *
 * The flag is metadata only, like an abandon: the task keeps its status and
 * its column. Design: docs/architecture/kanban-outcome-columns.md.
 */
import type { TaskMetadata } from "../types/task";

/** The longest reason kept; the server refuses more (`shared_board/settings.py`). */
export const MAX_FLAG_REASON = 500;

/** Metadata patch that flags a task; a blank reason is left out. */
export function buildFlagMetadata(reason = "", now: Date = new Date()): Partial<TaskMetadata> {
	const trimmed = reason.trim().slice(0, MAX_FLAG_REASON);
	return {
		flagged: true,
		flaggedAt: now.toISOString(),
		flaggedReason: trimmed || undefined,
	};
}

/** Metadata patch that lifts the flag. */
export function buildUnflagMetadata(): Partial<TaskMetadata> {
	return { flagged: false, flaggedReason: undefined, flaggedAt: undefined };
}

