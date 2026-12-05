/**
 * What linking a card to a ticket asks of a tracker
 * (docs/architecture/tracker-links.md). Each tracker has one adapter; the
 * handlers (`ipc-handlers/tracker-link-handlers.ts`) know none of them.
 */
import type { TrackerKind, TrackerLinkErrorCode, TrackerTicket } from "../../shared/tracker-links";
import type { Project } from "../../shared/types";

export interface TrackerAdapter {
	readonly kind: TrackerKind;
	/** Whether the project reaches this tracker (set up and switched on). */
	available(project: Project): boolean;
	/** The ticket with this key (already in the model's form); rejects when the tracker does not know it. */
	lookup(project: Project, key: string): Promise<TrackerTicket>;
	/**
	 * Writes `text` on the ticket as a comment, as it is written: the adapter
	 * makes it inert in its tracker's format (no link, mention or markup).
	 * Gives the comment's id.
	 */
	addComment(project: Project, key: string, text: string): Promise<string>;
	/** Removes that comment; one the tracker no longer has is removed already. */
	deleteComment(project: Project, key: string, commentId: string): Promise<void>;
}

/** A refusal the screen translates (`trackerLinks:errors.<code>`). */
export class TrackerLinkError extends Error {
	constructor(readonly code: TrackerLinkErrorCode) {
		super(code);
	}
}
