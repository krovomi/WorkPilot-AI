/**
 * The sprint planning view at its edges: every card ticked at once, a card
 * sent back from the sprint, Ctrl+Z, drops that are refused, « Estimate »,
 * Escape, and a planned sprint with nothing in it.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Sprint, Task } from "../../../shared/types";
import { EMPTY_FILTERS } from "../../lib/kanban-filter";
import { useKanbanFilterStore } from "../../stores/kanban-filter-store";
import { useProjectStore } from "../../stores/project-store";
import { useSprintStore } from "../../stores/sprint-store";
import { useSmartEstimationStore } from "../../stores/smart-estimation-store";
import { useTaskStore } from "../../stores/task-store";
import { SprintPlanningDialog } from "./SprintPlanningDialog";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("../../hooks/use-toast", () => ({ toast }));

const ACTIVE: Sprint = {
	id: "sp-0000000a",
	name: "Sprint-01",
	goal: "Checkout ready",
	state: "active",
	createdAt: "t",
	startDate: "2026-11-28",
	endDate: "2026-12-02",
};
const PLANNED: Sprint = { id: "sp-0000000b", name: "Sprint-02", state: "planned", createdAt: "t" };
const CLOSED: Sprint = {
	id: "sp-0000000c",
	name: "Sprint-00",
	state: "closed",
	createdAt: "t",
	closedAt: "2026-11-27",
	report: { done: 2, donePoints: 5, carried: 0, carriedPoints: 0, carriedTo: null },
};

const card = (id: string, status: Task["status"], sprintId?: string, score?: number) =>
	({
		id,
		specId: id,
		title: `Card ${id}`,
		status,
		createdAt: "2026-11-01T00:00:00Z",
		metadata: { sprintId, smartEstimate: score ? { complexityScore: score } : undefined },
	}) as unknown as Task;

const updateTask = vi.fn(async (id: string, updates: { metadata?: object }) => {
	const task = useTaskStore.getState().tasks.find((t) => t.id === id);
	return { success: true, data: { ...task, metadata: { ...task?.metadata, ...updates.metadata } } };
});
const saveSprint = vi.fn(async (_projectId: string, draft: Sprint) => ({
	success: true,
	data: useSprintStore.getState().sprints.map((sprint) => (sprint.id === draft.id ? { ...sprint, ...draft } : sprint)),
}));

function project(role?: "viewer" | "member"): Project {
	return { id: "p1", name: "P", path: "/p", remote: role ? { role } : undefined } as unknown as Project;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-11-28T12:00:00") });
	updateTask.mockClear();
	saveSprint.mockClear();
	toast.mockClear();
	(globalThis as { electronAPI?: unknown }).electronAPI = { updateTask, saveSprint };
	useProjectStore.setState({ projects: [project()], selectedProjectId: "p1" });
	useTaskStore.setState({
		tasks: [
			card("a", "done", ACTIVE.id, 3),
			card("b", "backlog", undefined, 8),
			card("c", "in_progress"),
			card("d", "done"),
		],
	});
	useKanbanFilterStore.setState({ projectId: null, filters: { ...EMPTY_FILTERS } });
	useSprintStore.setState({ projectId: "p1", sprints: [ACTIVE, PLANNED, CLOSED], planningId: null });
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

const openPlanning = () => {
	useSprintStore.setState({ planningId: ACTIVE.id });
	return render(<SprintPlanningDialog />);
};

const transfer = () => {
	const data = new Map<string, string>();
	return {
		setData: (type: string, value: string) => data.set(type, value),
		getData: (type: string) => data.get(type) ?? "",
		get types() {
			return [...data.keys()];
		},
		effectAllowed: "",
		dropEffect: "",
	};
};

describe("SprintPlanningDialog, ticking", () => {
	it("ticks every backlog card at once and unticks them, and a card twice is unticked", async () => {
		vi.useRealTimers();
		const user = userEvent.setup();
		openPlanning();
		const backlog = screen.getByTestId("sprint-planning-backlog");
		const all = within(backlog).getByRole("checkbox", { name: "Select every card shown" });
		await user.click(all);
		expect(within(backlog).getByRole("checkbox", { name: "Card b" })).toBeChecked();
		expect(within(backlog).getByRole("checkbox", { name: "Card c" })).toBeChecked();
		await user.click(all);
		expect(within(backlog).getByRole("checkbox", { name: "Card b" })).not.toBeChecked();

		// The title ticks too.
		await user.click(within(backlog).getByRole("button", { name: "Card b" }));
		expect(within(backlog).getByRole("checkbox", { name: "Card b" })).toBeChecked();
		await user.click(within(backlog).getByRole("button", { name: "Card b" }));
		expect(within(backlog).getByRole("checkbox", { name: "Card b" })).not.toBeChecked();
	});

	it("sends every sprint card back to the backlog in one go", async () => {
		vi.useRealTimers();
		const user = userEvent.setup();
		openPlanning();
		const sprint = screen.getByTestId("sprint-planning-sprint");
		const all = within(sprint).getByRole("checkbox", { name: "Select every card shown" });
		await user.click(all);
		await user.click(all);
		expect(within(sprint).getByRole("checkbox", { name: "Card a" })).not.toBeChecked();
		await user.click(within(sprint).getByRole("checkbox", { name: "Card a" }));
		await user.click(within(sprint).getByRole("checkbox", { name: "Card a" }));
		await user.click(all);
		await user.click(screen.getByRole("button", { name: "Send 1 card back to the backlog" }));
		await waitFor(() => expect(updateTask).toHaveBeenCalledWith("a", { metadata: { sprintId: undefined } }));
		expect(await screen.findByRole("status")).toHaveTextContent("1 card back in the backlog");
	});
});

describe("SprintPlanningDialog, undo and keys", () => {
	it("undoes the last move with Ctrl+Z, but not while typing in the search", async () => {
		vi.useRealTimers();
		const user = userEvent.setup();
		openPlanning();
		const backlog = screen.getByTestId("sprint-planning-backlog");
		const sprint = screen.getByTestId("sprint-planning-sprint");
		const row = within(backlog).getByText("Card b").closest("li") as HTMLElement;
		await user.click(within(row).getByRole("button", { name: "Add to the sprint" }));
		await waitFor(() => expect(within(sprint).getByText("Card b")).toBeInTheDocument());

		fireEvent.keyDown(within(backlog).getByLabelText("Search the backlog"), { key: "z", ctrlKey: true });
		expect(updateTask).toHaveBeenCalledTimes(1);

		fireEvent.keyDown(screen.getByTestId("sprint-planning"), { key: "Z", metaKey: true });
		await waitFor(() => expect(updateTask).toHaveBeenLastCalledWith("b", { metadata: { sprintId: undefined } }));
		await waitFor(() => expect(within(backlog).getByText("Card b")).toBeInTheDocument());
		// The undo itself is not remembered.
		expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
		fireEvent.keyDown(screen.getByTestId("sprint-planning"), { key: "z", ctrlKey: true });
		expect(updateTask).toHaveBeenCalledTimes(2);
	});

	it("moves nothing while a move is still running", async () => {
		vi.useRealTimers();
		const user = userEvent.setup();
		openPlanning();
		const backlog = screen.getByTestId("sprint-planning-backlog");
		const row = within(backlog).getByText("Card b").closest("li") as HTMLElement;
		await user.click(within(row).getByRole("button", { name: "Add to the sprint" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());

		let finish: (value: unknown) => void = () => undefined;
		updateTask.mockImplementationOnce(
			() => new Promise((resolve) => {
				finish = resolve;
			}) as never,
		);
		fireEvent.keyDown(within(backlog).getByRole("button", { name: "Card c" }), { key: "ArrowRight" });
		await waitFor(() => expect(updateTask).toHaveBeenCalledTimes(2));
		// Busy: Ctrl+Z does not start a second move.
		fireEvent.keyDown(screen.getByTestId("sprint-planning"), { key: "z", ctrlKey: true });
		expect(updateTask).toHaveBeenCalledTimes(2);
		finish({ success: true, data: { ...useTaskStore.getState().tasks.find((t) => t.id === "c"), metadata: { sprintId: ACTIVE.id } } });
		await waitFor(() => expect(screen.getByRole("button", { name: "Undo" })).toBeEnabled());
	});

	it("only moves a card with the arrow that points to the other side", () => {
		vi.useRealTimers();
		openPlanning();
		const backlog = screen.getByTestId("sprint-planning-backlog");
		const sprint = screen.getByTestId("sprint-planning-sprint");
		fireEvent.keyDown(within(backlog).getByRole("button", { name: "Card b" }), { key: "ArrowLeft" });
		fireEvent.keyDown(within(sprint).getByRole("button", { name: "Card a" }), { key: "ArrowRight" });
		expect(updateTask).not.toHaveBeenCalled();
	});
});

describe("SprintPlanningDialog, dropping", () => {
	it("takes a card dragged from the sprint back into the backlog", async () => {
		vi.useRealTimers();
		openPlanning();
		const backlog = screen.getByTestId("sprint-planning-backlog");
		const sprint = screen.getByTestId("sprint-planning-sprint");
		const dataTransfer = transfer();
		fireEvent.dragStart(within(sprint).getByText("Card a").closest("li") as HTMLElement, { dataTransfer });
		fireEvent.dragOver(backlog, { dataTransfer });
		expect(backlog).toHaveAttribute("data-drop-over", "true");
		fireEvent.dragLeave(backlog, { dataTransfer });
		expect(backlog).not.toHaveAttribute("data-drop-over");
		fireEvent.drop(backlog, { dataTransfer });
		await waitFor(() => expect(updateTask).toHaveBeenCalledWith("a", { metadata: { sprintId: undefined } }));
	});

	it("refuses a drop onto its own side, a foreign drag and an unreadable payload", () => {
		vi.useRealTimers();
		openPlanning();
		const backlog = screen.getByTestId("sprint-planning-backlog");
		const own = transfer();
		fireEvent.dragStart(within(backlog).getByText("Card b").closest("li") as HTMLElement, { dataTransfer: own });
		fireEvent.drop(backlog, { dataTransfer: own });

		const foreign = transfer();
		foreign.setData("text/plain", "hello");
		fireEvent.dragOver(backlog, { dataTransfer: foreign });
		expect(backlog).not.toHaveAttribute("data-drop-over");
		fireEvent.drop(backlog, { dataTransfer: foreign });

		const type = own.types[0];
		for (const raw of ["{not json", JSON.stringify({ from: 1, ids: ["a"] }), JSON.stringify({ from: "x", ids: "a" })]) {
			const odd = transfer();
			odd.setData(type, raw);
			fireEvent.drop(backlog, { dataTransfer: odd });
		}
		expect(updateTask).not.toHaveBeenCalled();
	});
});

describe("SprintPlanningDialog, other actions", () => {
	it("opens the estimation of a card without points, with its title when it has no description", async () => {
		vi.useRealTimers();
		const user = userEvent.setup();
		openPlanning();
		const row = within(screen.getByTestId("sprint-planning-backlog")).getByText("Card c").closest("li") as HTMLElement;
		await user.click(within(row).getByRole("button", { name: "Estimate" }));
		expect(useSmartEstimationStore.getState().isOpen).toBe(true);
		expect(useSmartEstimationStore.getState().sourceTaskId).toBe("c");
		useSmartEstimationStore.getState().closeDialog();
	});

	it("closes with Escape", async () => {
		vi.useRealTimers();
		openPlanning();
		fireEvent.keyDown(screen.getByTestId("sprint-planning"), { key: "Escape" });
		await waitFor(() => expect(useSprintStore.getState().planningId).toBeNull());
	});

	it("does not start a planned sprint that holds no card", async () => {
		vi.useRealTimers();
		const user = userEvent.setup();
		const startSprint = vi.fn();
		(globalThis as { electronAPI?: unknown }).electronAPI = { updateTask, saveSprint, startSprint };
		useSprintStore.setState({ sprints: [PLANNED], planningId: PLANNED.id });
		render(<SprintPlanningDialog />);
		await user.click(screen.getByRole("button", { name: "Start the sprint" }));
		expect(startSprint).not.toHaveBeenCalled();
	});
});
