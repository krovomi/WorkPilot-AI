/** @vitest-environment jsdom */
/**
 * The Jira panel's search run by Jira: quick filters, JQL, type and status
 * sent to Jira, pages with « Load more », what a row says of the issue
 * (points, sprint, epic, already imported) and the refresh of the cards
 * already imported.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { JiraWorkItem, Task } from "../../../../shared/types";
import { useTaskStore } from "../../../stores/task-store";
import { JiraSidePanel } from "../JiraSidePanel";
import { jiraQuery, NO_CHOICES, PAGE_SIZE } from "../use-jira-search";

const toastMock = vi.hoisted(() => vi.fn());
vi.mock("../../../hooks/use-toast", () => ({ toast: toastMock }));
const persistUpdateTask = vi.hoisted(() => vi.fn());
vi.mock("../../../stores/task-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../stores/task-store")>()),
	persistUpdateTask,
}));

const api = {
	checkJiraConnection: vi.fn(),
	searchJiraIssues: vi.fn(),
	getJiraProjectMeta: vi.fn(),
	getJiraIssue: vi.fn(),
	getJiraIssuesByKey: vi.fn(),
};

const issue = (id: string, over: Partial<JiraWorkItem> = {}): JiraWorkItem => ({
	id,
	title: `Issue ${id}`,
	state: "To Do",
	workItemType: "Story",
	tags: [],
	...over,
});

const card = (id: string, key: string): Task =>
	({ id, specId: id, projectId: "p1", title: id, description: "", status: "backlog", metadata: { jiraIdentifier: key } }) as unknown as Task;

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	toastMock.mockReset();
	persistUpdateTask.mockReset();
	localStorage.clear();
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = api;
	api.checkJiraConnection.mockResolvedValue({ success: true, data: { connected: true, projectKey: "PROJ" } });
	api.getJiraProjectMeta.mockResolvedValue({
		success: true,
		data: {
			issueTypes: [{ id: "1", name: "Epic" }, { id: "2", name: "Story" }],
			statuses: [{ id: "3", name: "Review", category: "indeterminate" }],
		},
	});
	api.searchJiraIssues.mockResolvedValue({
		success: true,
		data: {
			items: [
				issue("PROJ-1", {
					storyPoints: 5,
					sprints: [
						{ id: 1, name: "Sprint 1", state: "closed" },
						{ id: 2, name: "Sprint 2", state: "active" },
					],
					epic: { key: "PROJ-9", summary: "Billing" },
					parent: { key: "PROJ-9", summary: "Billing", type: "Epic" },
				}),
				issue("PROJ-2", {
					storyPoints: 0.5,
					parent: { key: "PROJ-1", summary: "", type: "Story" },
					sprints: [{ id: 1, name: "Sprint 1", state: "closed" }],
				}),
			],
			next: "page-2",
		},
	});
	useTaskStore.setState({ tasks: [] });
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

const open = async () => {
	render(<JiraSidePanel projectId="p1" open onOpenChange={() => undefined} />);
	await screen.findByText("Issue PROJ-1");
};
const row = (id: string) =>
	within(document.querySelector("section") as HTMLElement).getByRole("button", { name: new RegExp(`^${id}`) });

describe("jiraQuery", () => {
	it("sends only what is chosen, and never a key as words", () => {
		expect(jiraQuery({ text: "  ", type: null, state: null }, NO_CHOICES)).toEqual({ maxResults: PAGE_SIZE });
		expect(jiraQuery({ text: "PROJ-12", type: null, state: null }, NO_CHOICES)).toEqual({ maxResults: PAGE_SIZE });
		expect(jiraQuery({ text: "42", type: null, state: null }, NO_CHOICES)).toEqual({ maxResults: PAGE_SIZE });
		expect(
			jiraQuery(
				{ text: " login ", type: "Bug", state: "Review" },
				{ jql: " labels = a ", mine: true, currentSprint: true, openOnly: true },
			),
		).toEqual({
			maxResults: PAGE_SIZE,
			text: "login",
			jql: "labels = a",
			mine: true,
			currentSprint: true,
			openOnly: true,
			types: ["Bug"],
			statuses: ["Review"],
		});
	});
});

describe("JiraSidePanel: a search Jira runs", () => {
	it("offers the project's types and statuses, and sends the chosen ones to Jira", async () => {
		await open();
		const type = screen.getByLabelText("Type") as HTMLSelectElement;
		expect(Array.from(type.options).map((o) => o.text)).toEqual(["All Types", "Epic", "Story"]);
		const status = screen.getByLabelText("Status") as HTMLSelectElement;
		expect(Array.from(status.options).map((o) => o.text)).toEqual(["All Statuses", "Review", "To Do"]);
		fireEvent.change(type, { target: { value: "Epic" } });
		fireEvent.change(status, { target: { value: "Review" } });
		await waitFor(() =>
			expect(api.searchJiraIssues).toHaveBeenLastCalledWith("p1", {
				maxResults: PAGE_SIZE,
				types: ["Epic"],
				statuses: ["Review"],
			}),
		);
	});

	it("runs the quick filters and a JQL of one's own", async () => {
		await open();
		fireEvent.click(screen.getByRole("button", { name: "My tickets" }));
		expect(screen.getByRole("button", { name: "My tickets" })).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(screen.getByRole("button", { name: "Current sprint" }));
		fireEvent.click(screen.getByRole("button", { name: "Unfinished" }));
		fireEvent.click(screen.getByRole("button", { name: "JQL" }));
		const jql = screen.getByLabelText("Your own JQL");
		expect(screen.getByRole("button", { name: "Apply" })).toBeDisabled();
		fireEvent.change(jql, { target: { value: "labels = api" } });
		fireEvent.keyDown(jql, { key: "Enter", shiftKey: true });
		fireEvent.keyDown(jql, { key: "Enter" });
		await waitFor(() =>
			expect(api.searchJiraIssues).toHaveBeenLastCalledWith("p1", {
				maxResults: PAGE_SIZE,
				jql: "labels = api",
				mine: true,
				currentSprint: true,
				openOnly: true,
			}),
		);
		fireEvent.click(screen.getByRole("button", { name: "Clear" }));
		expect(jql).toHaveValue("");
		fireEvent.change(jql, { target: { value: "priority = High" } });
		fireEvent.click(screen.getByRole("button", { name: "Apply" }));
		await waitFor(() =>
			expect(api.searchJiraIssues).toHaveBeenLastCalledWith("p1", expect.objectContaining({ jql: "priority = High" })),
		);
		fireEvent.click(screen.getByRole("button", { name: "JQL" }));
		expect(screen.queryByLabelText("Your own JQL")).not.toBeInTheDocument();
	});

	it("reads the next page, and adds only what is new", async () => {
		await open();
		api.searchJiraIssues.mockResolvedValueOnce({
			success: true,
			data: { items: [issue("PROJ-2"), issue("PROJ-3")], next: null },
		});
		fireEvent.click(screen.getByRole("button", { name: "Load more" }));
		expect(await screen.findByText("Issue PROJ-3")).toBeInTheDocument();
		expect(api.searchJiraIssues).toHaveBeenLastCalledWith("p1", { maxResults: PAGE_SIZE, cursor: "page-2" });
		expect(screen.getAllByText("Issue PROJ-2")).toHaveLength(1);
		expect(screen.queryByRole("button", { name: "Load more" })).not.toBeInTheDocument();
	});

	it("says why a page could not be read", async () => {
		await open();
		api.searchJiraIssues.mockResolvedValueOnce({ success: false, error: "JIRA_INVALID_QUERY" });
		fireEvent.click(screen.getByRole("button", { name: "Load more" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("This search cannot be sent to Jira");
		api.searchJiraIssues.mockRejectedValueOnce(new Error("IPC gone"));
		fireEvent.click(screen.getByRole("button", { name: "Load more" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("IPC gone");
	});

	it("keeps the first page and where the next starts, and serves them on the next opening", async () => {
		await open();
		expect(localStorage.getItem("jira-workitems-cache-p1-next")).toBe("page-2");
		cleanup();
		api.searchJiraIssues.mockClear();
		await open();
		expect(api.searchJiraIssues).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Load more" })).toBeInTheDocument();
	});

	it("works without the project's types and statuses", async () => {
		api.getJiraProjectMeta.mockResolvedValue({ success: false, error: "JIRA_PROJECT_KEY_REQUIRED" });
		await open();
		const type = screen.getByLabelText("Type") as HTMLSelectElement;
		expect(Array.from(type.options).map((o) => o.text)).toEqual(["All Types", "Story"]);
	});

	it("searches again, after a pause in typing, when the words change", async () => {
		await open();
		fireEvent.change(screen.getByLabelText("Search issues..."), { target: { value: "invoice" } });
		expect(api.searchJiraIssues).toHaveBeenCalledTimes(1);
		await waitFor(() => expect(api.searchJiraIssues).toHaveBeenCalledTimes(2));
		expect(api.searchJiraIssues).toHaveBeenLastCalledWith("p1", { maxResults: PAGE_SIZE, text: "invoice" });
	});
});

describe("JiraSidePanel: what a row says", () => {
	it("shows the points, the planned sprint, the epic and the parent", async () => {
		await open();
		const first = row("PROJ-1");
		expect(within(first).getByText("5 pts")).toBeInTheDocument();
		expect(within(first).getByText("Sprint 2")).toBeInTheDocument();
		expect(within(first).getByText("Epic: PROJ-9 · Billing")).toBeInTheDocument();
		expect(within(first).queryByText(/Parent:/)).not.toBeInTheDocument();
		const second = row("PROJ-2");
		expect(within(second).getByText("0.5 pts")).toBeInTheDocument();
		expect(within(second).queryByText("Sprint 1")).not.toBeInTheDocument();
		expect(within(second).getByText("Parent: PROJ-1 · PROJ-1")).toBeInTheDocument();
	});

	it("marks the issues already on the board", async () => {
		useTaskStore.setState({ tasks: [card("t1", "proj-1")] });
		await open();
		expect(within(row("PROJ-1")).getByText("Imported")).toBeInTheDocument();
		expect(within(row("PROJ-2")).queryByText("Imported")).not.toBeInTheDocument();
	});
});

describe("JiraSidePanel: refreshing the imported cards", () => {
	it("reads their issues again and says what it did", async () => {
		useTaskStore.setState({ tasks: [card("t1", "PROJ-1"), card("t2", "PROJ-7"), card("t3", "")] });
		api.getJiraIssuesByKey.mockResolvedValue({
			success: true,
			data: { items: [issue("PROJ-1", { state: "Done", stateCategory: "done" })], missing: ["PROJ-7"] },
		});
		persistUpdateTask.mockResolvedValue(true);
		await open();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refresh 2 cards" })));
		expect(api.getJiraIssuesByKey).toHaveBeenCalledWith("p1", ["PROJ-1", "PROJ-7"]);
		expect(persistUpdateTask).toHaveBeenCalledWith(
			"t1",
			expect.objectContaining({
				metadata: expect.objectContaining({ jiraState: "Done", jiraStateCategory: "done" }),
			}),
		);
		expect(toastMock).toHaveBeenCalledWith({
			title: "1 card refreshed from Jira",
			description: "1 issue no longer exists or is out of reach.",
			variant: "default",
		});
	});

	it("says when Jira cannot be read", async () => {
		useTaskStore.setState({ tasks: [card("t1", "PROJ-1")] });
		api.getJiraIssuesByKey.mockResolvedValue({ success: false, error: "JIRA_AUTH_FAILED" });
		await open();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Refresh 1 card" })));
		expect(toastMock).toHaveBeenCalledWith(
			expect.objectContaining({ title: "Jira could not be read", variant: "destructive" }),
		);
		expect(persistUpdateTask).not.toHaveBeenCalled();
	});
});
