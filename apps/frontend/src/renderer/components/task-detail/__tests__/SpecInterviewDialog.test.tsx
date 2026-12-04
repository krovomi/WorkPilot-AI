/**
 * @vitest-environment jsdom
 */
/**
 * L'entretien de spec : l'agent pose quelques questions avant le plan, les
 * réponses s'ajoutent à la description de la tâche, qui peut partir aussitôt.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";

import type { Task } from "../../../../shared/types";
import { SpecInterviewBanner, SpecInterviewDialog } from "../SpecInterviewDialog";

const { persistUpdateTask, startTask, toast } = vi.hoisted(() => ({
	persistUpdateTask: vi.fn(),
	startTask: vi.fn(),
	toast: vi.fn(),
}));

vi.mock("../../../stores/task-store", () => ({ persistUpdateTask, startTask }));
vi.mock("../../../hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const api = globalThis.electronAPI as unknown as Record<string, unknown>;
let generate: ReturnType<typeof vi.fn>;

const QUESTIONS = [
	{
		id: "q1",
		question: "What happens with an empty file?",
		rationale: "Edge case the spec skips",
		suggestion: "Reject it with a message",
	},
	{ id: "q2", question: "Should the import be undoable?" },
];

function makeTask(overrides: Partial<Task> = {}): Task {
	return {
		id: "task-1",
		title: "Import CSV",
		description: "Import a CSV file.",
		status: "backlog",
		...overrides,
	} as Task;
}

beforeEach(() => {
	generate = vi.fn().mockResolvedValue({ success: true, data: QUESTIONS });
	api.generateSpecInterview = generate;
	persistUpdateTask.mockReset().mockResolvedValue(true);
	startTask.mockReset();
	toast.mockReset();
});
afterEach(() => {
	delete api.generateSpecInterview;
});

describe("SpecInterviewBanner", () => {
	it("is offered before the task starts and opens the interview", async () => {
		render(<SpecInterviewBanner task={makeTask({ status: "queue" })} />);

		fireEvent.click(screen.getByRole("button", { name: "Spec interview" }));
		expect(
			await screen.findByText("1. What happens with an empty file?"),
		).toBeInTheDocument();
		expect(generate).toHaveBeenCalledWith("task-1");
	});

	it("is gone once the task runs", () => {
		const { container } = render(
			<SpecInterviewBanner task={makeTask({ status: "in_progress" })} />,
		);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("SpecInterviewDialog", () => {
	it("appends the answers to the spec and starts the task", async () => {
		const onOpenChange = vi.fn();
		render(
			<SpecInterviewDialog task={makeTask()} open onOpenChange={onOpenChange} />,
		);

		expect(await screen.findByText("Edge case the spec skips")).toBeInTheDocument();
		const start = screen.getByRole("button", { name: "Add and start" });
		expect(start).toBeDisabled();
		expect(screen.getByText("0/2 answered")).toBeInTheDocument();

		// The suggestion fills the answer, then disappears.
		fireEvent.click(screen.getByText(/Use suggestion/));
		expect(screen.queryByText(/Use suggestion/)).not.toBeInTheDocument();
		const [, second] = screen.getAllByPlaceholderText(
			"Your answer (leave empty to skip this question)",
		);
		fireEvent.change(second, { target: { value: "   " } });
		expect(screen.getByText("1/2 answered")).toBeInTheDocument();

		await act(async () => {
			fireEvent.click(start);
		});

		expect(persistUpdateTask).toHaveBeenCalledWith("task-1", {
			description:
				"Import a CSV file.\n\n## Clarifications (interview)\n\n**What happens with an empty file?**\n\nReject it with a message\n",
		});
		expect(toast).toHaveBeenCalledWith({
			title: "Spec enriched",
			description: "1 answer added to the specification.",
		});
		expect(onOpenChange).toHaveBeenCalledWith(false);
		expect(startTask).toHaveBeenCalledWith("task-1");
	});

	it("adds to an empty spec without starting the task", async () => {
		render(
			<SpecInterviewDialog
				task={makeTask({ description: undefined })}
				open
				onOpenChange={vi.fn()}
			/>,
		);
		const [first] = await screen.findAllByPlaceholderText(
			"Your answer (leave empty to skip this question)",
		);
		fireEvent.change(first, { target: { value: " Refuse it " } });

		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Add to spec" }));
		});

		expect(persistUpdateTask).toHaveBeenCalledWith("task-1", {
			description:
				"\n\n## Clarifications (interview)\n\n**What happens with an empty file?**\n\nRefuse it\n",
		});
		expect(startTask).not.toHaveBeenCalled();
	});

	it("says when the answers could not be saved, and keeps the dialog open", async () => {
		persistUpdateTask.mockResolvedValue(false);
		const onOpenChange = vi.fn();
		render(
			<SpecInterviewDialog task={makeTask()} open onOpenChange={onOpenChange} />,
		);
		const [first] = await screen.findAllByPlaceholderText(
			"Your answer (leave empty to skip this question)",
		);
		fireEvent.change(first, { target: { value: "Refuse it" } });

		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Add and start" }));
		});

		expect(toast).toHaveBeenCalledWith({
			title: "Failed to save clarifications",
			variant: "destructive",
		});
		expect(onOpenChange).not.toHaveBeenCalled();
		expect(startTask).not.toHaveBeenCalled();
		expect(screen.getByRole("button", { name: "Add to spec" })).toBeEnabled();
	});

	it("shows the backend's reason, or a generic one, and tries again", async () => {
		generate
			.mockResolvedValueOnce({ success: false, error: "No credentials" })
			.mockResolvedValueOnce({ success: true, data: [] })
			.mockRejectedValueOnce(new Error("spawn failed"))
			.mockRejectedValueOnce("plain failure");
		render(<SpecInterviewDialog task={makeTask()} open onOpenChange={vi.fn()} />);

		expect(await screen.findByText("No credentials")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(
			await screen.findByText(/Could not generate questions/),
		).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByText("spawn failed")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Retry" }));
		expect(await screen.findByText("plain failure")).toBeInTheDocument();
	});

	it("ignores questions or a failure that arrive after the dialog closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		let fail: (reason: unknown) => void = () => undefined;
		generate
			.mockImplementationOnce(
				() =>
					new Promise((resolve) => {
						answer = resolve;
					}),
			)
			.mockImplementationOnce(
				() =>
					new Promise((_, reject) => {
						fail = reject;
					}),
			);
		const task = makeTask();
		const { rerender } = render(
			<SpecInterviewDialog task={task} open onOpenChange={vi.fn()} />,
		);
		expect(screen.getByText(/Analyzing the spec/)).toBeInTheDocument();

		rerender(<SpecInterviewDialog task={task} open={false} onOpenChange={vi.fn()} />);
		await act(async () => {
			answer({ success: true, data: QUESTIONS });
		});

		rerender(<SpecInterviewDialog task={task} open onOpenChange={vi.fn()} />);
		await waitFor(() => expect(generate).toHaveBeenCalledTimes(2));
		rerender(<SpecInterviewDialog task={task} open={false} onOpenChange={vi.fn()} />);
		await act(async () => {
			fail(new Error("too late"));
		});

		rerender(<SpecInterviewDialog task={task} open onOpenChange={vi.fn()} />);
		expect(
			await screen.findByText("1. What happens with an empty file?"),
		).toBeInTheDocument();
		expect(screen.queryByText("too late")).not.toBeInTheDocument();
	});
});
