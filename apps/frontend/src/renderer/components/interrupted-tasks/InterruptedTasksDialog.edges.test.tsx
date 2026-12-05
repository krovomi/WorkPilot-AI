/** Interrupted builds dialog: how long ago, ticking one by one, a busy answer, the toast's details. */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installRendererApi, type RendererApi } from "../../../__tests__/helpers/renderer-api";
import type { InterruptedTask } from "../../../shared/types/interrupted-tasks";
import { formatAppDateTime } from "../../lib/date-format";
import { useInterruptedTasksStore } from "../../stores/interrupted-tasks-store";
import { useProjectStore } from "../../stores/project-store";
import { Toaster } from "../ui/toaster";
import { InterruptedTasksDialog } from "./InterruptedTasksDialog";

const item = (overrides: Partial<InterruptedTask> = {}): InterruptedTask => ({
	taskId: "t1",
	projectId: "p1",
	projectName: "Invoices",
	title: "Export invoices to CSV",
	origin: "app_exit",
	interruptedAt: new Date(Date.now() - 14 * 60_000).toISOString(),
	phase: "coding",
	subtasksDone: 3,
	subtasksTotal: 7,
	nextSubtask: "Add GET /invoices/export",
	provider: "claude",
	model: "sonnet",
	blocker: null,
	selectedByDefault: true,
	...overrides,
});

let api: RendererApi;
const resolveInterruptedTasks = vi.fn();

function show(tasks: InterruptedTask[]) {
	useInterruptedTasksStore.setState({ offer: tasks, autoResumed: null });
	return render(
		<>
			<InterruptedTasksDialog />
			<Toaster />
		</>,
	);
}

beforeEach(() => {
	resolveInterruptedTasks.mockReset();
	resolveInterruptedTasks.mockImplementation(async (ids: string[]) => ({
		resumed: ids,
		waiting: [],
		failed: [],
	}));
	api = installRendererApi({ resolveInterruptedTasks, saveSettings: vi.fn(async () => ({ success: true })) });
	useProjectStore.setState({ projects: [] });
	useInterruptedTasksStore.setState({ offer: null, autoResumed: null });
});
afterEach(() => api.restore());

describe("InterruptedTasksDialog, when and how", () => {
	it("says just now, hours ago, the date after a day, and nothing for a missing or unreadable time", () => {
		const old = new Date(Date.now() - 3 * 24 * 60 * 60_000);
		show([
			item({ taskId: "a", title: "A", interruptedAt: new Date().toISOString() }),
			item({ taskId: "b", title: "B", origin: "crash", interruptedAt: new Date(Date.now() - 3 * 60 * 60_000).toISOString() }),
			item({ taskId: "c", title: "C", interruptedAt: old.toISOString() }),
			item({ taskId: "d", title: "D", origin: "crash", interruptedAt: null as never }),
			item({ taskId: "e", title: "E", interruptedAt: "not a date" }),
		]);
		expect(screen.getByText("App closed · just now")).toBeInTheDocument();
		expect(screen.getByText("Unexpected stop · 3 h ago")).toBeInTheDocument();
		expect(screen.getByText(`App closed · ${formatAppDateTime(old)}`)).toBeInTheDocument();
		expect(screen.getByText("Unexpected stop")).toBeInTheDocument();
		expect(screen.getByText("App closed")).toBeInTheDocument();
	});

	it("ticks and unticks one build, and « Select none » empties the list", async () => {
		show([item(), item({ taskId: "t2", title: "Second" })]);
		expect(screen.getByText("2 of 2 selected")).toBeInTheDocument();
		await userEvent.click(screen.getByText("Second"));
		expect(screen.getByText("1 of 2 selected")).toBeInTheDocument();
		await userEvent.click(screen.getByText("Second"));
		expect(screen.getByText("2 of 2 selected")).toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: "Select none" }));
		expect(screen.getByText("0 of 2 selected")).toBeInTheDocument();
		expect(screen.getByTestId("interrupted-resume")).toBeDisabled();
	});

	it("opens the accounts settings from an expired Claude sign-in, without ticking the row", async () => {
		const opened = vi.fn();
		globalThis.addEventListener("open-app-settings", opened);
		show([item({ blocker: "claude_auth", selectedByDefault: false })]);
		await userEvent.click(screen.getByRole("button", { name: "Sign in again" }));
		globalThis.removeEventListener("open-app-settings", opened);
		expect(opened).toHaveBeenCalledTimes(1);
		expect((opened.mock.calls[0][0] as CustomEvent).detail).toBe("accounts");
		expect(screen.getByText("0 of 1 selected")).toBeInTheDocument();
	});

	it("answers once while the first answer is still running", async () => {
		let finish: (value: unknown) => void = () => undefined;
		resolveInterruptedTasks.mockImplementation(
			() => new Promise((resolve) => {
				finish = resolve;
			}),
		);
		show([item()]);
		const resume = screen.getByTestId("interrupted-resume");
		fireEvent.click(resume);
		// The dialog's own close (Escape) during the run is ignored.
		fireEvent.keyDown(screen.getByTestId("interrupted-tasks-dialog"), { key: "Escape" });
		expect(resolveInterruptedTasks).toHaveBeenCalledTimes(1);
		await act(async () => finish({ resumed: ["t1"], waiting: [], failed: [] }));
		await waitFor(() => expect(useInterruptedTasksStore.getState().offer).toBeNull());
	});

	it("says in the toast which builds wait for a slot and which failed", async () => {
		resolveInterruptedTasks.mockResolvedValue({ resumed: ["t1"], waiting: ["t2"], failed: ["t3"] });
		show([item(), item({ taskId: "t2", title: "Second" }), item({ taskId: "t3", title: "Third" })]);
		await userEvent.click(screen.getByTestId("interrupted-resume"));
		expect(await screen.findByText("1 task resumed")).toBeInTheDocument();
		expect(
			screen.getByText("1 waits for a free slot in “In progress”. 1 could not restart: open its card."),
		).toBeInTheDocument();
	});
});
