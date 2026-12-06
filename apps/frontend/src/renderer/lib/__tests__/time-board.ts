/**
 * A board for the time-range tests of the sprint and the reports: cards with
 * points, a category, a sprint, and a status history in which the agents
 * worked a given number of minutes.
 */
import type { Task, TaskStatusTransition } from "../../../shared/types/task";

/** Minutes after 1 December 2026, 09:00 UTC, as an ISO date. */
export const at = (minutes: number) => new Date(Date.UTC(2026, 11, 1, 9, 0) + minutes * 60_000).toISOString();

/** A history where the agents worked `agentMinutes`, the card done an hour later. */
export function ran(agentMinutes: number, startedAt = 0): TaskStatusTransition[] {
	return [
		{ from: null, to: "backlog", at: at(startedAt), actor: "user" },
		{ from: "backlog", to: "in_progress", at: at(startedAt + 1), actor: "user" },
		{ from: "in_progress", to: "human_review", reason: "completed", at: at(startedAt + 1 + agentMinutes), actor: "agent" },
		{ from: "human_review", to: "done", at: at(startedAt + 60 + agentMinutes), actor: "user" },
	] as TaskStatusTransition[];
}

let counter = 0;

export function card(fields: {
	title?: string;
	points?: number;
	category?: string;
	status?: string;
	sprintId?: string;
	history?: TaskStatusTransition[];
}): Task {
	counter++;
	return {
		id: `card-${counter}`,
		specId: `spec-${counter}`,
		projectId: "p1",
		title: fields.title ?? `Card ${counter}`,
		description: "",
		status: fields.status ?? (fields.history ? "done" : "backlog"),
		subtasks: [],
		logs: [],
		statusHistory: fields.history,
		createdAt: new Date(at(0)),
		updatedAt: new Date(at(0)),
		metadata: {
			...(fields.points
				? { smartEstimate: { complexityScore: fields.points, confidenceLevel: 0.5, riskFactors: [], at: at(0) } }
				: {}),
			...(fields.category ? { category: fields.category } : {}),
			...(fields.sprintId ? { sprintId: fields.sprintId } : {}),
		},
	} as unknown as Task;
}
