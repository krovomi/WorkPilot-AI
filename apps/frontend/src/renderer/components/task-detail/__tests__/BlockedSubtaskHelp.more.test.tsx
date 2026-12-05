/** @vitest-environment jsdom */
/**
 * BlockedSubtaskHelp, the rest of its answers: a failed subtask, the loop's
 * own manual check, a subtask with no reason, the person's last reply, the
 * skip answer, a cancelled reply, refusals with an unknown code or none, and
 * the note left under a subtask the person resolved.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Subtask } from "../../../../shared/types";

const h = vi.hoisted(() => ({ toast: vi.fn(), unblock: vi.fn() }));

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) => (options ? `${key}:${JSON.stringify(options)}` : key),
	}),
}));
vi.mock("../../../hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock("../../../stores/subtask-unblock-actions", () => ({ unblockSubtask: h.unblock }));

import { BlockedSubtaskHelp, HumanResolutionNote } from "../BlockedSubtaskHelp";

function subtask(over: Partial<Subtask> = {}): Subtask {
	return { id: "s1", title: "Check", description: "", status: "blocked", files: [], ...over } as Subtask;
}

beforeEach(() => {
	h.toast.mockReset();
	h.unblock.mockReset();
	h.unblock.mockResolvedValue({ success: true, restarted: true });
});
afterEach(cleanup);

describe("BlockedSubtaskHelp", () => {
	it("speaks of a failure as a failure", () => {
		render(<BlockedSubtaskHelp taskId="t1" subtask={subtask({ status: "failed", blockedKind: "needs_human" })} />);
		expect(screen.getByText("tasks:subtasks.unblock.title.failed")).toBeInTheDocument();
		expect(screen.getByText("tasks:subtasks.unblock.hint.failed")).toBeInTheDocument();
		expect(screen.getByText("tasks:subtasks.unblock.noReason")).toBeInTheDocument();
	});

	it("gives the loop's manual check its reason in the app's language", () => {
		render(
			<BlockedSubtaskHelp
				taskId="t1"
				subtask={subtask({ blockedKind: "manual_verification", blockedReason: "Manual verification required" })}
			/>,
		);
		expect(
			screen.getByText('tasks:subtasks.unblock.why:{"reason":"tasks:subtasks.unblock.manualReason"}'),
		).toBeInTheDocument();
	});

	it("treats a block of no kind as the agent's, and recalls the person's last reply", () => {
		render(<BlockedSubtaskHelp taskId="t1" subtask={subtask({ humanReply: "Use port 8080" })} />);
		expect(screen.getByText("tasks:subtasks.unblock.title.agent")).toBeInTheDocument();
		expect(screen.getByText('tasks:subtasks.unblock.lastReply:{"reply":"Use port 8080"}')).toBeInTheDocument();
	});

	it("skips the subtask and says the build restarted", async () => {
		render(<BlockedSubtaskHelp taskId="t1" subtask={subtask()} />);
		fireEvent.click(screen.getByText("tasks:subtasks.unblock.actions.skip"));
		await waitFor(() =>
			expect(h.toast).toHaveBeenCalledWith({
				title: "tasks:subtasks.unblock.done.skip",
				description: "tasks:subtasks.unblock.restarted",
				duration: 4000,
			}),
		);
		expect(h.unblock).toHaveBeenCalledWith("t1", "s1", "skip", undefined);
	});

	it("cancels a reply and forgets what was typed", () => {
		render(<BlockedSubtaskHelp taskId="t1" subtask={subtask()} />);
		fireEvent.click(screen.getByText("tasks:subtasks.unblock.actions.answer"));
		fireEvent.change(screen.getByLabelText("tasks:subtasks.unblock.replyLabel"), { target: { value: "Done" } });
		fireEvent.click(screen.getByText("tasks:subtasks.unblock.cancel"));
		expect(screen.queryByLabelText("tasks:subtasks.unblock.replyLabel")).toBeNull();
		fireEvent.click(screen.getByText("tasks:subtasks.unblock.actions.answer"));
		expect(screen.getByLabelText("tasks:subtasks.unblock.replyLabel")).toHaveValue("");
	});

	it.each([
		["the main process's own words for a code it has no translation for", "disk is read-only", "disk is read-only"],
		["a generic message when there is no code", undefined, "tasks:subtasks.unblock.errors.generic"],
	])("shows %s", async (_label, error, description) => {
		h.unblock.mockResolvedValue({ success: false, error });
		render(<BlockedSubtaskHelp taskId="t1" subtask={subtask()} />);
		fireEvent.click(screen.getByText("tasks:subtasks.unblock.actions.retry"));
		await waitFor(() =>
			expect(h.toast).toHaveBeenCalledWith(
				expect.objectContaining({ title: "tasks:subtasks.unblock.errorTitle", description, variant: "destructive" }),
			),
		);
		expect(screen.getByText("tasks:subtasks.unblock.actions.retry").closest("button")).toBeEnabled();
	});
});

describe("HumanResolutionNote", () => {
	it("says how the person resolved the subtask, and nothing when they did not", () => {
		const view = render(<HumanResolutionNote subtask={subtask({ humanResolution: { action: "skip" } as never })} />);
		expect(screen.getByText("tasks:subtasks.unblock.resolved.skip")).toBeInTheDocument();
		view.rerender(<HumanResolutionNote subtask={subtask()} />);
		expect(view.container).toBeEmptyDOMElement();
	});
});
