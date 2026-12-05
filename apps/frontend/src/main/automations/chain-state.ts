/**
 * Where a card of a chain stands, read from the board: not started yet
 * (backlog, queue), running (any column in between), done, or gone (deleted,
 * archived or abandoned before it was done). A chain only moves on from a
 * done card, and a gone card stops it.
 */

import type { ChainStepState, Task } from "../../shared/types";

const WAITING = new Set(["backlog", "queue"]);

export function chainStepState(task: Task | undefined): ChainStepState {
	if (!task) return "missing";
	if (task.status === "done") return "done";
	if (task.metadata?.archivedAt || task.metadata?.abandoned) return "missing";
	return WAITING.has(task.status) ? "waiting" : "running";
}

/** The card of `specId` among the board's cards. */
export function findCard(tasks: readonly Task[], specId: string): Task | undefined {
	return tasks.find((task) => task.specId === specId || task.id === specId);
}
