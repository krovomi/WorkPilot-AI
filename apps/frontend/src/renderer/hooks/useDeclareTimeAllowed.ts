/**
 * Whether a person may declare, on a finished card, the time they spent on it
 * (the time ranges' human source, docs/architecture/task-time-ranges.md).
 *
 * Off by default everywhere. On a project of this computer, its settings say
 * (Settings › Temps estimés, `declareTime`). On a server project, only the
 * organization's administrators decide (`declared_time` of the usage
 * settings), once the members are told: the app reads it from the usage
 * notice, and the server refuses a declaration anyway when it is off.
 */
import { useEffect, useState } from "react";
import type { Project } from "../../shared/types";
import { resolveTimeSettings } from "../../shared/utils/time-ranges";
import { useProjectStore } from "../stores/project-store";

/** The organization's answer is asked again after this long. */
const NOTICE_TTL_MS = 5 * 60 * 1000;

let asked: { at: number; answer: Promise<boolean> } | null = null;

/** The organization's switch, asked once in a while (not on every card). */
export function organizationAllowsDeclaredTime(now: number = Date.now()): Promise<boolean> {
	if (asked && now - asked.at < NOTICE_TTL_MS) return asked.answer;
	const api = globalThis.electronAPI?.serverUsage;
	const answer = api
		? api.getUsageNotice().then(
				(result) => result.ok && result.data.declared_time === true,
				() => false,
			)
		: Promise.resolve(false);
	asked = { at: now, answer };
	return answer;
}

/** For tests: forget the organization's last answer. */
export function forgetDeclaredTimeAnswer(): void {
	asked = null;
}

export function useDeclareTimeAllowed(projectId: string | undefined): boolean {
	const project = useProjectStore((s) => s.projects.find((p: Project) => p.id === projectId));
	const remote = project?.remote !== undefined;
	const local = !remote && resolveTimeSettings(project?.settings?.timeEstimates).declareTime;
	const [server, setServer] = useState(false);

	useEffect(() => {
		if (!remote) return;
		let live = true;
		void organizationAllowsDeclaredTime().then((allowed) => {
			if (live) setServer(allowed);
		});
		return () => {
			live = false;
		};
	}, [remote]);

	return remote ? server : local;
}
