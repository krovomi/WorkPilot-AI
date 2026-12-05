import { IPC_CHANNELS } from "../../../shared/constants";
import type { TrackerKind, TrackerLinkResult, TrackerTicket } from "../../../shared/tracker-links";
import type { IPCResult } from "../../../shared/types";
import { invokeIpc } from "./ipc-utils";

/**
 * A card linked to a ticket of any tracker (docs/architecture/tracker-links.md).
 * The main process reads the ticket, writes the card and the ticket's comment.
 */
export interface TrackerLinksAPI {
	/** The trackers the project is set up for. */
	getAvailableTrackers: (projectId: string) => Promise<IPCResult<TrackerKind[]>>;
	/** The ticket a typed key names, as its tracker answers it. */
	lookupTrackerTicket: (projectId: string, tracker: TrackerKind, key: string) => Promise<IPCResult<TrackerTicket>>;
	/** Links the card to the ticket; with `comment`, the ticket gets a comment naming the card. */
	linkTrackerTicket: (
		projectId: string,
		taskId: string,
		tracker: TrackerKind,
		key: string,
		options: { comment: boolean },
	) => Promise<IPCResult<TrackerLinkResult>>;
	/** Unlinks the card from its ticket of this tracker and removes the comment written there. */
	unlinkTrackerTicket: (
		projectId: string,
		taskId: string,
		tracker: TrackerKind,
	) => Promise<IPCResult<TrackerLinkResult>>;
}

export const createTrackerLinksAPI = (): TrackerLinksAPI => ({
	getAvailableTrackers: (projectId) => invokeIpc(IPC_CHANNELS.TRACKER_LINKS_AVAILABLE, projectId),
	lookupTrackerTicket: (projectId, tracker, key) =>
		invokeIpc(IPC_CHANNELS.TRACKER_LINKS_LOOKUP, projectId, tracker, key),
	linkTrackerTicket: (projectId, taskId, tracker, key, options) =>
		invokeIpc(IPC_CHANNELS.TRACKER_LINKS_LINK, projectId, taskId, tracker, key, options),
	unlinkTrackerTicket: (projectId, taskId, tracker) =>
		invokeIpc(IPC_CHANNELS.TRACKER_LINKS_UNLINK, projectId, taskId, tracker),
});
