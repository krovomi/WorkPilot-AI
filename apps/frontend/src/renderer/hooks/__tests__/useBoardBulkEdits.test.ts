/**
 * @vitest-environment jsdom
 *
 * Moving a selection from the bulk bar: « Échec » and « Abandonnée » are not
 * targets, an abandoned card is resumed on its way (and stays put when the
 * resume fails), a card already in the column is not moved again.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Task } from "../../../shared/types";

const { toast, persistTaskStatus, resumeAbandonedTask } = vi.hoisted(() => ({
	toast: vi.fn(),
	persistTaskStatus: vi.fn(),
	resumeAbandonedTask: vi.fn(),
}));
vi.mock("../use-toast", () => ({ toast }));
vi.mock("../../stores/task-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../stores/task-store")>()),
	persistTaskStatus,
	resumeAbandonedTask,
}));

import { useTaskStore } from "../../stores/task-store";
import { useBoardBulkEdits } from "../useBoardBulkEdits";

const card = (id: string, status: Task["status"], metadata: Task["metadata"] = {}) =>
	({ id, specId: id, title: id, status, metadata, subtasks: [], logs: [] }) as unknown as Task;

function edits(selectedTasks: Task[]) {
	const deselectAllTasks = vi.fn();
	const { result } = renderHook(() =>
		useBoardBulkEdits({
			projectId: "p1",
			maxParallelTasks: 3,
			heldInQueue: new Set(),
			processQueue: vi.fn(async () => undefined),
			selectedTasks,
			deselectAllTasks,
			openDeleteConfirm: vi.fn(),
		}),
	);
	return { edits: result.current, deselectAllTasks };
}

beforeEach(() => {
	toast.mockReset();
	persistTaskStatus.mockReset().mockResolvedValue({ success: true });
	resumeAbandonedTask.mockReset().mockResolvedValue({ success: true });
	useTaskStore.setState({ tasks: [] });
});

describe("useBoardBulkEdits, moveSelection", () => {
	it("moves nothing to « Échec » or « Abandonnée »", async () => {
		const { edits: bulk } = edits([card("a", "backlog")]);
		await act(() => bulk.moveSelection("failed"));
		await act(() => bulk.moveSelection("abandoned"));
		expect(persistTaskStatus).not.toHaveBeenCalled();
		expect(toast).not.toHaveBeenCalled();
	});

	it("resumes an abandoned card on its way, and leaves one already in the column where it is", async () => {
		const abandoned = card("a", "backlog", { abandoned: true });
		const tasks = [abandoned, card("b", "backlog")];
		useTaskStore.setState({ tasks });
		const { edits: bulk, deselectAllTasks } = edits(tasks);
		await act(() => bulk.moveSelection("backlog"));
		expect(resumeAbandonedTask).toHaveBeenCalledWith("a");
		expect(persistTaskStatus).not.toHaveBeenCalled();
		expect(deselectAllTasks).toHaveBeenCalled();
	});

	it("counts an abandoned card whose resume fails as not moved", async () => {
		resumeAbandonedTask.mockResolvedValue({ success: false });
		const abandoned = card("a", "backlog", { abandoned: true });
		useTaskStore.setState({ tasks: [abandoned] });
		const { edits: bulk, deselectAllTasks } = edits([abandoned]);
		await act(() => bulk.moveSelection("queue"));
		expect(persistTaskStatus).not.toHaveBeenCalled();
		expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" }));
		expect(deselectAllTasks).not.toHaveBeenCalled();
	});
});
