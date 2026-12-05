/**
 * A server project's card linked to a ticket (server mode,
 * docs/architecture/tracker-links.md « Mode serveur et téléphone »).
 *
 * A server card's files are the server's, and so is its tracker: the
 * project's Jira, called with the person's own token kept on the server. The
 * app sends each request to the server's routes (`shared_features/
 * tracker_links.py`), which check the person's rights, write the card and
 * the comment on the ticket, then reads the card again for its metadata.
 * Nothing is written on this computer, and no tracker is called from it.
 */
import type {
	TrackerKind,
	TrackerLinkErrorCode,
	TrackerLinkResult,
	TrackerTicket,
} from "../../shared/tracker-links";
import { isTrackerKind, isTrackerLinkErrorCode } from "../../shared/tracker-links";
import { isJiraErrorCode } from "../../shared/constants/jira";
import type { IPCResult, Project, Task } from "../../shared/types";
import { TrackerLinkError } from "./adapter";

type Fetched<T> = { ok: true; data: T } | { ok: false; error: unknown };

export interface ServerLinkDeps {
	/** A request to the server, signed in (`server-connection.ts`, `authedFetch`). */
	fetch: <T>(pathName: string, method: string, body?: unknown) => Promise<Fetched<T>>;
	/** The server project this id names, if the app listed it. */
	project: (projectId: string) => Project | undefined;
	/** The server card a task id names. */
	card: (taskId: string) => { project: Project; cardId: string } | null;
	/** The card as the board now has it, read again from the server. */
	reread: (project: Project, cardId: string) => Promise<IPCResult<Task>>;
	language: () => string;
}

/** What the server answers with that the screens name otherwise. */
const SERVER_CODES: Record<string, TrackerLinkErrorCode> = {
	JIRA_NOT_CONFIGURED: "TRACKER_NOT_CONFIGURED",
	JIRA_HOST_NOT_ALLOWED: "TRACKER_NOT_CONFIGURED",
	JIRA_TOKEN_MISSING: "TRACKER_TOKEN_MISSING",
	JIRA_ISSUE_NOT_FOUND: "TRACKER_TICKET_NOT_FOUND",
};

/**
 * The code a server failure names, as the screen translates it
 * (`trackerLinks:errors.*`, `settings:jiraErrors.*`), else its words.
 */
export function serverFailure(error: unknown): string {
	const code =
		typeof error === "object" && error !== null && typeof (error as { code?: unknown }).code === "string"
			? (error as { code: string }).code
			: typeof error === "string"
				? error
				: "";
	if (SERVER_CODES[code]) return SERVER_CODES[code];
	if (isTrackerLinkErrorCode(code) || isJiraErrorCode(code)) return code;
	if (code.startsWith("Missing permission") || code.startsWith("Requires project role")) return "TRACKER_FORBIDDEN";
	return code || "TRACKER_SAVE_FAILED";
}

function refused(error: unknown): Error {
	const code = serverFailure(error);
	return isTrackerLinkErrorCode(code) ? new TrackerLinkError(code) : new Error(code);
}

async function request<T>(deps: ServerLinkDeps, path: string, method: string, body?: unknown): Promise<T> {
	const answer = await deps.fetch<T>(path, method, body);
	if (!answer.ok) throw refused(answer.error);
	return answer.data;
}

const enc = encodeURIComponent;
const linksUrl = (projectId: string, cardId: string, tracker: TrackerKind) =>
	`/api/board/cards/${enc(cardId)}/tracker-links/${enc(tracker)}?project_id=${enc(projectId)}`;

/** Whether this project is a server's: its links go to the server. */
export const isServerProject = (projectId: string, deps: ServerLinkDeps): boolean =>
	deps.project(projectId) !== undefined;

/** The trackers the server lets this person link the project's cards to. */
export async function serverAvailableTrackers(projectId: string, deps: ServerLinkDeps): Promise<TrackerKind[]> {
	const answer = await request<{ trackers?: unknown }>(
		deps,
		`/api/board/tracker-links?project_id=${enc(projectId)}`,
		"GET",
	);
	return Array.isArray(answer?.trackers) ? answer.trackers.filter(isTrackerKind) : [];
}

const optional = (value: unknown): string | undefined => (typeof value === "string" && value ? value : undefined);

/** The ticket a key names, read by the server with the person's token. */
export async function serverLookupTicket(
	projectId: string,
	tracker: TrackerKind,
	key: string,
	deps: ServerLinkDeps,
): Promise<TrackerTicket> {
	const answer = await request<{ ticket?: Record<string, unknown> }>(
		deps,
		`/api/board/tracker-links/${enc(tracker)}/lookup?project_id=${enc(projectId)}`,
		"POST",
		{ key },
	);
	const ticket = answer?.ticket ?? {};
	return {
		tracker,
		key: optional(ticket.key) ?? key,
		url: optional(ticket.url) ?? "",
		title: optional(ticket.title) ?? "",
		state: optional(ticket.state),
		type: optional(ticket.type),
	};
}

function serverCard(projectId: string, taskId: string, deps: ServerLinkDeps) {
	const card = deps.card(taskId);
	if (!card || card.project.id !== projectId) throw new TrackerLinkError("TRACKER_TASK_NOT_FOUND");
	return card;
}

/** The card's metadata once the server changed it, and its comment's failure. */
async function outcome(
	card: { project: Project; cardId: string },
	answer: { commentError?: unknown },
	deps: ServerLinkDeps,
): Promise<TrackerLinkResult> {
	const task = await deps.reread(card.project, card.cardId);
	if (!task.success || !task.data) throw new TrackerLinkError("TRACKER_TASK_NOT_FOUND");
	const commentError = answer?.commentError ? serverFailure(answer.commentError) : undefined;
	return { metadata: task.data.metadata ?? {}, ...(commentError ? { commentError } : {}) };
}

/** Links the server card to the ticket, the comment in the app's language. */
export async function serverLinkTicket(
	projectId: string,
	taskId: string,
	tracker: TrackerKind,
	key: string,
	options: { comment: boolean },
	deps: ServerLinkDeps,
): Promise<TrackerLinkResult> {
	const card = serverCard(projectId, taskId, deps);
	const answer = await request<{ commentError?: unknown }>(deps, linksUrl(projectId, card.cardId, tracker), "PUT", {
		key,
		comment: options.comment,
		language: deps.language() === "fr" ? "fr" : "en",
	});
	return outcome(card, answer, deps);
}

/** Unlinks the server card from its ticket of this tracker. */
export async function serverUnlinkTicket(
	projectId: string,
	taskId: string,
	tracker: TrackerKind,
	deps: ServerLinkDeps,
): Promise<TrackerLinkResult> {
	const card = serverCard(projectId, taskId, deps);
	const answer = await request<{ commentError?: unknown }>(deps, linksUrl(projectId, card.cardId, tracker), "DELETE");
	return outcome(card, answer, deps);
}
