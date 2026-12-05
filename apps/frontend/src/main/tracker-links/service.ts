/**
 * Linking a card to a ticket and unlinking it, whatever the tracker
 * (docs/architecture/tracker-links.md). The ticket is read before the link is
 * saved, so a card never names a ticket its tracker does not know. On request
 * one comment on the ticket names the card, in the app's language; its id is
 * kept on the card, so it is written once and removed with the link. Nothing
 * of the ticket is kept but its key, address, title, status and type.
 */
import en from "../../shared/i18n/locales/en/trackerLinks.json";
import fr from "../../shared/i18n/locales/fr/trackerLinks.json";
import {
	linkPatch,
	normalizeTrackerKey,
	type TrackerKind,
	type TrackerLinkResult,
	type TrackerTicket,
	trackerKeyLabel,
	trackerKeyOf,
	TRACKER_KINDS,
	unlinkPatch,
} from "../../shared/tracker-links";
import type { Project, Task, TaskMetadata } from "../../shared/types";
import { type TrackerAdapter, TrackerLinkError } from "./adapter";

export interface TrackerLinkDeps {
	adapters: Partial<Record<TrackerKind, TrackerAdapter>>;
	/** The project and the card, or null when either is gone. */
	find: (projectId: string, taskId: string) => { project: Project; task: Task } | null;
	project: (projectId: string) => Project | undefined;
	/** Merges the patch into every copy of the card's metadata; `null` removes a key. */
	writeMetadata: (task: Task, project: Project, patch: Record<string, unknown>) => boolean;
	language: () => string;
	now?: () => Date;
	/** What went wrong, as the screen shows it (a known code, else the tracker's words). */
	failure: (error: unknown) => string;
}

/** The card's metadata after the change, and why its comment could not be written or removed. */
export type TrackerLinkOutcome = TrackerLinkResult;

/** `{{name}}` replaced by its value, as i18next interpolates (the templates are ours). */
const interpolate = (template: string, values: Record<string, string>): string =>
	template.replace(/\{\{(\w+)\}\}/g, (_match, name: string) => values[name]);

/** The comment that names the card on its ticket, in the app's language. */
export function commentText(
	language: string,
	values: { title: string; taskId: string; project: string; key: string },
): string {
	const texts = language === "fr" ? fr : en;
	const oneLine = (value: string, max: number) => value.replace(/\s+/g, " ").trim().slice(0, max);
	return interpolate(texts.comment.body, {
		title: oneLine(values.title, 300),
		taskId: oneLine(values.taskId, 200),
		project: oneLine(values.project, 200),
		key: values.key,
	});
}

function adapterOf(deps: TrackerLinkDeps, tracker: TrackerKind): TrackerAdapter {
	const adapter = deps.adapters[tracker];
	if (!adapter) throw new TrackerLinkError("TRACKER_NOT_SUPPORTED");
	return adapter;
}

function keyOf(tracker: TrackerKind, raw: unknown): string {
	const key = normalizeTrackerKey(tracker, raw);
	if (!key) throw new TrackerLinkError("TRACKER_INVALID_KEY");
	return key;
}

/** The metadata once the patch is applied, as `writeMetadata` writes it. */
function applied(metadata: TaskMetadata | undefined, patch: Record<string, unknown>): TaskMetadata {
	const next: Record<string, unknown> = { ...metadata };
	for (const [key, value] of Object.entries(patch)) {
		if (value === null) delete next[key];
		else next[key] = value;
	}
	return next as TaskMetadata;
}

/** The trackers this project can link a card to, in the model's order. */
export function availableTrackers(projectId: string, deps: TrackerLinkDeps): TrackerKind[] {
	const project = deps.project(projectId);
	if (!project) return [];
	return TRACKER_KINDS.filter((tracker) => {
		try {
			return deps.adapters[tracker]?.available(project) === true;
		} catch {
			return false;
		}
	});
}

