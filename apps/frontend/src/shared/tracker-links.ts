/**
 * A card linked to a ticket of an external tracker (docs/architecture/tracker-links.md).
 *
 * One model for every tracker. The ticket's identity stays in the fields each
 * import already writes (`jiraIdentifier`, `azureDevOpsIdentifier`,
 * `githubIssueNumber`, `gitlabIssueIid`, `bitbucketIssueId`, with their URL),
 * so what reads them (the write-back to Jira, the refresh, the import's
 * de-duplication) works for a linked card as for an imported one. What a link
 * adds lives in one neutral field, `trackerLinks[tracker]`: the ticket's title,
 * when it was linked, and the comment written on the ticket so that it names
 * the card.
 */
import type { TaskMetadata } from "./types/task";

export const TRACKER_KINDS = ["jira", "azure-devops", "github", "gitlab", "bitbucket"] as const;
export type TrackerKind = (typeof TRACKER_KINDS)[number];

export const isTrackerKind = (value: unknown): value is TrackerKind =>
	typeof value === "string" && (TRACKER_KINDS as readonly string[]).includes(value);

/** What a link refusal names, translated by the screen (`trackerLinks:errors.<code>`). */
export const TRACKER_LINK_ERROR_CODES = [
	"TRACKER_NOT_CONFIGURED",
	"TRACKER_NOT_SUPPORTED",
	"TRACKER_INVALID_KEY",
	"TRACKER_TICKET_NOT_FOUND",
	"TRACKER_TASK_NOT_FOUND",
	"TRACKER_NOT_LINKED",
	"TRACKER_SAVE_FAILED",
	"TRACKER_TOKEN_MISSING",
	"TRACKER_FORBIDDEN",
	"TRACKER_UNREACHABLE",
] as const;
export type TrackerLinkErrorCode = (typeof TRACKER_LINK_ERROR_CODES)[number];

export const isTrackerLinkErrorCode = (value: unknown): value is TrackerLinkErrorCode =>
	typeof value === "string" && (TRACKER_LINK_ERROR_CODES as readonly string[]).includes(value);

/** What a card keeps of a link it was given (absent on a card imported without one). */
export interface TrackerLinkRecord {
	/** The ticket's title when it was linked. */
	title?: string;
	/** When the card was linked (ISO date). */
	linkedAt?: string;
	/** The id of the comment written on the ticket, removed when the card is unlinked. */
	comment?: string;
}

/** A ticket as the tracker answers it, before or after the link. */
export interface TrackerTicket {
	tracker: TrackerKind;
	/** Its key as this model stores it: `WP-12` for Jira, the number for the others. */
	key: string;
	url: string;
	title: string;
	state?: string;
	type?: string;
}

/** A ticket a card is linked to, read from its metadata. */
export interface CardTrackerLink {
	tracker: TrackerKind;
	key: string;
	/** The key as people read it: `WP-12`, `#42`. */
	label: string;
	url?: string;
	title?: string;
	state?: string;
	/** Set when the link was made from the card (not by an import). */
	record?: TrackerLinkRecord;
}

/** A link made or removed: the card's metadata after it, and why its comment failed, if it did. */
export interface TrackerLinkResult {
	metadata: TaskMetadata;
	commentError?: string;
}

/** Longest title a card keeps of its ticket. */
export const MAX_TICKET_TITLE = 300;

