/** @vitest-environment jsdom */
/**
 * TaskSteeringPanel, the rest: the queue read again every ten seconds, a queue
 * that cannot be read or comes back empty, a message delivered to a session
 * with no subtask or no number, one waiting for the next session, a refusal
 * with a code it has no words for, and a send that answers with no queue.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Task } from "../../../../shared/types";
import type { SteeringMessage } from "../../../../shared/types/steering";
import { TaskSteeringPanel } from "../TaskSteeringPanel";

const task = {
	id: "task-1",
	subtasks: [{ id: "subtask-2", title: "", status: "pending" }],
} as unknown as Task;

function message(over: Partial<SteeringMessage>): SteeringMessage {
	return {
		id: "m",
		text: "Hello",
		createdAt: "2026-11-06T10:00:00+00:00",
		source: "desktop",
		targetSubtaskId: null,
		deliveredAt: null,
		deliveredSession: null,
		deliveredSubtaskId: null,
		...over,
	};
}

const api = { listTaskSteering: vi.fn(), sendTaskSteering: vi.fn() };
const original = globalThis.electronAPI;

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
	api.listTaskSteering.mockResolvedValue({ success: false });
});
afterEach(() => {
	cleanup();
	vi.useRealTimers();
	(globalThis as { electronAPI?: unknown }).electronAPI = original;
});

describe("TaskSteeringPanel", () => {
	it("reads the queue again every ten seconds, and keeps what it has when it cannot", async () => {
		vi.useFakeTimers();
		api.listTaskSteering
			.mockResolvedValueOnce({ success: true, data: [message({ text: "Use the cache" })] })
			.mockResolvedValueOnce({ success: false })
			.mockResolvedValueOnce({ success: true });
		const view = render(<TaskSteeringPanel task={task} />);
		await act(async () => undefined);
		expect(screen.getByText("Use the cache")).toBeInTheDocument();
		expect(screen.getByText("Waiting for the next session")).toBeInTheDocument();
		await act(async () => vi.advanceTimersByTimeAsync(10_000));
		expect(screen.getByText("Use the cache")).toBeInTheDocument();
		await act(async () => vi.advanceTimersByTimeAsync(10_000));
		expect(screen.queryByText("Use the cache")).toBeNull();
		expect(api.listTaskSteering).toHaveBeenCalledTimes(3);
		view.unmount();
		await act(async () => vi.advanceTimersByTimeAsync(30_000));
		expect(api.listTaskSteering).toHaveBeenCalledTimes(3);
	});

	it.each([
		["a session with no subtask", { deliveredSession: 4 }, /^Delivered to session 4 \(/],
		["a session it has no number for", { deliveredSession: null, deliveredSubtaskId: "subtask-2" }, /^Delivered to session \?, subtask-2 \(/],
		["a subtask the task no longer has", { deliveredSession: 2, deliveredSubtaskId: "gone" }, /^Delivered to session 2, gone \(/],
	])("says a message was delivered to %s", async (_label, over, text) => {
		api.listTaskSteering.mockResolvedValue({
			success: true,
			data: [message({ deliveredAt: "2026-11-06T10:05:00+00:00", ...over })],
		});
		render(<TaskSteeringPanel task={task} />);
		expect(await screen.findByText(text)).toBeInTheDocument();
	});

	it("explains a refusal it has no words for, and clears it once a message goes", async () => {
		api.sendTaskSteering.mockResolvedValueOnce({ success: false, error: "brand_new" }).mockResolvedValueOnce({ success: true });
		render(<TaskSteeringPanel task={task} />);
		const box = screen.getByRole("textbox");
		fireEvent.change(box, { target: { value: "Use the cache" } });
		fireEvent.click(screen.getByRole("button", { name: /Send/ }));
		expect(await screen.findByRole("alert")).toHaveTextContent("The message could not be sent.");
		expect(api.sendTaskSteering).toHaveBeenCalledWith("task-1", "Use the cache", null);
		fireEvent.click(screen.getByRole("button", { name: /Send/ }));
		await waitFor(() => expect(screen.queryByRole("alert")).toBeNull());
		expect(box).toHaveValue("");
	});

	it("cannot send an empty message", () => {
		render(<TaskSteeringPanel task={task} />);
		fireEvent.change(screen.getByRole("textbox"), { target: { value: "   " } });
		expect(screen.getByRole("button", { name: /Send/ })).toBeDisabled();
	});
});
