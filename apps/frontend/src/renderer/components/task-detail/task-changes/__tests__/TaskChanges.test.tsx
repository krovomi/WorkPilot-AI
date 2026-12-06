/**
 * @vitest-environment jsdom
 */
/**
 * The « Changements » tab against the live store: before the first file,
 * while the agent writes (follow, activity), at review, PR open and merged,
 * and every way a diff read can end.
 */

import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import i18n from "../../../../../shared/i18n";
import type { Subtask, Task } from "../../../../../shared/types";
import type {
	TaskChangeEntry,
	TaskChangesSnapshot,
} from "../../../../../shared/types/task-changes";
import { useSettingsStore } from "../../../../stores/settings-store";
import { resetTaskChangesActivityForTests } from "../../../../stores/task-changes-activity-store";
import {
	resetTaskChangesForTests,
	setupTaskChangesListeners,
} from "../../../../stores/task-changes-store";
import { ChangesTabLabel } from "../ChangesTabLabel";
import { TaskChanges } from "../TaskChanges";

vi.mock("../../TaskChangeGraph", () => ({
	TaskChangeGraph: ({ refreshKey }: { refreshKey?: string }) => (
		<div data-testid="graph">{refreshKey}</div>
	),
}));
vi.mock("../../../ui/diff-viewer", () => ({
	DiffViewer: ({ patch, viewMode }: { patch: string; viewMode: string }) => (
		<pre data-testid="diff" data-mode={viewMode}>
			{patch}
		</pre>
	),
}));

const WT = "/repo/.workpilot/worktrees/tasks/001-csv";

let push: (snapshot: TaskChangesSnapshot) => void = () => undefined;
const api = {
	watchTaskChanges: vi.fn(),
	unwatchTaskChanges: vi.fn(),
	onTaskChangesUpdated: vi.fn((callback: (s: TaskChangesSnapshot) => void) => {
		push = callback;
		return () => undefined;
	}),
	getWorktreeStatus: vi.fn(),
	getFileDiff: vi.fn(),
	worktreeReadFile: vi.fn(),
	worktreeOpenInIDE: vi.fn(),
	openExternal: vi.fn(),
};
const savedApi = globalThis.electronAPI;
const initialSettings = useSettingsStore.getState();

function file(path: string, extra: Partial<TaskChangeEntry> = {}): TaskChangeEntry {
	return { path, status: "modified", additions: 2, deletions: 1, uncommitted: false, ...extra };
}

let clock = 0;
function snapshot(files: TaskChangeEntry[], extra: Partial<TaskChangesSnapshot> = {}): TaskChangesSnapshot {
	clock += 1;
	return {
		taskId: "001-csv",
		exists: true,
		files,
		additions: 0,
		deletions: 0,
		baseBranch: "develop",
		lastChangedPath: null,
		updatedAt: new Date(Date.UTC(2026, 11, 6, 10, 0, clock)).toISOString(),
		source: "worktree",
		...extra,
	};
}

function subtask(id: string, status: Subtask["status"], files: string[] = []): Subtask {
	return { id, title: `Step ${id}`, description: "", status, files };
}

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "001-csv",
		specId: "001-csv",
		projectId: "p",
		title: "Export CSV",
		description: "",
		status: "in_progress",
		subtasks: [],
		logs: [],
		createdAt: new Date(),
		updatedAt: new Date(),
		...overrides,
	} as Task;
}

function first(snap: TaskChangesSnapshot | null, error?: string) {
	api.watchTaskChanges.mockResolvedValue(
		snap ? { success: true, data: snap } : { success: false, error },
	);
}

const onOpenTab = vi.fn();

function renderTab(task: Task, props: Partial<Parameters<typeof TaskChanges>[0]> = {}) {
	return render(
		<TaskChanges task={task} isRunning={task.status === "in_progress"} onOpenTab={onOpenTab} {...props} />,
	);
}

