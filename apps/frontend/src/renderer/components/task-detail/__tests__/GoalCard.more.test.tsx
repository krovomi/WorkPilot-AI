/** @vitest-environment jsdom */
/**
 * GoalCard, around the cases next door: the colour of each verdict, editing a
 * goal already set (every field brought back), removing it, cancelling, a goal
 * file that cannot be read, a goal read that fails or ends late, and the
 * answers of a save that carry less than expected.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Task, TaskGoalStatus } from "../../../../shared/types";
import { GoalCard, goalStatusVariant } from "../GoalCard";

const task = {
	id: "task-1",
	specId: "spec-1",
	projectId: "project-1",
	title: "Task with a goal",
	status: "human_review",
	subtasks: [],
} as unknown as Task;

const goal = {
	command: "dotnet test",
	expectedExit: 1,
	maxRounds: 4,
	maxCostUsd: 3,
	timeoutSeconds: 600,
	protected: ["tests/**", "build.sh"],
};

const api = { getTaskGoal: vi.fn(), setTaskGoal: vi.fn() };
const original = window.electronAPI;

beforeEach(() => {
	api.getTaskGoal.mockReset().mockResolvedValue({ success: true, data: { goal } });
	api.setTaskGoal.mockReset().mockImplementation(async (_id, next) => ({ success: true, data: { goal: next } }));
	(window as unknown as { electronAPI: typeof api }).electronAPI = api;
});
afterEach(() => {
	cleanup();
	window.electronAPI = original;
});

describe("goalStatusVariant", () => {
	it.each([
		["met", "success"],
		["unmet", "warning"],
		["budget", "warning"],
		["error", "destructive"],
		["invalid", "destructive"],
	] as const)("draws %s as %s", (status: TaskGoalStatus, variant) => {
		expect(goalStatusVariant(status)).toBe(variant);
	});
});

describe("GoalCard: a goal already set", () => {
	it("summarises it with its caps and protected paths", async () => {
		render(<GoalCard task={{ ...task, goal: { status: "met", reason: "exit 1 as expected", spentUsd: 0.5 } } as Task} />);
		expect(await screen.findByText("dotnet test")).toBeInTheDocument();
		expect(screen.getByText("Expected exit code 1 · passes: 4 · spending cap: $3.00")).toBeInTheDocument();
		expect(screen.getByText("Protected: tests/**, build.sh")).toBeInTheDocument();
		expect(screen.getByText("Goal met")).toBeInTheDocument();
		expect(screen.getByText("Spent so far: $0.50")).toBeInTheDocument();
	});

	it("brings every field back for editing, and saves the change", async () => {
		render(<GoalCard task={task} />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
		expect(screen.getByLabelText("Command")).toHaveValue("dotnet test");
		expect(screen.getByLabelText("Exit code")).toHaveValue("1");
		expect(screen.getByLabelText("Max passes")).toHaveValue("4");
		expect(screen.getByLabelText("Cap (USD)")).toHaveValue("3");
		expect(screen.getByLabelText("Timeout (s)")).toHaveValue("600");
		expect(screen.getByLabelText("Paths the task may not change")).toHaveValue("tests/**\nbuild.sh");

		fireEvent.change(screen.getByLabelText("Max passes"), { target: { value: "6" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(api.setTaskGoal).toHaveBeenCalledWith("task-1", { ...goal, maxRounds: 6 }),
		);
		expect(await screen.findByText(/passes: 6/)).toBeInTheDocument();
	});

	it("leaves unset caps empty in the form", async () => {
		api.getTaskGoal.mockResolvedValue({ success: true, data: { goal: { command: "pytest" } } });
		render(<GoalCard task={task} />);
		expect(await screen.findByText(/passes: from the QA effort · spending cap: none/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Edit" }));
		expect(screen.getByLabelText("Exit code")).toHaveValue("0");
		expect(screen.getByLabelText("Max passes")).toHaveValue("");
		expect(screen.getByLabelText("Cap (USD)")).toHaveValue("");
		expect(screen.getByLabelText("Timeout (s)")).toHaveValue("");
		expect(screen.getByLabelText("Paths the task may not change")).toHaveValue("");
	});

	it("removes the goal", async () => {
		api.setTaskGoal.mockResolvedValue({ success: true });
		render(<GoalCard task={task} />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
		fireEvent.click(screen.getByRole("button", { name: "Remove the goal" }));
		await waitFor(() => expect(api.setTaskGoal).toHaveBeenCalledWith("task-1", null));
		expect(await screen.findByRole("button", { name: "Set a goal" })).toBeInTheDocument();
	});

	it("cancels the edit without saving", async () => {
		render(<GoalCard task={task} />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
		fireEvent.change(screen.getByLabelText("Command"), { target: { value: "make" } });
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.getByText("dotnet test")).toBeInTheDocument();
		expect(api.setTaskGoal).not.toHaveBeenCalled();
	});

	it("keeps the form open, without a message, on a bare refusal", async () => {
		api.setTaskGoal.mockResolvedValue({ success: false });
		render(<GoalCard task={task} />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit" }));
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(api.setTaskGoal).toHaveBeenCalled());
		await waitFor(() => expect(screen.getByRole("button", { name: "Save" })).toBeEnabled());
		expect(screen.getByLabelText("Command")).toBeInTheDocument();
	});
});

describe("GoalCard: reading the goal", () => {
	it("says the goal file cannot be read, and hides that while editing", async () => {
		api.getTaskGoal.mockResolvedValue({ success: true, data: { goal: null, error: "bad JSON" } });
		render(<GoalCard task={task} />);
		const unreadable = "The goal file cannot be read: bad JSON. QA stops until it is fixed.";
		expect(await screen.findByText(unreadable)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Set a goal" }));
		expect(screen.queryByText(unreadable)).toBeNull();
	});

	it.each([
		["a refusal", () => api.getTaskGoal.mockResolvedValue({ success: false })],
		["an answer without data", () => api.getTaskGoal.mockResolvedValue({ success: true })],
		["a failure", () => api.getTaskGoal.mockRejectedValue(new Error("IPC"))],
	])("offers to set a goal after %s", async (_name, arrange) => {
		arrange();
		render(<GoalCard task={task} />);
		await waitFor(() => expect(api.getTaskGoal).toHaveBeenCalledWith("task-1"));
		await act(async () => undefined);
		expect(screen.getByRole("button", { name: "Set a goal" })).toBeInTheDocument();
	});

	it("drops a goal that arrives after the card closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		api.getTaskGoal.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const view = render(<GoalCard task={task} />);
		view.unmount();
		await act(async () => answer({ success: true, data: { goal } }));
		expect(screen.queryByText("dotnet test")).toBeNull();
	});
});
