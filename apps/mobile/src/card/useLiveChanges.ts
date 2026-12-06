/**
 * The live list of a card's changes on its screen. Read once when the
 * screen opens; while an agent works, the project's stream brings each new
 * list the server reads (`card_changes`), and the snapshot route is read
 * when the stream opens again, when an event comes without its files, and
 * every few seconds while the stream is down. A server older than the phone
 * has no snapshot route: the list stays null and the screen shows the
 * card's changes as before.
 */

import { useCallback, useEffect, useState } from "react";
import { useApi } from "../auth/session";
import { useAppActive } from "../project/useAppActive";
import { useProjectSocket } from "../project/useProjectSocket";
import { type LiveChanges, readChangesEvent, readLiveChanges } from "./live-changes";

export const OFFLINE_POLL_MS = 5_000;

export interface LiveChangesState {
	changes: LiveChanges | null;
	/** The server's pushes reach the phone. */
	following: boolean;
}

export function useLiveChanges(projectId: string, cardId: string, working: boolean): LiveChangesState {
	const api = useApi();
	const active = useAppActive();
	const [changes, setChanges] = useState<LiveChanges | null>(null);

	const read = useCallback(async () => {
		try {
			const next = readLiveChanges(await api.changesSnapshot(projectId, cardId));
			if (next) setChanges(next);
		} catch {
			// No route (an older server) or no answer: keep what is shown.
		}
	}, [api, projectId, cardId]);

	// When the screen opens; the server pushes the list a run leaves before
	// the run ends.
	useEffect(() => {
		void read();
	}, [read]);

	const { live } = useProjectSocket(projectId, active && working, {
		onOpen: () => void read(),
		onEvent: (event) => {
			const reading = readChangesEvent(event, cardId);
			if (reading?.kind === "list") setChanges(reading.changes);
			else if (reading) void read();
		},
	});

	useEffect(() => {
		if (!working || live) return;
		const timer = setInterval(() => void read(), OFFLINE_POLL_MS);
		return () => clearInterval(timer);
	}, [working, live, read]);

	return { changes, following: working && live };
}
