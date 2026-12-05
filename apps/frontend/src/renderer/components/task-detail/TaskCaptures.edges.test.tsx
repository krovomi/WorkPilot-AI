/**
 * @vitest-environment jsdom
 *
 * The Captures tab at its edges: a missing or unreadable side, the zoom, the
 * per-task choice, withdraw and open the PR, and an update that throws, comes
 * back after the tab closed, or has no bridge to call.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../shared/i18n";
import i18n from "../../../shared/i18n";
import type { Task, TaskCapturesSummary } from "../../../shared/types";
import { clearCaptureImageCache } from "../task-captures/useCaptureImage";
import { TaskCaptures } from "./TaskCaptures";

vi.mock("./TaskVisualProof", () => ({
	TaskVisualProof: () => <div data-testid="visual-proof" />,
}));
const persist = vi.fn(async () => true);
vi.mock("../../stores/task-store", () => ({
	persistUpdateTask: (...args: unknown[]) => persist(...(args as [])),
}));

const summary = (patch: Partial<TaskCapturesSummary> = {}): TaskCapturesSummary => ({
	needed: true,
	reason: "ui-files",
	decidedBy: "default",
	uiFiles: ["src/Orders.tsx"],
	publish: "review",
	generatedAt: "2026-11-28T16:00:00+00:00",
	items: [
		{
			key: "web|orders|fr",
			label: "Orders",
			platform: "web",
			variant: "",
			route: "/orders",
			locale: "fr",
			before: { available: true, status: "clean", kinds: [], passes: ["page"], replaced: 0, file: "captures/published/base/a.png" },
			after: {
				available: true,
				status: "pseudonymized",
				kinds: ["email"],
				passes: ["page"],
				replaced: 2,
				file: "captures/published/task/a.png",
			},
			publishable: true,
		},
	],
	publishable: 1,
	withheld: 0,
	approved: false,
	...patch,
});

const task = (captures?: TaskCapturesSummary, metadata: Task["metadata"] = {}): Task => ({
	id: "task-1",
	specId: "001-orders",
	projectId: "p1",
	title: "Orders page",
	description: "",
	status: "human_review",
	subtasks: [],
	logs: [],
	createdAt: new Date(),
	updatedAt: new Date(),
	metadata,
	captures,
});

const api = {
	getTaskCaptures: vi.fn(),
	getTaskCaptureImage: vi.fn(),
	runTaskCapturesAction: vi.fn(),
	openExternal: vi.fn(),
};
Object.defineProperty(window, "electronAPI", { value: api, writable: true });

beforeEach(async () => {
	await i18n.changeLanguage("en");
	clearCaptureImageCache();
	for (const fn of Object.values(api)) fn.mockReset();
	persist.mockClear();
	api.getTaskCaptures.mockResolvedValue({ success: false, error: "Task not found" });
	api.getTaskCaptureImage.mockResolvedValue({ success: true, data: { base64: "AAAA", mimeType: "image/png" } });
});

beforeAll(() => {
	// Radix Select reads pointer capture, which jsdom does not have.
	Object.assign(HTMLElement.prototype, {
		hasPointerCapture: () => false,
		releasePointerCapture: () => undefined,
	});
});

const withSides = (
	before: TaskCapturesSummary["items"][number]["before"],
	after: Partial<TaskCapturesSummary["items"][number]["after"]> = {},
) => {
	const base = summary();
	return summary({ items: [{ ...base.items[0], before, after: { ...base.items[0].after, ...after } }] });
};

describe("TaskCaptures, each side", () => {
	it("says why a side has no image: no before, a copy held back, a copy that cannot be read", async () => {
		render(<TaskCaptures task={task(withSides(undefined, { available: false, status: "withheld" }))} />);
		expect(screen.getByText(/No « before »/)).toBeInTheDocument();
		expect(screen.getByText("Held back: too much personal data, or a check failed")).toBeInTheDocument();
	});

	it("says when an available copy could not be loaded", async () => {
		api.getTaskCaptureImage.mockResolvedValue({ success: false, error: "gone" });
		render(<TaskCaptures task={task(withSides(undefined))} />);
		expect(await screen.findByText("This copy could not be read.")).toBeInTheDocument();
	});

	it("enlarges a side in a dialog and closes it", async () => {
		render(<TaskCaptures task={task(summary())} />);
		fireEvent.click(await screen.findByRole("button", { name: "Enlarge Orders · After" }));
		const dialog = await screen.findByRole("dialog");
		expect(dialog).toHaveTextContent("Orders · After");
		fireEvent.keyDown(dialog, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
	});
});

describe("TaskCaptures, choice and actions", () => {
	it("saves the task's own choice, and clears it back to the project's", async () => {
		render(<TaskCaptures task={task(summary(), { captures: "never" })} />);
		const trigger = screen.getByRole("combobox", { name: "For this task" });
		expect(trigger).toHaveTextContent("Never take captures");
		trigger.focus();
		fireEvent.keyDown(trigger, { key: "ArrowDown" });
		fireEvent.click(await screen.findByRole("option", { name: "Always take captures" }));
		expect(persist).toHaveBeenLastCalledWith("task-1", { metadata: { captures: "always" } });

		trigger.focus();
		fireEvent.keyDown(trigger, { key: "ArrowDown" });
		fireEvent.click(await screen.findByRole("option", { name: "Follow the project" }));
		expect(persist).toHaveBeenLastCalledWith("task-1", { metadata: { captures: undefined } });
	});

	it("withdraws published captures and opens the PR", async () => {
		const published = summary({ approved: true, sync: { prUrl: "https://forge.test/pr/7" } as never });
		api.getTaskCaptures.mockResolvedValue({ success: true, data: published });
		api.runTaskCapturesAction.mockResolvedValue({ success: true, data: { noPr: false } });
		render(<TaskCaptures task={task(published)} />);
		fireEvent.click(screen.getByRole("button", { name: /Withdraw from the PR/ }));
		await waitFor(() => expect(api.runTaskCapturesAction).toHaveBeenCalledWith("task-1", "withdraw"));
		fireEvent.click(screen.getByRole("button", { name: /Open the PR/ }));
		expect(api.openExternal).toHaveBeenCalledWith("https://forge.test/pr/7");
	});

	it("shows a failed update when the call throws, and an unknown refusal", async () => {
		api.runTaskCapturesAction.mockRejectedValueOnce(new Error("bridge gone"));
		render(<TaskCaptures task={task(summary({ publish: "auto" }))} />);
		fireEvent.click(screen.getByRole("button", { name: /Update the PR/ }));
		expect(await screen.findByRole("alert")).toHaveTextContent("The update failed.");
		api.runTaskCapturesAction.mockResolvedValueOnce({ success: false });
		fireEvent.click(screen.getByRole("button", { name: /Update the PR/ }));
		await waitFor(() => expect(api.runTaskCapturesAction).toHaveBeenCalledTimes(2));
		expect(await screen.findByRole("alert")).toHaveTextContent("The update failed.");
	});

	it("drops an answer that comes back after the tab closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		let fail: (error: unknown) => void = () => undefined;
		api.runTaskCapturesAction
			.mockImplementationOnce(() => new Promise((resolve) => { answer = resolve; }))
			.mockImplementationOnce(() => new Promise((_resolve, reject) => { fail = reject; }));
		const first = render(<TaskCaptures task={task(summary({ publish: "auto" }))} />);
		fireEvent.click(screen.getByRole("button", { name: /Update the PR/ }));
		first.unmount();
		await act(async () => answer({ success: true, data: { noPr: true } }));

		const second = render(<TaskCaptures task={task(summary({ publish: "auto" }))} />);
		fireEvent.click(screen.getByRole("button", { name: /Update the PR/ }));
		second.unmount();
		await act(async () => fail(new Error("late")));
		expect(api.runTaskCapturesAction).toHaveBeenCalledTimes(2);
	});

	it("keeps the board's copy when reading the captures fails, and does nothing without a bridge", async () => {
		api.getTaskCaptures.mockRejectedValue(new Error("no backend"));
		const { unmount } = render(<TaskCaptures task={task(summary({ publish: "auto" }))} />);
		await waitFor(() => expect(api.getTaskCaptures).toHaveBeenCalled());
		expect(screen.getByText("Orders")).toBeInTheDocument();
		unmount();

		const saved = { getTaskCaptures: api.getTaskCaptures, runTaskCapturesAction: api.runTaskCapturesAction };
		Object.assign(api, { getTaskCaptures: undefined, runTaskCapturesAction: undefined });
		try {
			render(<TaskCaptures task={task(summary({ publish: "auto" }))} />);
			fireEvent.click(screen.getByRole("button", { name: /Update the PR/ }));
			expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		} finally {
			Object.assign(api, saved);
		}
	});
});
