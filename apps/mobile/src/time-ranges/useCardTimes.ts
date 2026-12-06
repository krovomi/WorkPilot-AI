/**
 * A project's time ranges, read once and again when `version` changes (the
 * board passes a key of its cards' columns, so a card that finishes or is
 * estimated is read again); an empty `version` (no card yet) reads nothing.
 * A server without the route, or an error, shows no ruler: the board stays
 * as it was.
 */

import { useEffect, useState } from "react";
import { useApi } from "../auth/session";
import type { CardTimes } from "./types";

export function useCardTimes(projectId: string, version: string): CardTimes | null {
	const api = useApi();
	const [times, setTimes] = useState<CardTimes | null>(null);
	useEffect(() => {
		if (!version) return;
		let live = true;
		api
			.timeEstimates(projectId)
			.then((found) => {
				if (live) setTimes(found.enabled ? found : null);
			})
			.catch(() => {
				if (live) setTimes(null);
			});
		return () => {
			live = false;
		};
	}, [api, projectId, version]);
	return times;
}
