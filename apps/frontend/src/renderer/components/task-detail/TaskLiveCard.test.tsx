/**
 * @vitest-environment jsdom
 */

import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../shared/i18n";
import type { ExecutionProgress, Subtask, Task } from "../../../shared/types";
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
});
