/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../shared/i18n";
import type { ExecutionProgress, Subtask, Task } from "../../../shared/types";
import type { TaskChangesSnapshot } from "../../../shared/types/task-changes";
import { resetTaskChangesActivityForTests } from "../../stores/task-changes-activity-store";
import { resetTaskChangesForTests, useTaskChangesStore } from "../../stores/task-changes-store";
import { TaskLiveCard } from "./TaskLiveCard";

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "t1",
		specId: "001",
		status: "in_progress",
		subtasks: [],
		...overrides,
	} as unknown as Task;
}

const subtask = (status: Subtask["status"]) => ({ id: status, title: status, status }) as Subtask;
const progress = (p: Partial<ExecutionProgress>) =>
	({ phase: "coding", phaseProgress: 10, overallProgress: 30, ...p }) as ExecutionProgress;

beforeEach(async () => {
	await i18n.changeLanguage("en");
});
afterEach(cleanup);

describe("TaskLiveCard", () => {
	it("renders nothing when the task is not running", () => {
		const { container } = render(
			<TaskLiveCard task={makeTask({ status: "human_review" })} activity="Writing tests" />,
		);
		expect(container).toBeEmptyDOMElement();
	});

	it("says the phase, the activity, since when, and the subtasks done", () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-12-05T21:00:00Z"));
		try {
			render(
				<TaskLiveCard
					task={makeTask({
						executionProgress: progress({ startedAt: new Date("2026-12-05T20:55:00Z") }),
						subtasks: [subtask("completed"), subtask("blocked"), subtask("in_progress")],
					})}
					activity="Add the login form"
				/>,
			);
		} finally {
			vi.useRealTimers();
		}
		expect(screen.getByText("Right now")).toBeInTheDocument();
		expect(screen.getByText("Coding")).toBeInTheDocument();
		expect(screen.getByText(/^since 5/)).toBeInTheDocument();
		expect(screen.getByText("Add the login form")).toBeInTheDocument();
		expect(screen.getByText("Subtasks done: 2/3")).toBeInTheDocument();
		// No tab to open: no buttons.
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("says the run is starting before any phase or activity is known", () => {
		render(<TaskLiveCard task={makeTask()} />);
		expect(screen.getByText("Starting")).toBeInTheDocument();
		expect(screen.getByText("The agent is starting, nothing to read yet.")).toBeInTheDocument();
		expect(screen.queryByText(/^since /)).not.toBeInTheDocument();
		expect(screen.queryByText(/Subtasks done/)).not.toBeInTheDocument();
	});

	it("shows a paused phase as waiting", () => {
		render(
			<TaskLiveCard
				task={makeTask({ executionProgress: progress({ phase: "rate_limit_paused" }) })}
				activity={null}
			/>,
		);
		expect(screen.getByText("Rate Limited")).toBeInTheDocument();
	});

	it("names an unknown phase as idle rather than a raw key", () => {
		render(
			<TaskLiveCard
				task={makeTask({
					executionProgress: progress({ phase: "warp" as ExecutionProgress["phase"] }),
				})}
			/>,
		);
		expect(screen.getByText("Idle")).toBeInTheDocument();
	});

	it("opens the logs and the subtasks tabs", () => {
		const onOpenLogs = vi.fn();
		const onOpenSubtasks = vi.fn();
		render(
			<TaskLiveCard task={makeTask()} onOpenLogs={onOpenLogs} onOpenSubtasks={onOpenSubtasks} />,
		);
		fireEvent.click(screen.getByRole("button", { name: "View logs" }));
		fireEvent.click(screen.getByRole("button", { name: "Guide the agent" }));
		expect(onOpenLogs).toHaveBeenCalledOnce();
		expect(onOpenSubtasks).toHaveBeenCalledOnce();
	});

	it("offers only the tab it can open", () => {
		render(<TaskLiveCard task={makeTask()} onOpenSubtasks={vi.fn()} />);
		expect(screen.queryByRole("button", { name: "View logs" })).not.toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Guide the agent" })).toBeInTheDocument();
	});

	describe("with « Changements »", () => {
		const savedApi = globalThis.electronAPI;
		const watch = vi.fn();
		const unwatch = vi.fn(async () => ({ success: true }));
		const snap = (extra: Partial<TaskChangesSnapshot> = {}): TaskChangesSnapshot => ({
			taskId: "t1",
			exists: true,
			files: [
				{ path: "src/a.ts", status: "modified", additions: 3, deletions: 1, uncommitted: false },
				{ path: "src/b.ts", status: "added", additions: 5, deletions: 0, uncommitted: true },
			],
			additions: 8,
			deletions: 1,
			baseBranch: "main",
			lastChangedPath: "src/b.ts",
			updatedAt: "2026-12-06T10:00:00.000Z",
			source: "worktree",
			...extra,
		});
		beforeEach(() => {
			(globalThis as unknown as { electronAPI: unknown }).electronAPI = {
				watchTaskChanges: watch,
				unwatchTaskChanges: unwatch,
			};
		});
		afterEach(() => {
			resetTaskChangesForTests();
			resetTaskChangesActivityForTests();
			(globalThis as unknown as { electronAPI: unknown }).electronAPI = savedApi;
		});

		it("counts the future PR's files and opens the last one written", async () => {
			watch.mockResolvedValue({ success: true, data: snap() });
			const onOpenChanges = vi.fn();
			render(<TaskLiveCard task={makeTask()} onOpenChanges={onOpenChanges} />);
			expect(await screen.findByText("2 files changed")).toBeInTheDocument();
			expect(screen.getByText("+8")).toBeInTheDocument();
			expect(screen.getByText("−1")).toBeInTheDocument();
			fireEvent.click(screen.getByRole("button", { name: "last: src/b.ts" }));
			expect(onOpenChanges).toHaveBeenLastCalledWith({ path: "src/b.ts" });
			fireEvent.click(screen.getByRole("button", { name: "See the changes" }));
			expect(onOpenChanges).toHaveBeenLastCalledWith();
			expect(watch).toHaveBeenCalledWith("t1");
		});

		it("says nothing of the files before the first one, nor without a last one", async () => {
			watch.mockResolvedValue({ success: true, data: snap({ exists: false, files: [] }) });
			const { unmount } = render(<TaskLiveCard task={makeTask()} onOpenChanges={vi.fn()} />);
			await vi.waitFor(() => expect(useTaskChangesStore.getState().byTask.t1).toBeDefined());
			expect(screen.queryByText(/files? changed/)).not.toBeInTheDocument();
			expect(screen.getByRole("button", { name: "See the changes" })).toBeInTheDocument();
			unmount();
			expect(unwatch).toHaveBeenCalledWith("t1");

			watch.mockResolvedValue({ success: true, data: snap({ lastChangedPath: null }) });
			render(<TaskLiveCard task={makeTask()} onOpenChanges={vi.fn()} />);
			expect(await screen.findByText("2 files changed")).toBeInTheDocument();
			expect(screen.queryByRole("button", { name: /^last:/ })).not.toBeInTheDocument();
		});

		it("does not watch a task that is not running", () => {
			render(<TaskLiveCard task={makeTask({ status: "human_review" })} onOpenChanges={vi.fn()} />);
			expect(watch).not.toHaveBeenCalled();
		});
	});
});