const JIRA_KEY = /^[A-Za-z][A-Za-z0-9_]{0,254}-\d{1,18}$/;
const NUMBER = /^\d{1,12}$/;
/** The issue number at the end of a pasted ticket address. */
const NUMBER_IN_ADDRESS = /\/(?:issues|_workitems\/edit|workitems|edit)\/(\d{1,12})(?:[/?#].*)?$/i;
const JIRA_KEY_IN_ADDRESS = /\/browse\/([A-Za-z][A-Za-z0-9_]{0,254}-\d{1,18})(?:[/?#].*)?$/;

/**
 * The key a person typed or pasted, as the tracker names the ticket, or null.
 * Jira: `WP-12`, `wp-12` or an `/browse/WP-12` address. The others: `42`,
 * `#42`, or the ticket's address.
 */
export function normalizeTrackerKey(tracker: TrackerKind, input: unknown): string | null {
	if (typeof input !== "string") return null;
	const text = input.trim();
	if (!text || text.length > 2048) return null;
	if (tracker === "jira") {
		const key = JIRA_KEY_IN_ADDRESS.exec(text)?.[1] ?? text;
		return JIRA_KEY.test(key) ? key.toUpperCase() : null;
	}
	const bare = text.replace(/^#/, "").replace(/^ADO-/i, "");
	const number = NUMBER.test(bare) ? bare : NUMBER_IN_ADDRESS.exec(text)?.[1];
	if (!number) return null;
	const value = Number(number);
	return Number.isSafeInteger(value) && value > 0 ? String(value) : null;
}

/** The key as people read it. */
export const trackerKeyLabel = (tracker: TrackerKind, key: string): string =>
	tracker === "jira" ? key : `#${key}`;

const positive = (value: unknown): string | undefined => {
	const number = typeof value === "string" ? Number(value.replace(/^ADO-/i, "")) : value;
	return typeof number === "number" && Number.isSafeInteger(number) && number > 0 ? String(number) : undefined;
};

const text = (value: unknown): string | undefined =>
	typeof value === "string" && value.trim() ? value : undefined;

/** The metadata keys a tracker's link is stored in. */
const FIELDS: Record<TrackerKind, { id: keyof TaskMetadata; url: keyof TaskMetadata; state?: keyof TaskMetadata; type?: keyof TaskMetadata }> = {
	jira: { id: "jiraIdentifier", url: "jiraUrl", state: "jiraState", type: "jiraType" },
	"azure-devops": {
		id: "azureDevOpsIdentifier",
		url: "azureDevOpsUrl",
		state: "azureDevOpsState",
		type: "azureDevOpsType",
	},
	github: { id: "githubIssueNumber", url: "githubUrl" },
	gitlab: { id: "gitlabIssueIid", url: "gitlabUrl" },
	bitbucket: { id: "bitbucketIssueId", url: "bitbucketUrl" },
};

/**
 * What else a card knows of its ticket and must forget with it: the
 * write-back markers and what the Jira refresh read.
 */
const DERIVED: Partial<Record<TrackerKind, (keyof TaskMetadata)[]>> = {
	jira: [
		"jiraPrLinked",
		"jiraMovedOnPr",
		"jiraMovedOnMerge",
		"jiraStateCategory",
		"jiraStoryPoints",
		"jiraSprint",
		"jiraParent",
		"jiraEpic",
		"jiraComponents",
		"jiraTimeSpentSeconds",
		"jiraRefreshedAt",
	],
};

/** The ticket of this tracker a card names, if any. */
export function trackerKeyOf(metadata: TaskMetadata | undefined, tracker: TrackerKind): string | null {
	const raw = metadata?.[FIELDS[tracker].id];
	if (tracker === "jira") return typeof raw === "string" && JIRA_KEY.test(raw) ? raw.toUpperCase() : null;
	return positive(raw) ?? null;
}

/** Every ticket a card is linked to, by import or by hand, in the trackers' order. */
export function cardTrackerLinks(metadata: TaskMetadata | undefined): CardTrackerLink[] {
	if (!metadata) return [];
	const links: CardTrackerLink[] = [];
	for (const tracker of TRACKER_KINDS) {
		const key = trackerKeyOf(metadata, tracker);
		if (!key) continue;
		const fields = FIELDS[tracker];
		const record = metadata.trackerLinks?.[tracker];
		links.push({
			tracker,
			key,
			label: trackerKeyLabel(tracker, key),
			url: text(metadata[fields.url]),
			title: text(record?.title),
			state: fields.state ? text(metadata[fields.state]) : undefined,
			record: record && typeof record === "object" ? record : undefined,
		});
	}
	return links;
}

/** Whether a card is linked to a ticket by hand (rather than imported from it). */
export const isLinkedByHand = (metadata: TaskMetadata | undefined, tracker: TrackerKind): boolean =>
	Boolean(metadata?.trackerLinks?.[tracker]);

/** The metadata change that removes a tracker's ticket from a card; `null` removes a key. */
export function unlinkPatch(metadata: TaskMetadata | undefined, tracker: TrackerKind): Record<string, unknown> {
	const fields = FIELDS[tracker];
	const patch: Record<string, unknown> = { [fields.id]: null, [fields.url]: null };
	if (fields.state) patch[fields.state] = null;
	if (fields.type) patch[fields.type] = null;
	for (const key of DERIVED[tracker] ?? []) patch[key] = null;
	if (tracker === "github") patch.githubIssueNumbers = null;
	const rest = { ...(metadata?.trackerLinks ?? {}) };
	delete rest[tracker];
	patch.trackerLinks = Object.keys(rest).length > 0 ? rest : null;
	return patch;
}

/**
 * The metadata change that links a card to `ticket`. Linking the ticket it
 * already has keeps what was written back (markers, comment); another ticket
 * starts clean.
 */
export function linkPatch(
	metadata: TaskMetadata | undefined,
	ticket: TrackerTicket,
	record: TrackerLinkRecord,
): Record<string, unknown> {
	const { tracker } = ticket;
	const same = trackerKeyOf(metadata, tracker) === ticket.key;
	const patch = same ? {} : unlinkPatch(metadata, tracker);
	const fields = FIELDS[tracker];
	patch[fields.id] =
		tracker === "jira" ? ticket.key : tracker === "azure-devops" ? `ADO-${ticket.key}` : Number(ticket.key);
	patch[fields.url] = ticket.url;
	if (fields.state) patch[fields.state] = ticket.state ?? null;
	if (fields.type) patch[fields.type] = ticket.type ?? null;
	const previous = same ? metadata?.trackerLinks?.[tracker] : undefined;
	const others = { ...(metadata?.trackerLinks ?? {}) };
	delete others[tracker];
	patch.trackerLinks = {
		...others,
		[tracker]: {
			...previous,
			...record,
			title: (record.title ?? previous?.title ?? ticket.title).slice(0, MAX_TICKET_TITLE),
		},
	};
	return patch;
}
