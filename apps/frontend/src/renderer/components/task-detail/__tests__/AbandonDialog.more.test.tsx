/** @vitest-environment jsdom */
/** Abandoning several tasks at once, the note, the fields reset on reopening, the wait. */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Task } from "../../../../shared/types";
import { useTaskStore } from "../../../stores/task-store";
import { AbandonDialog } from "../AbandonDialog";

afterEach(cleanup);

const TWO = [
	{ id: "t1", title: "One" },
	{ id: "t2", title: "Two" },
];

function dialog(open: boolean, isAbandoning = false, onAbandon = vi.fn()) {
	return (
		<AbandonDialog
			open={open}
			tasks={TWO}
			isAbandoning={isAbandoning}
			onOpenChange={vi.fn()}
			onAbandon={onAbandon}
		/>
	);
}

describe("AbandonDialog, several tasks", () => {
	it("counts the tasks and sends the note typed", () => {
		useTaskStore.setState({ tasks: [] as unknown as Task[] });
		const onAbandon = vi.fn();
		render(dialog(true, false, onAbandon));
		expect(screen.getByText("Abandon 2 tasks")).toBeInTheDocument();
		fireEvent.change(screen.getByRole("textbox", { name: "Note" }), {
			target: { value: "Out of scope" },
		});
		fireEvent.click(screen.getByRole("button", { name: "Abandon" }));
		expect(onAbandon).toHaveBeenCalledWith({ reason: "Out of scope", resolution: "wont_do" });
	});

	it("empties the note when the dialog opens again", () => {
		const { rerender } = render(dialog(true));
		fireEvent.change(screen.getByRole("textbox", { name: "Note" }), { target: { value: "x" } });
		rerender(dialog(false));
		rerender(dialog(true));
		expect(screen.getByRole("textbox", { name: "Note" })).toHaveValue("");
	});

	it("shows the wait and locks the fields while abandoning", () => {
		render(dialog(true, true));
		expect(screen.getByRole("button", { name: /Abandoning/ })).toBeDisabled();
		expect(screen.getByRole("textbox", { name: "Note" })).toBeDisabled();
	});
});
