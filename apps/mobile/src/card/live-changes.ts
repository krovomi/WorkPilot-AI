/**
 * A card's « Changements », live: the files of its future pull request as
 * the server reads them in the card's workspace while an agent works,
 * uncommitted ones included (`shared_board/live_changes.py`). The server
 * pushes each new list on the project's stream (`card_changes`); a list too
 * long for a stream message comes without its files, and the phone reads
 * the snapshot route instead. Everything is taken field by field.
 */

import type { StreamEvent } from "../board/stream";

export const CARD_CHANGES_EVENT = "card_changes";
const STATUSES = new Set(["added", "modified", "deleted", "renamed"]);
const MAX_FILES = 1000;
const MAX_PATH = 4096;

export interface LiveFile {
	path: string;
	status: "added" | "modified" | "deleted" | "renamed";
	additions: number;
	deletions: number;
	/** Not committed yet: the agent is writing it. */
	uncommitted: boolean;
	oldPath?: string;
	binary?: boolean;
}

export interface LiveChanges {
	/** False while the card has no workspace. */
	exists: boolean;
	files: LiveFile[];
	additions: number;
	deletions: number;
	/** The file the agent touched last, when known. */
	lastChangedPath: string | null;
	truncated: boolean;
	/** The server could not read the workspace. */
	failed: boolean;
}

/** What one stream event means for the card on screen. */
export type ChangesEventReading = { kind: "list"; changes: LiveChanges } | { kind: "read" } | null;

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0 ? Math.floor(value) : 0;
}

function pathOf(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 && value.length <= MAX_PATH ? value : null;
}

/** One entry of a list (or of the patch route), or null for anything else. */
export function readLiveFile(raw: unknown): LiveFile | null {
	if (!isRecord(raw)) return null;
	const path = pathOf(raw.path);
	if (!path || typeof raw.status !== "string" || !STATUSES.has(raw.status)) return null;
	const file: LiveFile = {
		path,
		status: raw.status as LiveFile["status"],
		additions: count(raw.additions),
		deletions: count(raw.deletions),
		uncommitted: raw.uncommitted === true,
	};
	const oldPath = pathOf(raw.oldPath);
	if (oldPath) file.oldPath = oldPath;
	if (raw.binary === true) file.binary = true;
	return file;
}

/** The server's snapshot, or null when it is not one. */
export function readLiveChanges(raw: unknown): LiveChanges | null {
	if (!isRecord(raw) || typeof raw.exists !== "boolean") return null;
	const list = Array.isArray(raw.files) ? raw.files : [];
	const files = list
		.slice(0, MAX_FILES)
		.map(readLiveFile)
		.filter((file): file is LiveFile => file !== null);
	const last = pathOf(raw.lastChangedPath);
	return {
		exists: raw.exists,
		files,
		additions: files.reduce((sum, f) => sum + f.additions, 0),
		deletions: files.reduce((sum, f) => sum + f.deletions, 0),
		lastChangedPath: last && files.some((f) => f.path === last) ? last : null,
		truncated: raw.truncated === true || list.length > MAX_FILES,
		failed: typeof raw.error === "string" && raw.error.length > 0,
	};
}

/** A stream event about this card: its new list, or "read the route". */
export function readChangesEvent(event: StreamEvent, cardId: string): ChangesEventReading {
	if (event.type !== CARD_CHANGES_EVENT || event.data.spec !== cardId) return null;
	if (event.data.complete !== true) return { kind: "read" };
	const changes = readLiveChanges(event.data.snapshot);
	return changes ? { kind: "list", changes } : { kind: "read" };
}

/** The patch the patch route answered, null when there is none to show. */
export function readPatch(raw: unknown): string | null {
	return isRecord(raw) && readLiveFile(raw) && typeof raw.patch === "string" ? raw.patch : null;
}
