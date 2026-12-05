/**
 * A card's links to tickets, as `shared_features/tracker_links.py` answers
 * them (the desktop's model, `shared/tracker-links.ts`): the tickets the card
 * names, by import or by hand, and the trackers the person can link it to.
 */

export type TrackerKind = "jira" | "azure-devops" | "github" | "gitlab" | "bitbucket";

/** A ticket the card is linked to. */
export interface CardTrackerLink {
	tracker: TrackerKind;
	key: string;
	/** The key as people read it: `WP-12`, `#42`. */
	label: string;
	/** The ticket's web page, when it is an http(s) address. */
	url: string | null;
	title: string | null;
	state: string | null;
	/** False for a ticket the card was imported from. */
	linkedByHand: boolean;
	linkedAt: string | null;
	/** A comment on the ticket names this card; unlinking removes it. */
	commented: boolean;
}

export interface CardTrackerLinks {
	links: CardTrackerLink[];
	/** The trackers this person can link the card to (configured, and allowed). */
	trackers: TrackerKind[];
}

/** A ticket read before it is linked. */
export interface TrackerTicket {
	tracker: TrackerKind;
	key: string;
	label: string;
	url: string;
	title: string;
	state: string | null;
	type: string | null;
}

export interface TrackerLookup {
	ticket: TrackerTicket;
	/** The card already linked to this ticket, if one is. */
	cardId: string | null;
}

/** The card's links after a change, and why its comment failed, if it did (a code). */
export interface TrackerLinkResult {
	links: CardTrackerLink[];
	commentError?: string;
}

/** The comment's language: the app's, French or English. */
export const commentLanguage = (language: string): "en" | "fr" => (language.startsWith("fr") ? "fr" : "en");
