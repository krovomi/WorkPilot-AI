/**
 * @vitest-environment jsdom
 *
 * Board filters and sorts: where a card came from (every tracker and page that
 * creates cards), the category, priority and text filters (the tracker id is
 * searchable), and each sort field with its tie-breaker and direction.
 */
import { describe, expect, it } from "vitest";
import type { Task } from "../../shared/types";
import { compareTasksBySort, EMPTY_FILTERS, getTaskSource, priorityLabelFallback, taskMatchesFilters } from "./kanban-filter";

const card = (metadata: Record<string, unknown> | undefined, extra: Partial<Task> = {}) =>
	({ id: "t", specId: "t", title: "Card", description: "", metadata, createdAt: "2026-11-01", updatedAt: "2026-11-02", ...extra }) as unknown as Task;

describe("where a card came from", () => {
	it.each([
		[undefined, "manual"],
		[{ azureDevOpsIdentifier: "123" }, "azure-devops"],
		[{ importSource: "azure-devops" }, "azure-devops"],
		[{ linearIdentifier: "ENG-1" }, "linear"],
		[{ sourceType: "linear" }, "linear"],
		[{ sourceType: "github" }, "github"],
		[{ sourceType: "gitlab" }, "gitlab"],
		[{ sourceType: "ideation" }, "ideation"],
		[{ sourceType: "roadmap" }, "roadmap"],
		[{ sourceType: "insights" }, "insights"],
	])("%j is %s", (metadata, source) => {
		expect(getTaskSource(card(metadata))).toBe(source);
	});
});

describe("filters", () => {
	it("keeps only the chosen categories and priorities", () => {
		const filters = { ...EMPTY_FILTERS, categories: ["feature"], priorities: ["high"] } as never;
		expect(taskMatchesFilters(card({ category: "feature", priority: "high" }), filters)).toBe(true);
		expect(taskMatchesFilters(card({ category: "bug_fix", priority: "high" }), filters)).toBe(false);
		expect(taskMatchesFilters(card({ priority: "high" }), filters)).toBe(false);
		expect(taskMatchesFilters(card({ category: "feature", priority: "low" }), filters)).toBe(false);
		expect(taskMatchesFilters(card({ category: "feature" }), filters)).toBe(false);
	});

	it("finds the text in the title, the description or the tracker id", () => {
		const search = (q: string) => ({ ...EMPTY_FILTERS, search: `  ${q} ` });
		expect(taskMatchesFilters(card({}, { title: "Add SSO" }), search("sso"))).toBe(true);
		expect(taskMatchesFilters(card({}, { description: "<p>Use <b>OAuth</b></p>" }), search("oauth"))).toBe(true);
		expect(taskMatchesFilters(card({ jiraIdentifier: "PROJ-12" }), search("proj-12"))).toBe(true);
		expect(taskMatchesFilters(card({ azureDevOpsIdentifier: "4567" }), search("4567"))).toBe(true);
		expect(taskMatchesFilters(card({ linearIdentifier: "ENG-9" }, { title: "" }), search("eng-9"))).toBe(true);
		expect(taskMatchesFilters(card({}, { title: undefined as never, description: undefined as never }), search("x"))).toBe(false);
	});
});

describe("sorting", () => {
	const older = card({ priority: "low" }, { title: "B", createdAt: "2026-11-01", updatedAt: "2026-11-05" } as never);
	const newer = card({ priority: "urgent" }, { title: "A", createdAt: "2026-11-03", updatedAt: "2026-11-04" } as never);
	const plain = card(undefined, { createdAt: "2026-11-02" } as never);

	it("orders by creation, update and priority, in either direction", () => {
		expect(compareTasksBySort(older, newer, { field: "created", direction: "asc" })).toBeLessThan(0);
		expect(compareTasksBySort(older, newer, { field: "created", direction: "desc" })).toBeGreaterThan(0);
		expect(compareTasksBySort(older, newer, { field: "updated", direction: "asc" })).toBeGreaterThan(0);
		expect(compareTasksBySort(older, newer, { field: "priority", direction: "desc" })).toBeGreaterThan(0);
		expect(compareTasksBySort(plain, older, { field: "priority", direction: "asc" })).toBeLessThan(0);
		expect(compareTasksBySort(older, newer, { field: "title", direction: "asc" })).toBeGreaterThan(0);
	});

	it("breaks ties, and an unknown field, by creation date", () => {
		const twin = { ...older, id: "t2", createdAt: "2026-11-09" } as Task;
		expect(compareTasksBySort(older, twin, { field: "priority", direction: "asc" })).toBeLessThan(0);
		expect(compareTasksBySort(older, newer, { field: "manual" as never, direction: "asc" })).toBeLessThan(0);
	});

	it("falls back on the English priority label", () => {
		expect(priorityLabelFallback("urgent")).toMatch(/urgent/i);
		expect(priorityLabelFallback("odd" as never)).toBe("odd");
	});
});
