import { describe, expect, it } from "vitest";
import { jiraCategory, jiraImportMetadata, jiraPriority } from "./jira-import";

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
