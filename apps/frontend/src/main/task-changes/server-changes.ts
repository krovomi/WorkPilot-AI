/**
 * The live « Changements » of a server card (server mode). The card's
 * workspace is on the team server: the server reads it while a run works
 * and pushes each new list on the project's stream (`card_changes`, see
 * `apps/backend/shared_board/live_changes.py`). A session of
 * `TaskChangesService` follows that stream and only reads the server
 * (`GET …/changes/snapshot`) when it opens, when the stream comes back, when
 * an event was too big to carry the files, and on a slow safety timer.
 *
 * Everything the server sends is taken field by field; nothing else reaches
 * the window. A server older than this app has no snapshot route: the card
 * is then read from its review route, as before, and polled.
 */
import type {
	IPCResult,
	TaskChangeEntry,
	TaskChangeStatus,
	WorktreeDiffFile,
} from "../../shared/types";
import { MAX_TASK_CHANGE_FILES } from "../../shared/utils/task-changes";
import type { ServerCard } from "../server-board-actions";
import { serverFileDiff, serverWorktreeDiff } from "../server-board-review";
import { authedFetch } from "../server-connection";
import { holdProjectStream } from "../server-project-stream";
import type { ChangesFeed, ChangesRead } from "./task-changes-service";

/** The stream event a server pushes when a card's list moves. */
export const CARD_CHANGES_EVENT = "card_changes";
/** FastAPI's answer for a route it does not have: an older server. */
const NO_SUCH_ROUTE = "Not Found";
const STATUSES = new Set<TaskChangeStatus>(["added", "modified", "deleted", "renamed"]);
const MAX_PATH = 4096;

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === "object" && !Array.isArray(value);
}

function count(value: unknown): number {
	return typeof value === "number" && Number.isFinite(value) && value >= 0
		? Math.floor(value)
		: 0;
}

function cleanPath(value: unknown): string | null {
	return typeof value === "string" && value.length > 0 && value.length <= MAX_PATH
		? value.replaceAll("\\", "/")
		: null;
}

function toEntry(raw: unknown): TaskChangeEntry | null {
	if (!isRecord(raw)) return null;
	const filePath = cleanPath(raw.path);
	const status = raw.status as TaskChangeStatus;
	if (!filePath || !STATUSES.has(status)) return null;
	const entry: TaskChangeEntry = {
		path: filePath,
		status,
		additions: count(raw.additions),
		deletions: count(raw.deletions),
		uncommitted: raw.uncommitted === true,
	};
	const oldPath = cleanPath(raw.oldPath);
	if (oldPath) entry.oldPath = oldPath;
	if (raw.binary === true) entry.binary = true;
	return entry;
}

/**
 * The server's snapshot as a read of the service: null while the card has
 * no workspace; throws the server's reason when it could not read it.
 */
export function parseServerSnapshot(data: unknown): ChangesRead | null {
	if (!isRecord(data)) throw new Error("Unexpected answer from the server");
	if (data.exists !== true) return null;
	if (typeof data.error === "string" && data.error) throw new Error(data.error);
	const raw = Array.isArray(data.files) ? data.files : [];
	const files = raw
		.slice(0, MAX_TASK_CHANGE_FILES)
		.map(toEntry)
		.filter((entry): entry is TaskChangeEntry => entry !== null);
	const read: ChangesRead = {
		files,
		baseBranch: typeof data.baseBranch === "string" ? data.baseBranch : null,
	};
	if (data.truncated === true || raw.length > MAX_TASK_CHANGE_FILES) read.truncated = true;
	return read;
}

function cardUrl(card: ServerCard, action: string, query = ""): string {
	return `/api/board/cards/${encodeURIComponent(card.cardId)}/${action}?project_id=${encodeURIComponent(card.project.id)}${query}`;
}

/** The card's changes through the review route (a server without snapshots). */
async function readFromReview(card: ServerCard): Promise<ChangesRead | null> {
	const result = await serverWorktreeDiff(card);
	if (!result.success || !result.data) {
		if (result.error === "No worktree found for this task") return null;
		throw new Error(result.error || "Server changes unavailable");
	}
	return {
		files: result.data.files.map((file) => ({
			path: file.path,
			status: file.status,
			additions: file.additions,
			deletions: file.deletions,
			uncommitted: false,
		})),
		baseBranch: null,
	};
}

/** One read of the card's live list from the server. */
export async function readServerChanges(card: ServerCard): Promise<ChangesRead | null> {
	const result = await authedFetch<unknown>(cardUrl(card, "changes/snapshot"), "GET");
	if (result.ok) return parseServerSnapshot(result.data);
	if (result.error === NO_SUCH_ROUTE) return readFromReview(card);
	throw new Error(result.error || "Server changes unavailable");
}

/**
 * Follow the card's pushes on its project's stream. An event that carries
 * its files is handed over as a read; one without (too big for a stream
 * message), or the stream coming back, asks for a read.
 */
export function followServerChanges(card: ServerCard, feed: ChangesFeed): () => void {
	const release = holdProjectStream(card.project.id, {
		onLive: (live) => {
			feed.live(live);
			// Opened (again): what moved while it was down is read now.
			if (live) feed.push();
		},
		onEvent: (event) => {
			if (event.type !== CARD_CHANGES_EVENT || event.data.spec !== card.cardId) return;
			if (event.data.complete !== true) {
				feed.push();
				return;
			}
			try {
				feed.push(parseServerSnapshot(event.data.snapshot));
			} catch {
				// The server could not read the card: its route says why.
				feed.push();
			}
		},
	});
	return () => release?.();
}

/**
 * One file of a server card's list with its patch, uncommitted work
 * included; through the review route on a server without it.
 */
export async function serverChangeFile(
	card: ServerCard,
	filePath: unknown,
): Promise<IPCResult<WorktreeDiffFile>> {
	const wanted = cleanPath(filePath);
	if (!wanted) return { success: false, error: "Invalid file path" };
	const name = wanted.replace(/^\.\//, "");
	const result = await authedFetch<unknown>(
		cardUrl(card, "changes/patch", `&file=${encodeURIComponent(name)}`),
		"GET",
	);
	if (!result.ok) {
		return result.error === NO_SUCH_ROUTE
			? serverFileDiff(card, name)
			: { success: false, error: result.error };
	}
	const entry = toEntry(result.data);
	if (!entry) return { success: false, error: "Unexpected answer from the server" };
	const patch = (result.data as Record<string, unknown>).patch;
	return {
		success: true,
		data: {
			path: entry.path,
			status: entry.status,
			additions: entry.additions,
			deletions: entry.deletions,
			patch: typeof patch === "string" ? patch : undefined,
		},
	};
}
