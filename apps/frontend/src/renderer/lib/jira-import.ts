/**
 * What a Jira issue becomes on a card: its key, link, state and type, its
 * acceptance criteria, a priority and a category. Jira answers issue types
 * and priorities in the account's language (« Bogue », « Récit », « Haute »),
 * so both are read in English and French; an unknown type leaves the
 * category to the backend's classifier (`tasks/classify.py`), which reads
 * the type and the words of the card.
 */
import type { JiraWorkItem, TaskCategory, TaskPriority } from "../../shared/types";
import { parseAcceptanceCriteriaText } from "../../shared/utils/acceptance-criteria";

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

/** The metadata of the card an issue becomes (attachments are read apart). */
export function jiraImportMetadata(item: JiraWorkItem): Record<string, unknown> {
	const metadata: Record<string, unknown> = {
		jiraIdentifier: item.id,
		jiraUrl: item.url,
		jiraState: item.state,
		jiraType: item.workItemType,
		importSource: "jira",
		priority: jiraPriority(item.priority),
	};
	const category = jiraCategory(item.workItemType);
	if (category) metadata.category = category;
	const criteria = parseAcceptanceCriteriaText(item.acceptanceCriteria);
	if (criteria.length > 0) metadata.acceptanceCriteria = criteria;
	return metadata;
}
