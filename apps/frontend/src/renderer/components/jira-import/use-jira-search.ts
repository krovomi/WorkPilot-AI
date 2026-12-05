/**
 * The Jira issues the import panel shows, searched by Jira itself: the words
 * typed, a JQL of the person's own, « my tickets », « current sprint »,
 * « unfinished », a type and a status (`JiraSearchQuery`), one page of 50 at
 * a time with « Load more ».
 *
 * When the panel opens (or its project changes) the connection is checked
 * once, then the project's types and statuses are read for the filters and
 * the first page is searched. A change of the search waits for the typing
 * to pause, then reads the first page again. An answer to a search the
 * panel has since left is dropped. The first page of the plain search (no
 * choice made) is kept five minutes per project, as the other panels do.
 */
import type { TFunction } from "i18next";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { JiraSearchQuery, JiraSyncStatus, JiraWorkItem } from "../../../shared/types";
import { translatedJiraResult } from "../../lib/jira-errors";
import { readCachedItems, writeCachedItems } from "../work-item-import/panel-storage";
import type { WorkItemSource } from "../work-item-import/use-work-item-source";

export const PAGE_SIZE = 50;
/** How long typing must pause before Jira is asked. */
export const SEARCH_DELAY_MS = 400;

/** The choices of the panel's search, beyond the words typed. */
export interface JiraChoices {
	jql: string;
	mine: boolean;
	currentSprint: boolean;
	openOnly: boolean;
}

export const NO_CHOICES: JiraChoices = { jql: "", mine: false, currentSprint: false, openOnly: false };

/** What the search box and the type and status filters hold. */
export interface JiraPicked {
	text: string;
	type: string | null;
	state: string | null;
}

const NOTHING_PICKED: JiraPicked = { text: "", type: null, state: null };

/** A search box that names an issue (`PROJ-12`, `12`) is a lookup by key, not words for Jira. */
export const isKeyLike = (text: string) => /^[A-Za-z][A-Za-z0-9_]*-\d+$/.test(text) || /^\d+$/.test(text);

/** The query Jira gets for these choices (nothing for what is not chosen). */
export function jiraQuery(picked: JiraPicked, choices: JiraChoices): JiraSearchQuery {
	const query: JiraSearchQuery = { maxResults: PAGE_SIZE };
	const text = picked.text.trim();
	if (text && !isKeyLike(text)) query.text = text;
	const jql = choices.jql.trim();
	if (jql) query.jql = jql;
	if (choices.mine) query.mine = true;
	if (choices.currentSprint) query.currentSprint = true;
	if (choices.openOnly) query.openOnly = true;
	if (picked.type) query.types = [picked.type];
	if (picked.state) query.statuses = [picked.state];
	return query;
}

/** Where the kept plain list's next page starts (kept with it). */
function readCachedNext(cacheKey: string): string | null {
	try {
		return localStorage.getItem(`${cacheKey}-next`) || null;
	} catch {
		return null;
	}
}

function writeCachedNext(cacheKey: string, next: string | null): void {
	try {
		if (next) localStorage.setItem(`${cacheKey}-next`, next);
		else localStorage.removeItem(`${cacheKey}-next`);
	} catch {
		// Not kept: « Load more » waits for the next search.
	}
}

/** True when the query is the plain one (the project's newest issues). */
const isPlain = (query: JiraSearchQuery) => Object.keys(query).every((key) => key === "maxResults");

export interface JiraSearch extends WorkItemSource<JiraWorkItem, JiraSyncStatus> {
	readonly choices: JiraChoices;
	readonly setChoices: (choices: JiraChoices) => void;
	/** Told by the panel what its search box and filters hold. */
	readonly onPickedChange: (picked: JiraPicked) => void;
	readonly types: readonly string[];
	readonly states: readonly string[];
	readonly hasMore: boolean;
	readonly loadingMore: boolean;
	readonly loadMore: () => Promise<void>;
}

