/**
 * Importing tracker items onto the board: Jira issues already there are
 * skipped, one planned in a Jira sprint lands in the board's sprint of that
 * name (created when missing), Azure DevOps items read as before; and the
 * refresh of imported cards from Jira.
 */
import type { TFunction } from "i18next";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AzureDevOpsWorkItem, JiraWorkItem, Sprint, Task } from "../../../shared/types";

const store = vi.hoisted(() => ({
	createTask: vi.fn(),
	persistTaskStatus: vi.fn(),
	persistUpdateTask: vi.fn(),
}));
vi.mock("../../stores/task-store", () => store);

const sprints = vi.hoisted(() => ({
	state: { projectId: "p1" as string | null, sprints: [] as Sprint[], save: vi.fn() },
}));
vi.mock("../../stores/sprint-store", () => ({ useSprintStore: { getState: () => sprints.state } }));

import { jiraCards, REFRESH_BATCH, refreshJiraCards, refreshOutcomeToast } from "../jira-card-refresh";
import { boardSprintsFor, matchingSprint, sprintDraftOf } from "../jira-sprint-import";
import { importOutcomeToast, importTrackerItems } from "../tracker-import";

const t = ((key: string, options?: Record<string, unknown>) =>
	options ? `${key} ${JSON.stringify(options)}` : key) as unknown as TFunction;

const api = { getJiraAttachments: vi.fn(), getJiraIssuesByKey: vi.fn() };

const sprint = (id: string, name: string, state: Sprint["state"] = "planned"): Sprint => ({
	id,
	name,
	state,
	createdAt: "2026-12-01T00:00:00Z",
});

const issue = (id: string, over: Partial<JiraWorkItem> = {}): JiraWorkItem => ({
	id,
	title: `Issue ${id}`,
	state: "To Do",
	workItemType: "Story",
	tags: [],
	...over,
});

const card = (id: string, key?: string): Task =>
	({ id, metadata: key === undefined ? {} : { jiraIdentifier: key } }) as unknown as Task;

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = api;
	sprints.state.projectId = "p1";
	sprints.state.sprints = [];
	sprints.state.save.mockImplementation(async (draft: { name: string }) => {
		sprints.state.sprints = [...sprints.state.sprints, sprint("sp-0000000f", draft.name)];
		return { ok: true };
	});
	store.createTask.mockImplementation(async (_p: string, title: string) => ({ id: `task-${title}` }));
	store.persistTaskStatus.mockResolvedValue({ success: true });
	api.getJiraAttachments.mockResolvedValue({ success: true, data: [] });
});

describe("the board's sprint of a Jira sprint", () => {
	it("matches by name, whatever the case and spaces", () => {
		const list = [sprint("sp-1", " Sprint 7 "), sprint("sp-2", "Other")];
		expect(matchingSprint(list, { name: "sprint 7" })?.id).toBe("sp-1");
		expect(matchingSprint(list, { name: "Sprint 8" })).toBeUndefined();
	});

	it("drafts a planned sprint with Jira's goal and days", () => {
		expect(
			sprintDraftOf({
				id: 7,
				name: ` ${"S".repeat(90)}`,
				state: "future",
				goal: " Ship ",
				startDate: "2026-12-01",
				endDate: "2026-12-14",
			}),
		).toEqual({ name: "S".repeat(80), goal: "Ship", startDate: "2026-12-01", endDate: "2026-12-14" });
		expect(
			sprintDraftOf({ id: 1, name: "A", state: "active", goal: "  ", startDate: "2026-12-10", endDate: "2026-12-01" }),
		).toEqual({ name: "A", startDate: "2026-12-10" });
		expect(sprintDraftOf({ id: 1, name: "A", state: "active", endDate: "bad" })).toEqual({ name: "A" });
		expect(sprintDraftOf({ id: 1, name: "A", state: "active", endDate: "2026-12-01" })).toEqual({
			name: "A",
			endDate: "2026-12-01",
		});
	});

	it("finds or creates one board sprint per planned Jira sprint, never a closed one", async () => {
		sprints.state.sprints = [sprint("sp-1", "Sprint 1"), sprint("sp-9", "Old", "closed")];
		const map = await boardSprintsFor("p1", [
			issue("A-1", { sprints: [{ id: 1, name: "Sprint 1", state: "active" }] }),
			issue("A-2", { sprints: [{ id: 1, name: "Sprint 1", state: "active" }] }),
			issue("A-3", { sprints: [{ id: 2, name: "Sprint 2", state: "future" }] }),
			issue("A-4", { sprints: [{ id: 9, name: "Old", state: "future" }] }),
			issue("A-5", { sprints: [{ id: 5, name: "Done", state: "closed" }] }),
			issue("A-6"),
		]);
		expect([...map.entries()]).toEqual([
			[1, "sp-1"],
			[2, "sp-0000000f"],
		]);
		expect(sprints.state.save).toHaveBeenCalledTimes(1);
		expect(sprints.state.save).toHaveBeenCalledWith({ name: "Sprint 2" });
	});

	it("leaves the cards in the backlog when a sprint cannot be created, or the sprints are another project's", async () => {
		sprints.state.save.mockResolvedValue({ ok: false, error: "no" });
		const planned = [issue("A-1", { sprints: [{ id: 2, name: "Sprint 2", state: "future" }] })];
		expect((await boardSprintsFor("p1", planned)).size).toBe(0);
		sprints.state.projectId = "p2";
		expect((await boardSprintsFor("p1", planned)).size).toBe(0);
	});
});

