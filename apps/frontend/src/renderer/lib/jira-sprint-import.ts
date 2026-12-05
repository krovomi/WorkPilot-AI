/**
 * The board's sprint of an imported Jira issue. An issue planned in a Jira
 * sprint (active or future) lands in the board's sprint of the same name,
 * which the import creates, planned, when the board has none: the dates and
 * the goal come from Jira, starting it stays a person's choice. A board
 * sprint of that name already closed takes nothing (the card stays in the
 * backlog rather than in a finished sprint). An issue whose sprints are all
 * closed lands in no sprint either.
 */
import type { JiraSprintRef, JiraWorkItem, Sprint, SprintDraft } from "../../shared/types";
import { cleanDay, MAX_SPRINT_GOAL, MAX_SPRINT_NAME } from "../../shared/utils/sprints";
import { useSprintStore } from "../stores/sprint-store";
import { jiraPlannedSprint } from "./jira-import";

const sameName = (a: string, b: string) => a.trim().toLocaleLowerCase() === b.trim().toLocaleLowerCase();

/** The board sprint a Jira sprint's cards go to, or undefined (none yet, or closed). */
export function matchingSprint(sprints: readonly Sprint[], jira: Pick<JiraSprintRef, "name">): Sprint | undefined {
	return sprints.find((sprint) => sameName(sprint.name, jira.name.slice(0, MAX_SPRINT_NAME)));
}

/** The planned board sprint an import creates for a Jira sprint. */
export function sprintDraftOf(jira: JiraSprintRef): SprintDraft {
	const draft: SprintDraft = { name: jira.name.trim().slice(0, MAX_SPRINT_NAME) };
	const goal = jira.goal?.trim().slice(0, MAX_SPRINT_GOAL);
	if (goal) draft.goal = goal;
	const start = cleanDay(jira.startDate);
	const end = cleanDay(jira.endDate);
	if (start) draft.startDate = start;
	if (end && (!start || end >= start)) draft.endDate = end;
	return draft;
}

/**
 * For the issues of one import, the board sprint of each Jira sprint they
 * are planned in (by Jira sprint id). The project's sprints must be the
 * store's; a sprint that cannot be created leaves its cards in the backlog.
 */
export async function boardSprintsFor(projectId: string, items: readonly JiraWorkItem[]): Promise<Map<number, string>> {
	const result = new Map<number, string>();
	const store = useSprintStore.getState();
	if (store.projectId !== projectId) return result;
	const wanted = new Map<number, JiraSprintRef>();
	for (const item of items) {
		const sprint = jiraPlannedSprint(item);
		if (sprint && !wanted.has(sprint.id)) wanted.set(sprint.id, sprint);
	}
	for (const jira of wanted.values()) {
		let board = matchingSprint(useSprintStore.getState().sprints, jira);
		if (!board) {
			const outcome = await useSprintStore.getState().save(sprintDraftOf(jira));
			if (!outcome.ok) continue;
			board = matchingSprint(useSprintStore.getState().sprints, jira);
		}
		if (board && board.state !== "closed") result.set(jira.id, board.id);
	}
	return result;
}