beforeEach(async () => {
	vi.clearAllMocks();
	await i18n.changeLanguage("en");
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = api;
	setupTaskChangesListeners();
	api.unwatchTaskChanges.mockResolvedValue({ success: true });
	api.getWorktreeStatus.mockResolvedValue({ success: true, data: { exists: true, worktreePath: WT } });
	api.getFileDiff.mockImplementation(async (_: string, path: string) => ({
		success: true,
		data: { path, status: "modified", additions: 1, deletions: 0, patch: `@@ diff of ${path}` },
	}));
	api.worktreeReadFile.mockResolvedValue({ success: true, data: "file today" });
	api.worktreeOpenInIDE.mockResolvedValue({ success: true });
});
afterEach(() => {
	cleanup();
	resetTaskChangesForTests();
	resetTaskChangesActivityForTests();
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = savedApi;
	useSettingsStore.setState(initialSettings, true);
});

describe("before the first file", () => {
	it("waits while the watch answers", () => {
		api.watchTaskChanges.mockReturnValue(new Promise(() => undefined));
		renderTab(makeTask());
		expect(screen.getByText("Reading the changes…")).toBeInTheDocument();
	});

	it("points to the working documents while the agent plans", async () => {
		first(snapshot([], { exists: false }));
		renderTab(makeTask(), { canOpenWorkingDocs: true });

		expect(await screen.findByText("Waiting for the first file")).toBeInTheDocument();
		expect(screen.getByText(/preparing the task/)).toBeInTheDocument();
		expect(screen.getByText("No project file has changed yet")).toBeInTheDocument();
		expect(screen.getByText(/While planning/)).toBeInTheDocument();
		expect(screen.queryByRole("group", { name: "Group by" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Open the Working docs" }));
		expect(onOpenTab).toHaveBeenCalledWith("files");
	});

	it("says the task has not written yet when nothing runs", async () => {
		first(snapshot([], { exists: false }));
		renderTab(makeTask({ status: "backlog" }));
		expect(await screen.findByText(/as soon as the agent writes into the project/)).toBeInTheDocument();
		expect(screen.getByText(/has not written into the project yet/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Open the Working docs" })).not.toBeInTheDocument();
	});

	it("reports a watch that could not start, and a read git refused", async () => {
		first(null, "Task not found");
		const { unmount } = renderTab(makeTask());
		expect(await screen.findByText("The task's changes could not be read")).toBeInTheDocument();
		expect(screen.getByText("Task not found")).toBeInTheDocument();
		unmount();
		resetTaskChangesForTests();
		setupTaskChangesListeners();

		first(snapshot([], { error: "" }));
		renderTab(makeTask());
		expect(await screen.findByText("The task's changes could not be read")).toBeInTheDocument();
	});
});

describe("while the agent writes", () => {
	const plan = [
		subtask("1", "completed", ["src/a.ts"]),
		subtask("2", "in_progress"),
		subtask("3", "pending"),
		subtask("4", "blocked"),
		subtask("5", "failed"),
	];

	it("groups by subtask, follows the file being written, and stops following on a pick", async () => {
		first(
			snapshot([file("src/a.ts", { additions: 10 }), file("src/b.ts", { status: "added", uncommitted: true })], {
				lastChangedPath: "src/b.ts",
			}),
		);
		renderTab(makeTask({ subtasks: plan }));

		expect(await screen.findByText("Live")).toBeInTheDocument();
		expect(screen.getByText("2 files")).toBeInTheDocument();
		expect(screen.getByText("+12")).toBeInTheDocument();
		expect(screen.getByText("−2")).toBeInTheDocument();
		expect(screen.getByText("1 file not committed")).toBeInTheDocument();
		expect(screen.getByText(/^updated at /)).toBeInTheDocument();
		expect(screen.getByText("1. Step 1")).toBeInTheDocument();
		expect(screen.getByText("in progress")).toBeInTheDocument();
		expect(screen.getAllByText("No file yet")).toHaveLength(3);
		expect(screen.getByLabelText("done")).toBeInTheDocument();
		expect(screen.getByText("blocked")).toHaveClass("text-destructive");
		expect(screen.getByText("failed")).toHaveClass("text-destructive");
		expect(screen.getByText("to do")).toHaveClass("text-muted-foreground");

		// Following: the file the agent writes is open.
		await waitFor(() => expect(screen.getByTestId("diff")).toHaveTextContent("@@ diff of src/b.ts"));
		const followButton = screen.getByRole("button", { name: "Follow the agent" });
		expect(followButton).toHaveAttribute("aria-pressed", "true");

		fireEvent.click(screen.getByRole("option", { name: /a\.ts/ }));
		await waitFor(() => expect(screen.getByTestId("diff")).toHaveTextContent("@@ diff of src/a.ts"));
		expect(followButton).toHaveAttribute("aria-pressed", "false");

		// The agent writes a new file: the pick stays, the rail says it.
		act(() =>
			push(
				snapshot(
					[file("src/a.ts", { additions: 10 }), file("src/b.ts", { status: "added", uncommitted: true }), file("src/c.ts", { status: "added", additions: 7, deletions: 0, uncommitted: true })],
					{ lastChangedPath: "src/c.ts" },
				),
			),
		);
		const rail = screen.getByRole("complementary", { name: "Activity" });
		expect(await within(rail).findByText("c.ts")).toBeInTheDocument();
		expect(within(rail).getByText("creates")).toBeInTheDocument();
		expect(within(rail).getByText("+7")).toBeInTheDocument();
		expect(screen.getByTestId("diff")).toHaveTextContent("@@ diff of src/a.ts");

		fireEvent.click(followButton);
		await waitFor(() => expect(screen.getByTestId("diff")).toHaveTextContent("@@ diff of src/c.ts"));

		// An event of the rail opens its file.
		fireEvent.click(followButton);
		fireEvent.click(within(rail).getByRole("button", { name: "c.ts" }));
		expect(screen.getByRole("option", { name: /c\.ts/ })).toHaveAttribute("aria-selected", "true");
	});

	it("reads the same file again, without a blank, when it changes", async () => {
		first(snapshot([file("a.ts")], { lastChangedPath: "a.ts" }));
		renderTab(makeTask());
		await waitFor(() => expect(screen.getByTestId("diff")).toHaveTextContent("@@ diff of a.ts"));
		let answer: (value: unknown) => void = () => undefined;
		api.getFileDiff.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		act(() => push(snapshot([file("a.ts", { additions: 9 })], { lastChangedPath: "a.ts" })));
		await waitFor(() => expect(api.getFileDiff).toHaveBeenCalledTimes(2));
		expect(screen.getByTestId("diff")).toHaveTextContent("@@ diff of a.ts");
		await act(async () =>
			answer({ success: true, data: { path: "a.ts", status: "modified", additions: 9, deletions: 0, patch: "@@ v2" } }),
		);
		expect(screen.getByTestId("diff")).toHaveTextContent("@@ v2");
	});

	it("records a subtask the agent finished", async () => {
		first(snapshot([file("a.ts")]));
		const { rerender } = renderTab(makeTask({ subtasks: [subtask("1", "in_progress")] }));
		await screen.findByText("Live");
		rerender(
			<TaskChanges task={makeTask({ subtasks: [subtask("1", "completed")] })} isRunning onOpenTab={onOpenTab} />,
		);
		const rail = screen.getByRole("complementary", { name: "Activity" });
		expect(await within(rail).findByText("Subtask done:")).toBeInTheDocument();
		expect(within(rail).getByText("Step 1")).toBeInTheDocument();
	});

	it("groups by folder, walks the list with the keyboard, and draws the graph", async () => {
		first(snapshot([file("README.md"), file("src/a.ts"), file("src/b.ts", { binary: true })], { truncated: true }));
		renderTab(makeTask());
		expect(await screen.findByText("Too many files: the list is cut.")).toBeInTheDocument();
		// No plan yet: folders first.
		expect(screen.getByText("Repository root")).toBeInTheDocument();
		// The folder's heading, and each of its files' subtitle.
		expect(screen.getAllByText("src")).toHaveLength(3);
		expect(screen.getByText("The agent's writes will show here.")).toBeInTheDocument();

		const list = screen.getByRole("listbox", { name: "Files of the future PR" });
		await waitFor(() => expect(screen.getByRole("option", { name: /README/ })).toHaveAttribute("aria-selected", "true"));
		fireEvent.keyDown(list, { key: "ArrowDown" });
		expect(screen.getByRole("option", { name: /a\.ts/ })).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "End" });
		expect(await screen.findByText(/Binary file: no diff/)).toBeInTheDocument();
		fireEvent.keyDown(list, { key: "ArrowUp" });
		expect(screen.getByRole("option", { name: /a\.ts/ })).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "Home" });
		expect(screen.getByRole("option", { name: /README/ })).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(list, { key: "x" });
		expect(screen.getByRole("option", { name: /README/ })).toHaveAttribute("aria-selected", "true");

		fireEvent.click(screen.getByRole("button", { name: "Subtasks" }));
		expect(screen.getByText("Outside any subtask")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Graph" }));
		expect(screen.getByTestId("graph").textContent).toContain("README.md");
	});
});

describe("after the agent", () => {
	it("leads to the review and opens the worktree and the file's folder in the IDE", async () => {
		useSettingsStore.setState({ settings: { ...initialSettings.settings, preferredIDE: "vscode" } });
		first(snapshot([file("a.ts", { status: "deleted", additions: 0 }), file("b.ts", { status: "renamed", oldPath: "old/b.ts" })]));
		renderTab(makeTask({ status: "human_review" }), { canOpenReview: true });

		expect(await screen.findByText("Ready for review")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Follow the agent" })).not.toBeInTheDocument();
		expect(screen.getByRole("option", { name: /b\.ts/ })).toHaveAttribute("title", "old/b.ts → b.ts");
		fireEvent.click(screen.getByRole("button", { name: "Go to review" }));
		expect(onOpenTab).toHaveBeenCalledWith("overview");

		fireEvent.click(await screen.findByRole("button", { name: "Open the worktree" }));
		expect(api.worktreeOpenInIDE).toHaveBeenCalledWith(WT, "vscode");
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		api.worktreeOpenInIDE.mockRejectedValueOnce(new Error("no IDE"));
		fireEvent.click(screen.getByRole("button", { name: "Open in the IDE" }));
		await waitFor(() => expect(error).toHaveBeenCalledWith("Failed to open in IDE:", expect.any(Error)));
		error.mockRestore();
	});

	it("opens no worktree it cannot name, and forgets a status that answers late", async () => {
		useSettingsStore.setState({ settings: { ...initialSettings.settings, preferredIDE: "vscode" } });
		first(snapshot([file("a.ts")]));
		api.getWorktreeStatus.mockResolvedValue({ success: true, data: { exists: true } });
		const { unmount } = renderTab(makeTask({ status: "human_review", subtasks: undefined as unknown as Subtask[] }));
		await screen.findByText("Ready for review");
		await waitFor(() => expect(api.getWorktreeStatus).toHaveBeenCalled());
		expect(screen.queryByRole("button", { name: "Open the worktree" })).not.toBeInTheDocument();
		unmount();

		let answer: (value: unknown) => void = () => undefined;
		api.getWorktreeStatus.mockReturnValue(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const second = renderTab(makeTask({ status: "human_review" }));
		await screen.findByText("Ready for review");
		second.unmount();
		await act(async () => answer({ success: true, data: { exists: true, worktreePath: WT } }));
		expect(screen.queryByRole("button", { name: "Open the worktree" })).not.toBeInTheDocument();
	});

	it("links the open PR", async () => {
		first(snapshot([file("a.ts")]));
		renderTab(makeTask({ status: "pr_created", prUrl: "https://example.test/pr/7" }));
		expect(await screen.findByText("PR open")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "View the PR" }));
		expect(api.openExternal).toHaveBeenCalledWith("https://example.test/pr/7");
	});

	it("shows a merged task's recorded files as they are in the project", async () => {
		api.getWorktreeStatus.mockResolvedValue({ success: true, data: { exists: false } });
		first(snapshot([], { exists: false }));
		renderTab(makeTask({ status: "done", subtasks: [subtask("1", "completed", ["src/a.ts"])] }), {
			projectPath: "/repo",
		});

		expect(await screen.findByText("Merged")).toBeInTheDocument();
		expect(screen.getByText("into develop")).toBeInTheDocument();
		expect(screen.getByText(/these are the files the subtasks recorded/)).toBeInTheDocument();
		await waitFor(() => expect(api.worktreeReadFile).toHaveBeenCalledWith("/repo", "src/a.ts"));
		expect(await screen.findByText("file today")).toBeInTheDocument();
		expect(screen.getByText("The file as it is in the project today.")).toBeInTheDocument();
	});

	it("says a merged task has nothing left to show", async () => {
		first(snapshot([], { exists: false, baseBranch: null }));
		renderTab(makeTask({ status: "done" }), { canOpenWorkingDocs: true });
		expect(await screen.findByText("No file to show")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Open the Working docs" })).not.toBeInTheDocument();
	});
});

describe("diff reads that fail", () => {
	it("says why, for a live file and for a recorded one", async () => {
		api.getFileDiff
			.mockResolvedValueOnce({ success: false, error: "fatal: bad object" })
			.mockResolvedValueOnce({ success: true, data: { path: "b.ts", status: "modified", additions: 0, deletions: 0, patch: " " } })
			.mockRejectedValueOnce(new Error("bridge closed"))
			.mockRejectedValueOnce("timeout")
			.mockResolvedValueOnce({ success: false });
		first(snapshot([file("a.ts"), file("b.ts"), file("c.ts"), file("d.ts"), file("e.ts")]));
		renderTab(makeTask({ status: "human_review" }));

		expect(await screen.findByText("fatal: bad object")).toBeInTheDocument();
		expect(screen.getByText("This file's diff could not be read")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("option", { name: /b\.ts/ }));
		expect(await screen.findByText("No changed line to show for this file.")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("option", { name: /c\.ts/ }));
		expect(await screen.findByText("bridge closed")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("option", { name: /d\.ts/ }));
		expect(await screen.findByText("timeout")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("option", { name: /e\.ts/ }));
		await waitFor(() => expect(api.getFileDiff).toHaveBeenCalledTimes(5));
		expect(await screen.findByText("This file's diff could not be read")).toBeInTheDocument();
	});

	it("has nowhere to read a recorded file without a project, and says a failed read", async () => {
		api.getWorktreeStatus.mockRejectedValue(new Error("main gone"));
		first(snapshot([], { exists: false }));
		const task = makeTask({ status: "done", subtasks: [subtask("1", "completed", ["a.ts", "b.ts"])] });
		const { unmount } = renderTab(task);
		expect(await screen.findByText("The project folder cannot be found.")).toBeInTheDocument();
		unmount();

		api.worktreeReadFile.mockResolvedValueOnce({ success: false });
		renderTab(task, { projectPath: "/repo" });
		expect(await screen.findByText("This file's diff could not be read")).toBeInTheDocument();
	});

	it("shows a diff the main process sent without a patch as having no line", async () => {
		api.getFileDiff.mockResolvedValueOnce({ success: true, data: { path: "a.ts", status: "added", additions: 0, deletions: 0 } });
		first(snapshot([file("a.ts")]));
		renderTab(makeTask({ status: "human_review" }));
		expect(await screen.findByText("No changed line to show for this file.")).toBeInTheDocument();
	});

	it("keeps the diff layout chosen", async () => {
		first(snapshot([file("a.ts")]));
		renderTab(makeTask({ status: "human_review" }));
		await screen.findByTestId("diff");
		fireEvent.click(screen.getByRole("button", { name: /Side by side/ }));
		expect(screen.getByTestId("diff")).toHaveAttribute("data-mode", "split");
	});
});

describe("opened from another part of the panel", () => {
	const plan = [subtask("1", "completed", ["src/a.ts"]), subtask("2", "in_progress"), subtask("3", "pending")];
	const files = [file("src/a.ts"), file("src/b.ts", { uncommitted: true }), file("docs/c.md")];

	it("shows only a subtask's files until the filter is cleared", async () => {
		first(snapshot(files));
		const { rerender } = renderTab(makeTask({ subtasks: plan, status: "human_review" }), {
			focus: { subtaskId: "1", seq: 1 },
		});
		expect(await screen.findByText("Subtask 1 · Step 1")).toBeInTheDocument();
		expect(screen.getByRole("option", { name: /a\.ts/ })).toBeInTheDocument();
		expect(screen.queryByRole("option", { name: /b\.ts/ })).not.toBeInTheDocument();
		// One subtask's files, by folder: no other subtask's heading.
		expect(screen.queryByText("2. Step 2")).not.toBeInTheDocument();
		expect(await screen.findByTestId("diff")).toHaveTextContent("@@ diff of src/a.ts");

		// The same request again (re-render) is not applied twice.
		fireEvent.click(screen.getByRole("button", { name: "Show every file" }));
		rerender(
			<TaskChanges
				task={makeTask({ subtasks: plan, status: "human_review" })}
				isRunning={false}
				onOpenTab={onOpenTab}
				focus={{ subtaskId: "1", seq: 1 }}
			/>,
		);
		expect(screen.queryByText("Subtask 1 · Step 1")).not.toBeInTheDocument();
		expect(screen.getByRole("option", { name: /b\.ts/ })).toBeInTheDocument();
	});

	it("says when the subtask wrote nothing yet", async () => {
		first(snapshot(files));
		renderTab(makeTask({ subtasks: plan, status: "human_review" }), { focus: { subtaskId: "3", seq: 1 } });
		expect(await screen.findByText("Subtask 3 · Step 3")).toBeInTheDocument();
		expect(screen.getByText("This subtask has not changed any file yet.")).toBeInTheDocument();
	});

	it("names a subtask the plan no longer lists by its id only", async () => {
		first(snapshot(files));
		renderTab(makeTask({ subtasks: plan, status: "human_review" }), { focus: { subtaskId: "gone", seq: 1 } });
		expect(await screen.findByText("This subtask has not changed any file yet.")).toBeInTheDocument();
	});

	it("opens the asked file, even when the read lists it later, and stops following the agent", async () => {
		first(snapshot([file("src/a.ts")], { lastChangedPath: "src/a.ts" }));
		renderTab(makeTask({ subtasks: plan }), { focus: { path: "docs/c.md", seq: 1 } });
		expect(await screen.findByTestId("diff")).toHaveTextContent("@@ diff of src/a.ts");
		act(() => push(snapshot(files, { lastChangedPath: "src/b.ts" })));
		await waitFor(() => expect(screen.getByTestId("diff")).toHaveTextContent("@@ diff of docs/c.md"));
		act(() => push(snapshot(files, { lastChangedPath: "src/a.ts" })));
		expect(screen.getByTestId("diff")).toHaveTextContent("@@ diff of docs/c.md");
	});
});

describe("ChangesTabLabel", () => {
	it("counts the files and shows a dot while the agent writes", async () => {
		first(snapshot([file("a.ts"), file("b.ts")]));
		const { rerender } = render(<ChangesTabLabel task={makeTask()} isRunning />);
		expect(await screen.findByText("2")).toBeInTheDocument();
		expect(screen.getByRole("img", { name: "Live" })).toBeInTheDocument();
		expect(screen.getByText("Changes")).toBeInTheDocument();
		rerender(<ChangesTabLabel task={makeTask({ status: "human_review" })} isRunning={false} />);
		expect(screen.queryByRole("img", { name: "Live" })).not.toBeInTheDocument();
	});

	it("stays bare without files", async () => {
		first(snapshot([]));
		render(<ChangesTabLabel task={makeTask({ subtasks: undefined as unknown as Subtask[] })} isRunning />);
		await waitFor(() => expect(api.watchTaskChanges).toHaveBeenCalled());
		expect(screen.getByText("Changes").textContent).toBe("Changes");
	});
});
