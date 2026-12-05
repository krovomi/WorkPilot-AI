/**
 * @vitest-environment jsdom
 */
/** Budget pauses the first file leaves out: a stall, a floor spend, a failed resume. */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";

const resumeTask = vi.fn();
vi.mock("../../../stores/task-store", () => ({ resumeTask: (id: string) => resumeTask(id) }));
const toast = vi.fn();
vi.mock("../../../hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

import type { BudgetPauseDetail, Task } from "../../../../shared/types";
import { TaskBudgetPause } from "../TaskBudgetPause";

function task(budget: BudgetPauseDetail, reason = "budget"): Task {
	return {
		id: "t1",
		projectId: "p1",
		metadata: { paused: { enabled: true, paused_at: null, paused_subtask_id: null, reason, budget } },
	} as unknown as Task;
}

afterEach(() => {
	vi.unstubAllGlobals();
	resumeTask.mockReset();
	toast.mockReset();
});

describe("TaskBudgetPause, other pauses", () => {
	it("explains a stall with its subtask count and points to the logs", async () => {
		render(
			<TaskBudgetPause
				task={task(
					{ scope: "stall", spentUsd: 3, limitUsd: 2, completedSubtasks: 2, totalSubtasks: 5 },
					"budget_stall",
				)}
			/>,
		);
		fireEvent.click(screen.getByText("Paused: no progress"));
		expect(await screen.findByText(/since the last completed subtask \(2\/5\)/)).toBeInTheDocument();
		expect(screen.getByText(/Read the logs/)).toBeInTheDocument();
		expect(screen.queryByLabelText(/new limit/i)).not.toBeInTheDocument();
	});

	it("counts no subtask when the stall does not say", async () => {
		render(<TaskBudgetPause task={task({ scope: "stall", spentUsd: 3, limitUsd: 2 }, "budget_stall")} />);
		fireEvent.click(screen.getByTestId("task-budget-pause"));
		expect(await screen.findByText(/\(0\/0\)/)).toBeInTheDocument();
	});

	it("says the spend is a floor when a model had no known price", async () => {
		render(<TaskBudgetPause task={task({ scope: "task", spentUsd: 4.2, limitUsd: 4, complete: false })} />);
		fireEvent.click(screen.getByTestId("task-budget-pause"));
		expect(await screen.findByText(/at least, a model with no known price/)).toBeInTheDocument();
	});

	it("says so when the limit is saved but the task does not resume", async () => {
		vi.stubGlobal("electronAPI", { setTaskBudget: vi.fn().mockResolvedValue({ success: true }) });
		resumeTask.mockResolvedValue(false);
		render(<TaskBudgetPause task={task({ scope: "task", spentUsd: 4.2, limitUsd: 4 })} />);
		fireEvent.click(screen.getByTestId("task-budget-pause"));
		await screen.findByLabelText(/new limit/i);
		fireEvent.click(screen.getByRole("button", { name: /raise and resume/i }));
		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({ variant: "destructive", title: expect.any(String) }),
		);
		expect(toast.mock.calls[0][0].title).not.toMatch(/raised/i);
	});
});