describe("importTrackerItems", () => {
	const request = {
		projectId: "p1",
		targetColumn: "backlog" as const,
		requireReviewBeforeCoding: true,
	};

	it("imports Jira issues once, in their sprint, with their images", async () => {
		sprints.state.sprints = [sprint("sp-1", "Sprint 1")];
		api.getJiraAttachments
			.mockResolvedValueOnce({ success: true, data: [{ id: "img" }] })
			.mockRejectedValueOnce(new Error("down"));
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const outcome = await importTrackerItems({
			...request,
			source: "jira",
			workItems: [
				issue("WP-1"),
				issue("WP-2", { sprints: [{ id: 1, name: "Sprint 1", state: "active" }] }),
				issue("WP-3"),
			],
			tasks: [card("t1", "wp-1"), card("t2")],
		});
		expect(outcome).toEqual({ imported: 2, failed: 0, skipped: 1, firstTitle: "Issue WP-2" });
		const [, , , metadata] = store.createTask.mock.calls[0];
		expect(metadata).toMatchObject({
			sourceType: "imported",
			jiraIdentifier: "WP-2",
			sprintId: "sp-1",
			attachedImages: [{ id: "img" }],
			requireReviewBeforeCoding: true,
		});
		expect(store.createTask.mock.calls[1][3]).not.toHaveProperty("attachedImages");
		expect(store.createTask.mock.calls[1][3]).not.toHaveProperty("sprintId");
		expect(warn).toHaveBeenCalledWith("[Import] Jira attachments skipped:", "WP-3", expect.any(Error));
		expect(store.persistTaskStatus).toHaveBeenCalledWith("task-Issue WP-2", "backlog");
	});

	it("reads Azure DevOps items as before", async () => {
		const ado = (id: number, over: Partial<AzureDevOpsWorkItem> = {}): AzureDevOpsWorkItem => ({
			id,
			title: `Item ${id}`,
			state: "New",
			workItemType: "Bug",
			tags: [],
			...over,
		});
		await importTrackerItems({
			...request,
			requireReviewBeforeCoding: false,
			source: "azure-devops",
			workItems: [
				ado(1, {
					priority: 1,
					acceptanceCriteria: "- A\n- B",
					url: "https://dev.azure.com/o/_apis/wit/workItems/1",
					webUrl: "https://dev.azure.com/o/P/_workitems/edit/1",
				}),
				ado(2, { priority: 2, workItemType: "User Story", url: "https://dev.azure.com/o/_apis/wit/workItems/2" }),
				ado(3, { priority: 3, workItemType: "Task" }),
				ado(4, { workItemType: "Epic" }),
			],
			tasks: [card("t1", "1")],
		});
		const metas = store.createTask.mock.calls.map((call) => call[3]);
		expect(metas.map((m) => [m.priority, m.category])).toEqual([
			["urgent", "bug_fix"],
			["high", "feature"],
			["medium", "feature"],
			["low", "documentation"],
		]);
		expect(metas[0]).toMatchObject({
			azureDevOpsIdentifier: "1",
			// The page people open, not the REST address.
			azureDevOpsUrl: "https://dev.azure.com/o/P/_workitems/edit/1",
			importSource: "azure-devops",
		});
		expect(metas[1].azureDevOpsUrl).toBe("https://dev.azure.com/o/_apis/wit/workItems/2");
		expect(metas[0].acceptanceCriteria).toHaveLength(2);
		expect(metas[1]).not.toHaveProperty("acceptanceCriteria");
		expect(metas[0]).not.toHaveProperty("requireReviewBeforeCoding");
	});

	it("counts the failures, and goes on", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		store.createTask.mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("disk"));
		store.persistTaskStatus.mockResolvedValueOnce({ success: false, error: "no" });
		const outcome = await importTrackerItems({
			...request,
			source: "jira",
			workItems: [issue("WP-1"), issue("WP-2"), issue("WP-3")],
			tasks: [],
		});
		expect(outcome).toEqual({ imported: 1, failed: 2, skipped: 0, firstTitle: "Issue WP-3" });
		expect(error).toHaveBeenCalledTimes(3);
	});

	it("tells what it did", () => {
		expect(importOutcomeToast({ imported: 1, failed: 0, skipped: 0, firstTitle: "A" }, t)).toEqual({
			title: 'settings:azureDevOpsImport.importSuccessSingle {"title":"A"}',
			description: undefined,
			variant: "default",
		});
		expect(importOutcomeToast({ imported: 2, failed: 0, skipped: 1, firstTitle: "A" }, t)).toEqual({
			title: 'settings:azureDevOpsImport.importSuccess {"count":2}',
			description: 'settings:jiraImport.skippedAlreadyImported {"count":1}',
			variant: "default",
		});
		expect(importOutcomeToast({ imported: 0, failed: 0, skipped: 2, firstTitle: "" }, t)).toEqual({
			title: 'settings:jiraImport.skippedAlreadyImported {"count":2}',
			variant: "default",
		});
		expect(importOutcomeToast({ imported: 0, failed: 1, skipped: 0, firstTitle: "" }, t)).toEqual({
			title: "settings:azureDevOpsImport.errorImportFailed",
			description: undefined,
			variant: "destructive",
		});
	});
});

