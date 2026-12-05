/** @vitest-environment jsdom */
/**
 * TaskStack, around the cases next door: a status read that a newer one
 * replaced, a refused read, a task with nothing to stack on, stacking that is
 * refused or answers without fields, and every outcome of an update (its PR
 * note, the fields it clears, a failure without files).
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../../shared/types";

const store = vi.hoisted(() => ({ tasks: [] as unknown[], updateTask: vi.fn() }));

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) =>
			options ? `${key}:${JSON.stringify(options)}` : key,
	}),
}));
vi.mock("../../../stores/task-store", () => {
	const useTaskStore = (select: (s: { tasks: unknown[] }) => unknown) => select({ tasks: store.tasks });
	useTaskStore.getState = () => ({ updateTask: store.updateTask });
	return { useTaskStore };
});

import { TaskStack } from "../TaskStack";

const parent = { id: "task-a", specId: "001-a", title: "Login API", status: "human_review", metadata: {} };
const child = {
	id: "task-b",
	specId: "002-b",
	title: "Login page",
	status: "backlog",
	metadata: { blockedBy: ["task-a"], stackParent: "001-a", stackParentSha: "abc" },
} as unknown as Task;

const api = { getTaskStackStatus: vi.fn(), stackTaskOn: vi.fn(), updateTaskStack: vi.fn() };
const original = globalThis.electronAPI;

beforeEach(() => {
	store.tasks = [parent, child];
	store.updateTask.mockReset();
	for (const fn of Object.values(api)) fn.mockReset();
	(globalThis as unknown as { electronAPI: typeof api }).electronAPI = api;
});
afterEach(() => {
	cleanup();
	globalThis.electronAPI = original;
});

const moved = { success: true, data: { stacked: true, parentBranch: "workpilot/001-a", moved: true } };

async function update(answer: unknown) {
	api.getTaskStackStatus.mockResolvedValue(moved);
	api.updateTaskStack.mockResolvedValue(answer);
	render(<TaskStack task={child} />);
	fireEvent.click(await screen.findByRole("button", { name: "stack.update" }));
}

describe("TaskStack: reading the status", () => {
	it("keeps only the newest read when the task changes meanwhile", async () => {
		let first: (value: unknown) => void = () => undefined;
		api.getTaskStackStatus
			.mockReturnValueOnce(new Promise((resolve) => (first = resolve)))
			.mockResolvedValueOnce({ success: true, data: { stacked: false } });
		const { rerender } = render(<TaskStack task={child} />);
		rerender(<TaskStack task={{ ...child, status: "in_progress" } as Task} />);
		expect(await screen.findByRole("button", { name: /stack\.stackOn/ })).toBeInTheDocument();
		await act(async () =>
			first({ success: true, data: { stacked: true, parentBranch: "old", moved: true } }),
		);
		expect(screen.queryByText("stack.parentMoved")).toBeNull();
	});

	it("shows nothing when the status cannot be read", async () => {
		api.getTaskStackStatus.mockResolvedValue({ success: false, error: "task_not_found" });
		const { container } = render(<TaskStack task={child} />);
		await waitFor(() => expect(api.getTaskStackStatus).toHaveBeenCalled());
		expect(container).toBeEmptyDOMElement();
	});

	it("shows nothing for a task that is neither stacked nor blocked", async () => {
		api.getTaskStackStatus.mockResolvedValue({ success: true });
		const loose = { ...child, metadata: {} } as unknown as Task;
		const { container } = render(<TaskStack task={loose} />);
		await waitFor(() => expect(api.getTaskStackStatus).toHaveBeenCalled());
		await act(async () => undefined);
		expect(container).toBeEmptyDOMElement();
	});

	it("says a stacked task is up to date, naming the branch when the parent has no title", async () => {
		api.getTaskStackStatus.mockResolvedValue({
			success: true,
			data: { stacked: true, parentBranch: "workpilot/001-a" },
		});
		render(<TaskStack task={child} />);
		expect(await screen.findByText("stack.upToDate")).toBeInTheDocument();
		expect(screen.getByText(/stack\.stackedOn/)).toHaveTextContent('"title":"workpilot/001-a"');
		expect(screen.queryByRole("button")).toBeNull();
	});
});

describe("TaskStack: stacking", () => {
	beforeEach(() => {
		api.getTaskStackStatus.mockResolvedValue({ success: true, data: { stacked: false } });
	});

	it("says why stacking was refused, by a code it knows or as unknown", async () => {
		api.stackTaskOn
			.mockResolvedValueOnce({ success: false, error: "parent_no_commits" })
			.mockResolvedValueOnce({ success: false, error: "EPERM" })
			.mockResolvedValueOnce({ success: false });
		render(<TaskStack task={child} />);
		const button = await screen.findByRole("button", { name: /stack\.stackOn/ });
		fireEvent.click(button);
		expect(await screen.findByRole("alert")).toHaveTextContent("stack.errors.parent_no_commits");
		fireEvent.click(button);
		await waitFor(() => expect(screen.getByRole("alert")).toHaveTextContent("stack.errors.unknown"));
		fireEvent.click(button);
		await waitFor(() => expect(api.stackTaskOn).toHaveBeenCalledTimes(3));
		expect(screen.getByRole("alert")).toHaveTextContent("stack.errors.unknown");
		expect(store.updateTask).not.toHaveBeenCalled();
	});

	it("says the task is stacked even when the answer carries no field", async () => {
		api.stackTaskOn.mockResolvedValue({ success: true });
		render(<TaskStack task={child} />);
		fireEvent.click(await screen.findByRole("button", { name: /stack\.stackOn/ }));
		expect(await screen.findByRole("status")).toHaveTextContent('stack.stackedNote:{"title":"Login API"}');
		expect(store.updateTask).not.toHaveBeenCalled();
	});
});

describe("TaskStack: updating", () => {
	it("says how the update went, with the PR note, and writes the fields it changed", async () => {
		await update({
			success: true,
			data: {
				outcome: "rebased",
				prNote: "pr_not_retargeted",
				metadata: { stackParentSha: "def", stackParent: null },
			},
		});
		expect(await screen.findByRole("status")).toHaveTextContent(
			"stack.outcome.rebased stack.errors.pr_not_retargeted",
		);
		expect(store.updateTask).toHaveBeenCalledWith("task-b", {
			metadata: { blockedBy: ["task-a"], stackParentSha: "def" },
		});
	});

	it("says the task was already up to date when the answer is bare", async () => {
		await update({ success: true });
		expect(await screen.findByRole("status")).toHaveTextContent("stack.outcome.up_to_date");
		expect(store.updateTask).not.toHaveBeenCalled();
	});

	it("shows a refused update without a file list", async () => {
		await update({ success: false, error: "dirty" });
		const alert = await screen.findByRole("alert");
		expect(alert).toHaveTextContent("stack.errors.dirty");
		expect(alert.querySelector("ul")).toBeNull();
	});
});
