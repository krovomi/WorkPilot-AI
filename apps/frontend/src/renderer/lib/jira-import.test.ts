import { describe, expect, it } from "vitest";
import {
	importedJiraKeys,
	jiraBoardMetadata,
	jiraCategory,
	jiraImportMetadata,
	jiraPlannedSprint,
	jiraPriority,
	jiraTrackedMetadata,
} from "./jira-import";

describe("what a Jira issue becomes on a card", () => {
	it("reads priorities in English and French, medium when unknown", () => {
		expect(jiraPriority("Highest")).toBe("urgent");
		expect(jiraPriority("La plus haute")).toBe("urgent");
		expect(jiraPriority("Bloquant")).toBe("urgent");
		expect(jiraPriority("High")).toBe("high");
		expect(jiraPriority("Élevée")).toBe("high");
		expect(jiraPriority("Moyenne")).toBe("medium");
		expect(jiraPriority("Lowest")).toBe("low");
		expect(jiraPriority("Basse")).toBe("low");
		expect(jiraPriority("P2")).toBe("medium");
		expect(jiraPriority(undefined)).toBe("medium");
	});

	it("reads issue types in English and French, nothing when unknown", () => {
		expect(jiraCategory("Bug")).toBe("bug_fix");
		expect(jiraCategory("Bogue")).toBe("bug_fix");
		expect(jiraCategory("Story")).toBe("feature");
		expect(jiraCategory("Récit")).toBe("feature");
		expect(jiraCategory("Epic")).toBe("feature");
		expect(jiraCategory("Épopée")).toBe("feature");
		expect(jiraCategory("Sub-task")).toBe("feature");
		expect(jiraCategory("Sous-tâche")).toBe("feature");
		expect(jiraCategory("Amélioration")).toBe("feature");
		expect(jiraCategory("Sécurité")).toBe("security");
		expect(jiraCategory("Spike")).toBeUndefined();
		expect(jiraCategory(undefined)).toBeUndefined();
	});

	it("keeps the issue's key, link, state, type and criteria", () => {
		const metadata = jiraImportMetadata({
			id: "WP-3",
			title: "t",
			url: "https://x.atlassian.net/browse/WP-3",
			state: "À faire",
			workItemType: "Tâche",
			priority: "Haute",
			tags: [],
			acceptanceCriteria: "- Given A\n- Then B",
		});
		expect(metadata).toMatchObject({
			jiraIdentifier: "WP-3",
			jiraUrl: "https://x.atlassian.net/browse/WP-3",
			jiraState: "À faire",
			jiraType: "Tâche",
			importSource: "jira",
			priority: "high",
			category: "feature",
		});
		expect((metadata.acceptanceCriteria as unknown[]).length).toBe(2);
		expect(jiraImportMetadata({ id: "WP-4", title: "t", state: "s", workItemType: "x", tags: [] })).not.toHaveProperty(
			"acceptanceCriteria",
		);
	});
});

describe("the agile fields of a Jira issue", () => {
	const item = {
		id: "WP-5",
		title: "t",
		state: "In Review",
		stateCategory: "indeterminate" as const,
		workItemType: "Story",
		tags: ["api", "API", " front  end ", "x".repeat(31)],
		components: ["\u0007bad", "Billing", "Payments"],
		storyPoints: 8,
		sprints: [
			{ id: 1, name: "Sprint 1", state: "closed" as const },
			{ id: 3, name: "Sprint 3", state: "future" as const },
			{ id: 2, name: "Sprint 2", state: "active" as const },
		],
		parent: { key: "WP-1", summary: "Billing", type: "Epic" },
		epic: { key: "WP-1", summary: "Billing" },
		timeSpentSeconds: 5400.4,
	};

	it("keeps what Jira says of the issue's place in the work", () => {
		expect(jiraTrackedMetadata(item)).toEqual({
			jiraState: "In Review",
			jiraType: "Story",
			jiraStateCategory: "indeterminate",
			jiraStoryPoints: 8,
			jiraSprint: { id: 2, name: "Sprint 2", state: "active" },
			jiraParent: { key: "WP-1", summary: "Billing", type: "Epic" },
			jiraEpic: { key: "WP-1", summary: "Billing" },
			jiraComponents: ["\u0007bad", "Billing", "Payments"],
			jiraTimeSpentSeconds: 5400,
		});
	});

	it("keeps only a time that was really logged", () => {
		for (const timeSpentSeconds of [0, -60, Number.POSITIVE_INFINITY, null, undefined]) {
			expect(jiraTrackedMetadata({ ...item, timeSpentSeconds }).jiraTimeSpentSeconds).toBeUndefined();
		}
	});

	it("clears what the issue no longer has", () => {
		expect(
			jiraTrackedMetadata({
				id: "WP-6",
				title: "t",
				state: "Done",
				stateCategory: null,
				workItemType: "Bug",
				tags: [],
				storyPoints: Number.NaN,
				sprints: [{ id: 1, name: "Sprint 1", state: "closed" }],
				components: [],
			}),
		).toEqual({
			jiraState: "Done",
			jiraType: "Bug",
			jiraStateCategory: undefined,
			jiraStoryPoints: undefined,
			jiraSprint: { id: 1, name: "Sprint 1", state: "closed" },
			jiraParent: undefined,
			jiraEpic: undefined,
			jiraComponents: undefined,
			jiraTimeSpentSeconds: undefined,
		});
	});

	it("fills the board's labels and sub-project, the planned sprint apart", () => {
		expect(jiraBoardMetadata(item)).toEqual({ labels: ["api", "front end"], area: "Billing" });
		expect(jiraBoardMetadata({ ...item, tags: [], components: undefined })).toEqual({});
		expect(jiraPlannedSprint(item)).toEqual({ id: 2, name: "Sprint 2", state: "active" });
		expect(jiraPlannedSprint({ sprints: [item.sprints[0], item.sprints[1]] })?.id).toBe(3);
		expect(jiraPlannedSprint({ sprints: [item.sprints[0]] })).toBeUndefined();
		expect(jiraPlannedSprint({})).toBeUndefined();
	});

	it("puts it all on the card, without empty keys", () => {
		const metadata = jiraImportMetadata(item);
		expect(metadata).toMatchObject({ jiraStoryPoints: 8, labels: ["api", "front end"], area: "Billing" });
		expect(Object.values(metadata)).not.toContain(undefined);
	});

	it("names the issues already on the board, whatever their case", () => {
		const keys = importedJiraKeys([
			{ metadata: { jiraIdentifier: "wp-1" } },
			{ metadata: { jiraIdentifier: "" } },
			{ metadata: {} },
			{},
		]);
		expect([...keys]).toEqual(["WP-1"]);
	});
});
