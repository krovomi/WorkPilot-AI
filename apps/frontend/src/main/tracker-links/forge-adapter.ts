/**
 * A forge's side of a card linked to one of its issues (GitHub, GitLab): the
 * issue read by its number, the comment that names the card written on it
 * and removed, all through the forge's REST API with the project's own
 * repository and credentials (its saved forge account included). What
 * differs between forges is the `ForgeIssueApi` each adapter gives.
 */
import type { TrackerTicket } from "../../shared/tracker-links";
import type { Project } from "../../shared/types";
import { type TrackerAdapter, TrackerLinkError } from "./adapter";
import { commentIdOf, inertMarkdown, isForgeNumber, isGone } from "./forge-comment";

export interface ForgeIssueApi {
	kind: "github" | "gitlab";
	/** Whether the project reaches this forge (switched on, with a repository). */
	available(project: Project): boolean;
	/**
	 * One call on the project's repository (`path` is relative to it); rejects
	 * with `TRACKER_NOT_CONFIGURED` when the project has none, else as the
	 * forge's fetch does (`<Forge> API error: <status> …`). Null for no content.
	 */
	call(project: Project, path: string, init?: { method: "POST" | "DELETE"; body?: unknown }): Promise<unknown>;
	issuePath(number: string): string;
	commentsPath(number: string): string;
	commentPath(number: string, commentId: string): string;
	/** The issue as the model's ticket; null when the number names no issue (a pull request). */
	ticketOf(answer: unknown, number: string): TrackerTicket | null;
}

function checkedNumber(key: string): string {
	if (!isForgeNumber(key)) throw new TrackerLinkError("TRACKER_INVALID_KEY");
	return key;
}

export function forgeIssueAdapter(api: ForgeIssueApi): TrackerAdapter {
	return {
		kind: api.kind,
		available: (project) => api.available(project),
		async lookup(project, key) {
			const number = checkedNumber(key);
			let answer: unknown;
			try {
				answer = await api.call(project, api.issuePath(number));
			} catch (error) {
				if (isGone(error)) throw new TrackerLinkError("TRACKER_TICKET_NOT_FOUND");
				throw error;
			}
			const ticket = api.ticketOf(answer, number);
			if (!ticket) throw new TrackerLinkError("TRACKER_TICKET_NOT_FOUND");
			return ticket;
		},
		async addComment(project, key, text) {
			const answer = await api.call(project, api.commentsPath(checkedNumber(key)), {
				method: "POST",
				body: { body: inertMarkdown(text) },
			});
			const id = commentIdOf(answer);
			if (!id) throw new TrackerLinkError("TRACKER_SAVE_FAILED");
			return id;
		},
		async deleteComment(project, key, commentId) {
			// Only an id this app could have written becomes part of a path.
			if (!isForgeNumber(commentId)) return;
			try {
				await api.call(project, api.commentPath(checkedNumber(key), commentId), { method: "DELETE" });
			} catch (error) {
				if (!isGone(error)) throw error;
			}
		},
	};
}
