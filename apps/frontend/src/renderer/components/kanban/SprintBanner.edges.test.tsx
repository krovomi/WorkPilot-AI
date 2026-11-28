/**
 * The sprint banner at its edges: a sprint with only one of its dates or
 * none, its last day and past its end, a planned sprint started from it, and
 * the closing dialog opened then left.
 */
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { formatAppDate } from "../../lib/date-format";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Sprint, Task } from "../../../shared/types";
import { EMPTY_FILTERS } from "../../lib/kanban-filter";
import { useKanbanFilterStore } from "../../stores/kanban-filter-store";
import { useProjectStore } from "../../stores/project-store";
import { useSprintStore } from "../../stores/sprint-store";
import { useTaskStore } from "../../stores/task-store";
import { SprintBanner } from "./SprintBanner";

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

const day = (value: string) => formatAppDate(`${value}T00:00:00`, { day: "numeric", month: "short" });
const banner = () => screen.getByTestId("kanban-sprint-banner");
const showActive = (patch: Partial<Sprint>) => {
	useSprintStore.setState({ sprints: [{ ...ACTIVE, ...patch }, PLANNED, CLOSED] });
	return render(<SprintBanner />);
};

describe("SprintBanner, dates", () => {
	it("shows only the end, only the start, or no date at all", () => {
		const { unmount } = showActive({ startDate: undefined });
		expect(within(banner()).getByText(day("2026-12-02"))).toBeInTheDocument();
		unmount();

		const second = showActive({ endDate: undefined });
		expect(within(banner()).getByText(day("2026-11-28"))).toBeInTheDocument();
		// Without an end, no days are counted.
		expect(within(banner()).queryByText(/left/)).toBeNull();
		second.unmount();

		showActive({ startDate: undefined, endDate: undefined });
		expect(within(banner()).queryByText(day("2026-11-28"))).toBeNull();
	});

	it("says it is the last day, then how long ago it ended", () => {
		const { unmount } = showActive({ endDate: "2026-11-28" });
		expect(within(banner()).getByText("Last day")).toBeInTheDocument();
		unmount();
		showActive({ endDate: "2026-11-25" });
		expect(within(banner()).getByText("Ended 3 days ago")).toBeInTheDocument();
	});
});

describe("SprintBanner, actions", () => {
	it("starts a planned sprint when none is active", async () => {
		const startSprint = vi.fn(async () => ({ success: true, data: [{ ...PLANNED, state: "active" }] }));
		(globalThis as { electronAPI?: unknown }).electronAPI = { updateTask, saveSprint, startSprint };
		useSprintStore.setState({ sprints: [PLANNED, CLOSED] });
		useTaskStore.setState({ tasks: [card("f", "backlog", PLANNED.id, 5)] });
		useKanbanFilterStore.setState({ filters: { ...EMPTY_FILTERS, sprint: PLANNED.id } });
		render(<SprintBanner />);
		fireEvent.click(within(banner()).getByRole("button", { name: /Start/ }));
		await waitFor(() => expect(startSprint).toHaveBeenCalledWith("p1", PLANNED.id, { cards: 1, points: 5 }));
		expect(toast).not.toHaveBeenCalled();
	});

	it("opens the closing dialog of the active sprint and leaves it", async () => {
		render(<SprintBanner />);
		fireEvent.click(within(banner()).getByRole("button", { name: "Complete sprint" }));
		const dialog = await screen.findByRole("dialog");
		fireEvent.keyDown(dialog, { key: "Escape" });
		await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
	});
});
