/**
 * Where the « Changements » tab opens when another part of the panel leads
 * there: a subtask (the tab filters on the files it wrote), a file (the tab
 * opens its diff), or both. The « En ce moment » card, the Subtasks tab and
 * the review card ask through `openChanges`; the tab applies each request
 * once, by its `seq`.
 */
import { useCallback, useState } from "react";

export interface ChangesFocus {
	/** Show only the files this subtask wrote. */
	subtaskId?: string;
	/** Open this file's diff (repository-relative, as git lists it). */
	path?: string;
}

export interface ChangesFocusRequest extends ChangesFocus {
	/** Grows with each request, so asking twice for the same focus applies twice. */
	seq: number;
}

export type OpenChanges = (focus?: ChangesFocus) => void;

/** The panel's request, and the callback that switches to the tab with one. */
export function useChangesFocus(setActiveTab: (tab: string) => void): {
	focus: ChangesFocusRequest | null;
	openChanges: OpenChanges;
} {
	const [focus, setFocus] = useState<ChangesFocusRequest | null>(null);
	const openChanges = useCallback<OpenChanges>(
		(next = {}) => {
			setFocus((previous) => ({
				subtaskId: next.subtaskId,
				path: next.path,
				seq: (previous?.seq ?? 0) + 1,
			}));
			setActiveTab("changes");
		},
		[setActiveTab],
	);
	return { focus, openChanges };
}
