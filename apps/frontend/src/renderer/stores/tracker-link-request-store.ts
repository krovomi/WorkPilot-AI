import { create } from "zustand";
import type { TrackerKind } from "../../shared/tracker-links";

/**
 * The card a person links to a ticket from its menu or its detail, waiting
 * for the link dialog (tracker-links/TrackerLinkDialog.tsx).
 */
interface TrackerLinkRequestState {
	/** Id of the card the open dialog links; null while it is closed. */
	taskId: string | null;
	/** The tracker to start on (changing a ticket), else the first the project has. */
	tracker: TrackerKind | null;
	request: (taskId: string, tracker?: TrackerKind) => void;
	close: () => void;
}

export const useTrackerLinkRequestStore = create<TrackerLinkRequestState>((set) => ({
	taskId: null,
	tracker: null,
	request: (taskId, tracker) => set({ taskId, tracker: tracker ?? null }),
	close: () => set({ taskId: null, tracker: null }),
}));
