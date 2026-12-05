/** @vitest-environment jsdom */
/**
 * TaskCaptures, the rest of the tab: the per-task choice, a screen without a
 * « before », a copy not taken or not readable, the zoomed view, what the PR
 * says about its last update, a withdraw, the PR link, a reply that comes after
 * the tab is closed, and an app without the captures bridge.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Task, TaskCaptureItem, TaskCapturesSummary } from "../../../../shared/types";
import { clearCaptureImageCache } from "../../task-captures/useCaptureImage";
import { pick, selects } from "../../settings/__tests__/select-stub";

vi.mock("../../ui/select", () => import("../../settings/__tests__/select-stub"));
vi.mock("../TaskVisualProof", () => ({ TaskVisualProof: () => <div data-testid="visual-proof" /> }));
const persist = vi.hoisted(() => vi.fn(async () => true));
vi.mock("../../../stores/task-store", () => ({ persistUpdateTask: persist }));

import { TaskCaptures } from "../TaskCaptures";

function item(over: Partial<TaskCaptureItem> = {}): TaskCaptureItem {
	return {
		key: "web|home",
		label: "",
		platform: "web",
		variant: "",
		route: "",
		locale: "en",
		before: undefined,
		after: { available: true, status: "clean", kinds: [], passes: [], replaced: 0, file: "captures/task/home.png" },
		publishable: true,
		...over,
	} as TaskCaptureItem;
}

function summary(over: Partial<TaskCapturesSummary> = {}): TaskCapturesSummary {
	return {
		needed: true,
		reason: "ui-files",
		decidedBy: "default",
		uiFiles: [],
		publish: "review",
		generatedAt: "2026-11-28T16:00:00+00:00",
		items: [item()],
		publishable: 1,
		withheld: 0,
		approved: false,
		...over,
	} as TaskCapturesSummary;
}

function task(captures?: TaskCapturesSummary, extra: Partial<Task> = {}): Task {
	return { id: "task-1", specId: "001", projectId: "p1", title: "T", status: "human_review", metadata: {}, captures, ...extra } as Task;
}

const api = {
	getTaskCaptures: vi.fn(),
	getTaskCaptureImage: vi.fn(),
	runTaskCapturesAction: vi.fn(),
	openExternal: vi.fn(),
};
const original = globalThis.electronAPI;

beforeEach(() => {
	clearCaptureImageCache();
	for (const fn of Object.values(api)) fn.mockReset();
	persist.mockClear();
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
	api.getTaskCaptures.mockResolvedValue({ success: false });
	api.getTaskCaptureImage.mockResolvedValue({ success: true, data: { base64: "AAAA", mimeType: "image/png" } });
});
afterEach(() => {
	cleanup();
	(globalThis as { electronAPI?: unknown }).electronAPI = original;
});

describe("TaskCaptures", () => {
	it("saves the task's choice, and forgets it to follow the project", () => {
		const { container } = render(<TaskCaptures task={task(undefined, { metadata: { captures: "never" } })} />);
		const [picker] = selects(container);
		expect(picker).toHaveAttribute("data-value", "never");
		pick(picker, "always");
		expect(persist).toHaveBeenLastCalledWith("task-1", { metadata: { captures: "always" } });
		pick(picker, "project");
		expect(persist).toHaveBeenLastCalledWith("task-1", { metadata: { captures: undefined } });
	});

	it.each([
		["planned but not taken", { needed: true, items: [] }, /planned for this task/],
		["turned off", { needed: false, reason: "turned-off", items: [] }, /turned off for this task/],
		["skipped for a reason it has no words for", { needed: false, reason: "" as never, items: [] }, /changes no screen/],
		["with no answer at all", null, /no captures yet/],
	])("explains a task without captures: %s", (_label, over, text) => {
		render(<TaskCaptures task={task(over === null ? undefined : summary(over as Partial<TaskCapturesSummary>))} />);
		expect(screen.getByText(text)).toBeInTheDocument();
		expect(screen.getByTestId("visual-proof")).toBeInTheDocument();
	});

	it("names a screen by its route, says there is no « before », and enlarges the « after »", async () => {
		render(<TaskCaptures task={task(summary({ items: [item({ route: "/home", variant: "mobile", publishable: false })] }))} />);
		expect(screen.getByText("/home")).toBeInTheDocument();
		expect(screen.getByText("Phone view")).toBeInTheDocument();
		expect(screen.getByText("Stays on the task")).toBeInTheDocument();
		expect(screen.getByText(/No « before »/)).toBeInTheDocument();
		fireEvent.click(await screen.findByRole("button", { name: "Enlarge /home · After" }));
		const dialog = await screen.findByRole("dialog");
		expect(within(dialog).getByRole("img", { name: "/home · After" })).toBeInTheDocument();
		fireEvent.keyDown(dialog, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});

	it("calls an unnamed screen a screen, and says why a copy is missing or unreadable", async () => {
		api.getTaskCaptureImage.mockResolvedValue({ success: false, error: "gone" });
		render(
			<TaskCaptures
				task={task(
					summary({
						items: [
							item({
								platform: "tv" as never,
								before: { available: false, status: "withheld", kinds: [], passes: [], replaced: 0, file: "" },
							}),
						],
					}),
				)}
			/>,
		);
		expect(screen.getByText("Screen")).toBeInTheDocument();
		expect(screen.getByText("tv")).toBeInTheDocument();
		expect(screen.getByText(/Held back: too much personal data/)).toBeInTheDocument();
		expect(await screen.findByText("This copy could not be read.")).toBeInTheDocument();
	});

	it("counts the fakes of both sides, by kind", () => {
		render(
			<TaskCaptures
				task={task(
					summary({
						items: [
							item({
								key: "",
								before: { available: true, status: "pseudonymized", kinds: ["phone"], passes: [], replaced: 1, file: "b.png" },
								after: { available: true, status: "pseudonymized", kinds: ["email", "phone"], passes: [], file: "a.png" } as never,
							}),
						],
					}),
				)}
			/>,
		);
		expect(screen.getByText("1 value replaced by a fake (email, phone).")).toBeInTheDocument();
	});

	it("says what held screens back and how the last update of the PR went", () => {
		render(
			<TaskCaptures
				task={task(
					summary({
						withheld: 2,
						sync: { reason: "push-refused", syncedAt: "2026-11-28T17:00:00Z", prUrl: "" } as never,
					}),
					{ prUrl: "https://forge/pr/9" },
				)}
			/>,
		);
		expect(screen.getByText("2 screens stay on the task: their copies could not be checked.")).toBeInTheDocument();
		expect(screen.getByText(/could not be pushed/)).toBeInTheDocument();
		expect(screen.getByText(/^PR updated /)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Open the PR" }));
		expect(api.openExternal).toHaveBeenCalledWith("https://forge/pr/9");
	});

	it("falls back to a general reason for a failed update it has no words for, and reads the PR from the task's metadata", () => {
		render(
			<TaskCaptures
				task={task(summary({ sync: { reason: "brand-new" } as never }), { metadata: { prUrl: "https://forge/pr/3" } })}
			/>,
		);
		expect(screen.getByText("The last update of the PR failed.")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Open the PR" }));
		expect(api.openExternal).toHaveBeenCalledWith("https://forge/pr/3");
	});

	it("offers no action when the project never publishes captures", () => {
		render(<TaskCaptures task={task(summary({ publish: "never" }))} />);
		expect(screen.queryByRole("button", { name: "Update the PR" })).toBeNull();
		expect(screen.queryByRole("button", { name: "Open the PR" })).toBeNull();
	});

	it("withdraws published captures, and says when it could not, or when the forge fails", async () => {
		api.runTaskCapturesAction
			.mockResolvedValueOnce({ success: true, data: { captures: summary({ approved: false }), noPr: false } })
			.mockResolvedValueOnce({ success: false })
			.mockRejectedValueOnce(new Error("pipe closed"));
		render(<TaskCaptures task={task(summary({ approved: true }))} />);
		fireEvent.click(screen.getByRole("button", { name: "Withdraw from the PR" }));
		expect(await screen.findByText("Withdrawn: the PR no longer shows them.")).toBeInTheDocument();
		expect(api.runTaskCapturesAction).toHaveBeenCalledWith("task-1", "withdraw");
		fireEvent.click(screen.getByRole("button", { name: "Update the PR" }));
		expect(await screen.findByRole("alert")).toHaveTextContent("The update failed.");
		fireEvent.click(screen.getByRole("button", { name: "Update the PR" }));
		await waitFor(() => expect(api.runTaskCapturesAction).toHaveBeenCalledTimes(3));
		expect(await screen.findByRole("alert")).toHaveTextContent("The update failed.");
		expect(screen.getByRole("button", { name: "Update the PR" })).toBeEnabled();
	});

	it.each([
		["an answer", (finish: (v: unknown) => void, _fail: (e: unknown) => void) => finish({ success: true, data: { noPr: true } })],
		["a failure", (_finish: (v: unknown) => void, fail: (e: unknown) => void) => fail(new Error("closed"))],
	])("ignores %s that comes after the tab is closed", async (_label, settle) => {
		let finish: (v: unknown) => void = () => undefined;
		let fail: (e: unknown) => void = () => undefined;
		api.runTaskCapturesAction.mockReturnValue(
			new Promise((resolve, reject) => {
				finish = resolve;
				fail = reject;
			}),
		);
		const view = render(<TaskCaptures task={task(summary())} />);
		fireEvent.click(screen.getByRole("button", { name: "Update the PR" }));
		view.unmount();
		await act(async () => settle(finish, fail));
		expect(api.runTaskCapturesAction).toHaveBeenCalledTimes(1);
	});

	it("shows the board's copy and does nothing more in an app without the captures bridge", () => {
		(globalThis as { electronAPI?: unknown }).electronAPI = { getTaskCaptureImage: api.getTaskCaptureImage };
		render(<TaskCaptures task={task(summary({ publish: "auto" }))} />);
		fireEvent.click(screen.getByRole("button", { name: "Update the PR" }));
		expect(screen.queryByRole("status")).toBeNull();
		expect(screen.queryByRole("alert")).toBeNull();
	});

	it("keeps the board's copy when the files cannot be read, and drops it when they say there is none", async () => {
		api.getTaskCaptures.mockRejectedValueOnce(new Error("ipc closed"));
		const first = render(<TaskCaptures task={task(summary())} />);
		await waitFor(() => expect(api.getTaskCaptures).toHaveBeenCalledTimes(1));
		expect(screen.getByTestId("captures-state")).toBeInTheDocument();
		first.unmount();
		api.getTaskCaptures.mockResolvedValueOnce({ success: true });
		render(<TaskCaptures task={task(summary())} />);
		expect(await screen.findByText(/no captures yet/)).toBeInTheDocument();
	});

	it("ignores the files' answer when the tab is closed first", async () => {
		let answer: (v: unknown) => void = () => undefined;
		api.getTaskCaptures.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		const view = render(<TaskCaptures task={task(summary())} />);
		view.unmount();
		await act(async () => answer({ success: true, data: null }));
		expect(api.getTaskCaptures).toHaveBeenCalledWith("task-1");
	});
});