export function useJiraSearch(projectId: string, open: boolean, t: TFunction): JiraSearch {
	const cacheKey = `jira-workitems-cache-${projectId}`;
	// The connection answer, with the project it is for: a project change never reads the last one's.
	const [checked, setChecked] = useState<{ projectId: string; status: JiraSyncStatus | null } | null>(null);
	const status = checked?.projectId === projectId ? checked.status : null;
	const [items, setItems] = useState<JiraWorkItem[]>([]);
	const [error, setError] = useState<string | null>(null);
	const [loading, setLoading] = useState(false);
	const [refreshing, setRefreshing] = useState(false);
	const [loadingMore, setLoadingMore] = useState(false);
	const [next, setNext] = useState<string | null>(null);
	const [types, setTypes] = useState<readonly string[]>([]);
	const [states, setStates] = useState<readonly string[]>([]);
	const [choices, setChoices] = useState<JiraChoices>(NO_CHOICES);
	const [picked, setPicked] = useState<JiraPicked>(NOTHING_PICKED);
	const query = useMemo(() => jiraQuery(picked, choices), [picked, choices]);
	const queryKey = JSON.stringify(query);
	const latestQuery = useRef(query);
	latestQuery.current = query;
	// Each read takes a number; only the latest one may write its answer. The
	// connection check and the searches count apart: one never drops the other.
	const checking = useRef(0);
	const generation = useRef(0);
	const connected = status?.connected === true;

	const messages = useMemo(
		() => ({
			notConfigured: t("jiraImport.errorNotConfigured"),
			checkFailed: t("jiraImport.errorCheckConnectionFailed"),
			loadFailed: t("jiraImport.errorLoadIssuesFailed"),
			unknown: t("jiraImport.errorUnknown"),
		}),
		[t],
	);
	const latestMessages = useRef(messages);
	latestMessages.current = messages;
	const failure = useCallback(
		(err: unknown) => (err instanceof Error ? err.message : latestMessages.current.unknown),
		[],
	);

	/** Reads a page of the current search: the first replaces the list, a later one adds to it. */
	const search = useCallback(
		async (ticket: number, cursor?: string) => {
			const asked = latestQuery.current;
			const result = translatedJiraResult(
				await globalThis.electronAPI.searchJiraIssues(projectId, cursor ? { ...asked, cursor } : asked),
				t,
			);
			if (ticket !== generation.current) return;
			if (!result.success) {
				setError(result.error || latestMessages.current.loadFailed);
				return;
			}
			const page = result.data ?? { items: [], next: null };
			setError(null);
			setNext(page.next);
			if (cursor) {
				setItems((prev) => [...prev, ...page.items.filter((item) => !prev.some((known) => known.id === item.id))]);
			} else {
				setItems(page.items);
				if (isPlain(asked)) {
					writeCachedItems(cacheKey, page.items, Date.now());
					writeCachedNext(cacheKey, page.next);
				}
			}
		},
		[projectId, cacheKey, t],
	);

	// Opening the panel: the connection, the project's types and statuses, the first page.
	useEffect(() => {
		setNext(null);
		setTypes([]);
		setStates([]);
		setItems(readCachedItems<JiraWorkItem>(cacheKey)?.items ?? []);
	}, [cacheKey]);

	useEffect(() => {
		if (!open) return;
		const ticket = ++checking.current;
		void (async () => {
			try {
				const check = translatedJiraResult(await globalThis.electronAPI.checkJiraConnection(projectId), t);
				if (ticket !== checking.current) return;
				if (!check.success) {
					setError(check.error || latestMessages.current.checkFailed);
					return;
				}
				setChecked({ projectId, status: check.data ?? null });
				if (!check.data?.connected) {
					setError(check.data?.error || latestMessages.current.notConfigured);
					return;
				}
				setError(null);
				const meta = await globalThis.electronAPI.getJiraProjectMeta(projectId);
				if (ticket === checking.current && meta.success && meta.data) {
					setTypes(meta.data.issueTypes.map((type) => type.name));
					setStates(meta.data.statuses.map((state) => state.name));
				}
			} catch (err) {
				if (ticket === checking.current) setError(failure(err));
			}
		})();
		return () => {
			checking.current++;
			generation.current++;
			setLoading(false);
		};
	}, [open, projectId, t, failure]);

	// The first page, once connected and each time the search changes (after a pause in typing).
	// `queryKey` stands for the query, read through `latestQuery`.
	useEffect(() => {
		if (!open || !connected || queryKey === "") return;
		const plain = isPlain(latestQuery.current);
		const cached = plain ? readCachedItems<JiraWorkItem>(cacheKey) : null;
		if (cached) {
			setItems(cached.items);
			setNext(readCachedNext(cacheKey));
			return;
		}
		const ticket = ++generation.current;
		const timer = setTimeout(
			() => {
				setLoading(true);
				search(ticket)
					.catch((err) => {
						if (ticket === generation.current) setError(failure(err));
					})
					.finally(() => {
						if (ticket === generation.current) setLoading(false);
					});
			},
			plain ? 0 : SEARCH_DELAY_MS,
		);
		return () => clearTimeout(timer);
	}, [open, connected, queryKey, cacheKey, search, failure]);

	const refresh = useCallback(async () => {
		const ticket = ++generation.current;
		setRefreshing(true);
		setLoading(true);
		try {
			await search(ticket);
		} catch (err) {
			if (ticket === generation.current) setError(failure(err));
		} finally {
			setRefreshing(false);
			if (ticket === generation.current) setLoading(false);
		}
	}, [search, failure]);

	const loadMore = useCallback(async () => {
		if (!next) return;
		const ticket = generation.current;
		setLoadingMore(true);
		try {
			await search(ticket, next);
		} catch (err) {
			if (ticket === generation.current) setError(failure(err));
		} finally {
			setLoadingMore(false);
		}
	}, [next, search, failure]);

	const addItem = useCallback((item: JiraWorkItem, sameItem: (a: JiraWorkItem, b: JiraWorkItem) => boolean) => {
		setItems((prev) => (prev.some((known) => sameItem(known, item)) ? prev : [item, ...prev]));
	}, []);

	const onPickedChange = useCallback((value: JiraPicked) => {
		setPicked((prev) =>
			prev.text === value.text && prev.type === value.type && prev.state === value.state ? prev : value,
		);
	}, []);

	return {
		status,
		items,
		addItem,
		error,
		loading,
		refreshing,
		refresh,
		choices,
		setChoices,
		onPickedChange,
		types,
		states,
		hasMore: next !== null,
		loadingMore,
		loadMore,
	};
}