/** The ticket a key names, read from its tracker (the preview before linking). */
export async function lookupTicket(
	projectId: string,
	tracker: TrackerKind,
	rawKey: unknown,
	deps: TrackerLinkDeps,
): Promise<TrackerTicket> {
	const project = deps.project(projectId);
	if (!project) throw new TrackerLinkError("TRACKER_TASK_NOT_FOUND");
	const adapter = adapterOf(deps, tracker);
	const key = keyOf(tracker, rawKey);
	if (!adapter.available(project)) throw new TrackerLinkError("TRACKER_NOT_CONFIGURED");
	return adapter.lookup(project, key);
}

/**
 * Links the card to the ticket. Another ticket of the same tracker is
 * replaced, and the comment written on it removed. With `comment`, the
 * ticket gets its comment if it has none from this card yet.
 */
export async function linkTicket(
	projectId: string,
	taskId: string,
	tracker: TrackerKind,
	rawKey: unknown,
	options: { comment: boolean },
	deps: TrackerLinkDeps,
): Promise<TrackerLinkOutcome> {
	const found = deps.find(projectId, taskId);
	if (!found) throw new TrackerLinkError("TRACKER_TASK_NOT_FOUND");
	const { project, task } = found;
	const ticket = await lookupTicket(projectId, tracker, rawKey, deps);
	const adapter = adapterOf(deps, tracker);
	const metadata = task.metadata;
	const previousKey = trackerKeyOf(metadata, tracker);
	const previous = metadata?.trackerLinks?.[tracker];
	const same = previousKey === ticket.key;
	let commentError: string | undefined;

	// The comment on the ticket this one replaces goes with it.
	if (!same && previousKey && previous?.comment) {
		try {
			await adapter.deleteComment(project, previousKey, previous.comment);
		} catch (error) {
			commentError = deps.failure(error);
		}
	}

	let comment = same ? previous?.comment : undefined;
	if (options.comment && !comment) {
		try {
			comment = await adapter.addComment(
				project,
				ticket.key,
				commentText(deps.language(), {
					title: task.title,
					taskId: task.specId,
					project: project.name,
					key: trackerKeyLabel(tracker, ticket.key),
				}),
			);
		} catch (error) {
			commentError = deps.failure(error);
		}
	}

	const linkedAt = (same && previous?.linkedAt) || (deps.now ?? (() => new Date()))().toISOString();
	const patch = linkPatch(metadata, ticket, {
		title: ticket.title,
		linkedAt,
		...(comment ? { comment } : {}),
	});
	if (!deps.writeMetadata(task, project, patch)) throw new TrackerLinkError("TRACKER_SAVE_FAILED");
	return { metadata: applied(metadata, patch), ...(commentError ? { commentError } : {}) };
}

/** Unlinks the card from its ticket of this tracker, and removes the comment written there. */
export async function unlinkTicket(
	projectId: string,
	taskId: string,
	tracker: TrackerKind,
	deps: TrackerLinkDeps,
): Promise<TrackerLinkOutcome> {
	const found = deps.find(projectId, taskId);
	if (!found) throw new TrackerLinkError("TRACKER_TASK_NOT_FOUND");
	const { project, task } = found;
	const key = trackerKeyOf(task.metadata, tracker);
	if (!key) throw new TrackerLinkError("TRACKER_NOT_LINKED");
	let commentError: string | undefined;
	const comment = task.metadata?.trackerLinks?.[tracker]?.comment;
	const adapter = deps.adapters[tracker];
	if (comment && adapter) {
		try {
			await adapter.deleteComment(project, key, comment);
		} catch (error) {
			commentError = deps.failure(error);
		}
	}
	const patch = unlinkPatch(task.metadata, tracker);
	if (!deps.writeMetadata(task, project, patch)) throw new TrackerLinkError("TRACKER_SAVE_FAILED");
	return { metadata: applied(task.metadata, patch), ...(commentError ? { commentError } : {}) };
}