describe("refreshJiraCards", () => {
	it("reads the issues in batches of 100, once per key, and saves each card", async () => {
		const tasks = Array.from({ length: REFRESH_BATCH + 1 }, (_, i) => card(`t${i}`, `WP-${i}`));
		tasks.push(card("dup", "wp-0"), card("plain"));
		expect(jiraCards(tasks)).toHaveLength(REFRESH_BATCH + 2);
		api.getJiraIssuesByKey.mockImplementation(async (_p: string, keys: string[]) => ({
			success: true,
			data: { items: keys.map((key) => issue(key, { state: "Done" })), missing: [] },
		}));
		store.persistUpdateTask.mockResolvedValueOnce(false).mockResolvedValue(true);
		const outcome = await refreshJiraCards("p1", tasks, t);
		expect(api.getJiraIssuesByKey).toHaveBeenCalledTimes(2);
		expect(api.getJiraIssuesByKey.mock.calls[1][1]).toEqual([`WP-${REFRESH_BATCH}`]);
		expect(outcome).toEqual({ updated: REFRESH_BATCH + 1, missing: 0, failed: 1 });
		expect(store.persistUpdateTask.mock.calls[0][1].metadata).toMatchObject({
			jiraState: "Done",
			jiraRefreshedAt: expect.any(String),
		});
	});

	it("stops at an answer it cannot read", async () => {
		api.getJiraIssuesByKey.mockResolvedValue({ success: false });
		expect(await refreshJiraCards("p1", [card("t1", "WP-1")], t)).toEqual({
			updated: 0,
			missing: 0,
			failed: 0,
			error: "settings:jiraImport.errorUnknown",
		});
	});

	it("tells what it did", () => {
		expect(refreshOutcomeToast({ updated: 2, missing: 1, failed: 1 }, t)).toEqual({
			title: 'settings:jiraImport.refreshDone {"count":2}',
			description:
				'settings:jiraImport.refreshMissing {"count":1} settings:jiraImport.refreshNotSaved {"count":1}',
			variant: "destructive",
		});
		expect(refreshOutcomeToast({ updated: 0, missing: 0, failed: 0 }, t)).toEqual({
			title: 'settings:jiraImport.refreshDone {"count":0}',
			description: undefined,
			variant: "default",
		});
	});
});
