/**
 * What a Jira issue becomes on a card: its key, link, state and type, its
 * acceptance criteria, a priority and a category, and its agile fields
 * (story points, sprint, parent and epic, labels, components: see
 * `jiraAgileMetadata`). Jira answers issue types
 * and priorities in the account's language (« Bogue », « Récit », « Haute »),
 * so both are read in English and French; an unknown type leaves the
 * category to the backend's classifier (`tasks/classify.py`), which reads
 * the type and the words of the card.
 */
import type { JiraSprintRef, JiraWorkItem, TaskCategory, TaskMetadata, TaskPriority } from "../../shared/types";
import { parseAcceptanceCriteriaText } from "../../shared/utils/acceptance-criteria";
import { cleanLabels } from "../../shared/utils/task-labels";
import { cleanArea } from "./kanban-lanes";

const normalise = (value: string | undefined) =>
	(value ?? "")
		.normalize("NFD")
		.replace(/[̀-ͯ]/g, "")
		.toLowerCase()
		.trim();

const PRIORITIES: ReadonlyArray<[TaskPriority, readonly string[]]> = [
	["urgent", ["highest", "critical", "blocker", "urgent", "la plus haute", "tres haute", "critique", "bloquant", "bloquante", "urgente"]],
	["high", ["high", "major", "haute", "elevee", "majeure", "majeur"]],
	["medium", ["medium", "normal", "moyenne", "normale"]],
	["low", ["low", "lowest", "minor", "trivial", "basse", "la plus basse", "mineure", "mineur", "triviale"]],
];

const CATEGORIES: ReadonlyArray<[TaskCategory, readonly string[]]> = [
	["bug_fix", ["bug", "defect", "incident", "problem", "bogue", "defaut", "anomalie", "probleme"]],
	[
		"feature",
		[
			"story",
			"user story",
			"feature",
			"new feature",
			"epic",
			"task",
			"sub-task",
			"subtask",
			"improvement",
			"enhancement",
			"recit",
			"histoire",
			"histoire utilisateur",
			"fonctionnalite",
			"nouvelle fonctionnalite",
			"epopee",
			"tache",
			"sous-tache",
			"amelioration",
		],
	],
	["documentation", ["documentation", "doc"]],
	["security", ["security", "vulnerability", "securite", "vulnerabilite"]],
	["testing", ["test", "test case", "cas de test"]],
];

/** Jira's priority as a card priority; one Jira does not name in a known way reads medium. */
export function jiraPriority(priority: string | undefined): TaskPriority {
	const name = normalise(priority);
	return PRIORITIES.find(([, names]) => names.includes(name))?.[0] ?? "medium";
}

/** The card category of a Jira issue type, or undefined when the type says nothing known. */
export function jiraCategory(issueType: string | undefined): TaskCategory | undefined {
	const name = normalise(issueType);
	return CATEGORIES.find(([, names]) => names.includes(name))?.[0];
}

/** The sprint an issue is planned in now: the active one, else the next future one. */
export function jiraPlannedSprint(item: Pick<JiraWorkItem, "sprints">): JiraSprintRef | undefined {
	const sprints = item.sprints ?? [];
	return sprints.find((sprint) => sprint.state === "active") ?? sprints.find((sprint) => sprint.state === "future");
}

/** The last sprint an issue was in, whatever its state. */
function lastSprint(item: Pick<JiraWorkItem, "sprints">): JiraSprintRef | undefined {
	return jiraPlannedSprint(item) ?? item.sprints?.at(-1);
}

const isCategory = (value: unknown): value is "new" | "indeterminate" | "done" =>
	value === "new" || value === "indeterminate" || value === "done";

/**
 * What Jira says of the issue's place in the work, kept on the card and read
 * again by « Actualiser depuis Jira »: status, story points, sprint, parent,
 * epic, components and the time logged on the issue (the time ranges' « sans
 * IA » source, `shared/utils/time-ranges.ts`). An absent value clears the
 * card's (the issue left its sprint, lost its epic).
 */
export function jiraTrackedMetadata(item: JiraWorkItem): Partial<TaskMetadata> {
	const sprint = lastSprint(item);
	const points = item.storyPoints;
	const spent = item.timeSpentSeconds;
	return {
		jiraState: item.state,
		jiraType: item.workItemType,
		jiraStateCategory: isCategory(item.stateCategory) ? item.stateCategory : undefined,
		jiraStoryPoints: typeof points === "number" && Number.isFinite(points) && points >= 0 ? points : undefined,
		jiraSprint: sprint ? { id: sprint.id, name: sprint.name, state: sprint.state } : undefined,
		jiraParent: item.parent ? { key: item.parent.key, summary: item.parent.summary, type: item.parent.type } : undefined,
		jiraEpic: item.epic ? { key: item.epic.key, summary: item.epic.summary } : undefined,
		jiraComponents: item.components?.length ? [...item.components] : undefined,
		jiraTimeSpentSeconds:
			typeof spent === "number" && Number.isFinite(spent) && spent > 0 ? Math.round(spent) : undefined,
	};
}

/**
 * The board's own fields an import fills from Jira: the labels (Jira's
 * labels, cleaned like any card label) and the sub-project (the first
 * component). The sprint is matched apart (`jira-sprint-import.ts`).
 */
export function jiraBoardMetadata(item: JiraWorkItem): Partial<TaskMetadata> {
	const metadata: Partial<TaskMetadata> = {};
	const labels = cleanLabels(item.tags);
	if (labels.length > 0) metadata.labels = labels;
	const area = item.components?.map(cleanArea).find((value): value is string => !!value);
	if (area) metadata.area = area;
	return metadata;
}

/** The metadata of the card an issue becomes (attachments and sprint are read apart). */
export function jiraImportMetadata(item: JiraWorkItem): Record<string, unknown> {
	const metadata: Record<string, unknown> = {
		jiraIdentifier: item.id,
		jiraUrl: item.url,
		...jiraTrackedMetadata(item),
		...jiraBoardMetadata(item),
		importSource: "jira",
		priority: jiraPriority(item.priority),
	};
	const category = jiraCategory(item.workItemType);
	if (category) metadata.category = category;
	const criteria = parseAcceptanceCriteriaText(item.acceptanceCriteria);
	if (criteria.length > 0) metadata.acceptanceCriteria = criteria;
	for (const key of Object.keys(metadata)) if (metadata[key] === undefined) delete metadata[key];
	return metadata;
}

/** The Jira keys already on the board (upper case), to say an issue is imported and not import it twice. */
export function importedJiraKeys(tasks: ReadonlyArray<{ metadata?: TaskMetadata }>): Set<string> {
	const keys = new Set<string>();
	for (const task of tasks) {
		const key = task.metadata?.jiraIdentifier;
		if (typeof key === "string" && key) keys.add(key.toUpperCase());
	}
	return keys;
}
