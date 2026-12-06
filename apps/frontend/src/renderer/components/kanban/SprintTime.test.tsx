/**
 * The sprint in time: the « Points / Time » switch of the planning view (the
 * sprint's three totals, the time saved, the cards without points, each
 * card's ranges and how well the ranges held), and the banner's line.
 */
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Sprint, Task } from "../../../shared/types";
import { EMPTY_FILTERS } from "../../lib/kanban-filter";
import { card, ran } from "../../lib/__tests__/time-board";
import { useKanbanFilterStore } from "../../stores/kanban-filter-store";
import { useProjectStore } from "../../stores/project-store";
import { useSprintStore } from "../../stores/sprint-store";
import { useTaskStore } from "../../stores/task-store";
import { SprintBanner } from "./SprintBanner";
import { SprintPlanningDialog } from "./SprintPlanningDialog";
import { SprintTimeTotals, SprintTimeTrust } from "./SprintTime";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("../../hooks/use-toast", () => ({ toast }));

const ACTIVE: Sprint = { id: "sp-0000000a", name: "Sprint-01", state: "active", createdAt: "t" };
const PLANNED: Sprint = { id: "sp-0000000b", name: "Sprint-02", state: "planned", createdAt: "t" };

function project(timeEstimates?: object): Project {
	return { id: "p1", name: "P", path: "/p", settings: timeEstimates ? { timeEstimates } : {} } as unknown as Project;
}

/** Six finished features (the agents' history), then the sprint's cards. */
function finished(count = 6): Task[] {
	return Array.from({ length: count }, (_, index) =>
		card({ points: 3, category: "feature", history: ran(20 + index * 4, index * 24 * 60) }),
	);
}

function setBoard(tasks: Task[], settings?: object) {
	useProjectStore.setState({ projects: [project(settings)], selectedProjectId: "p1", activeProjectId: "p1" });
	useTaskStore.setState({ tasks });
}

beforeEach(() => {
	localStorage.clear();
	toast.mockClear();
	(globalThis as { electronAPI?: unknown }).electronAPI = {};
	useKanbanFilterStore.setState({ projectId: null, filters: { ...EMPTY_FILTERS } });
	useSprintStore.setState({ projectId: "p1", sprints: [ACTIVE, PLANNED], planningId: null });
});

afterEach(() => {
	cleanup();
	vi.restoreAllMocks();
});

describe("the planning view in time", () => {
	const sprintCards = () => [
		card({ title: "Pay by card", points: 5, sprintId: PLANNED.id }),
		card({ title: "Refunds", points: 3, sprintId: PLANNED.id }),
		card({ title: "Not estimated", sprintId: PLANNED.id }),
	];

	it("switches to time: the sprint's three totals, the time saved, the cards left out and the ranges' check", async () => {
		const user = userEvent.setup();
		setBoard([...finished(), ...sprintCards()]);
		useSprintStore.setState({ planningId: PLANNED.id });
		render(<SprintPlanningDialog />);
		expect(screen.queryByTestId("sprint-time-totals")).toBeNull();

		await user.click(within(screen.getByTestId("sprint-planning-unit")).getByRole("button", { name: "Time" }));
		const totals = screen.getByTestId("sprint-time-totals");
		for (const name of ["Agents alone", "With AI help", "Without AI"]) {
			expect(within(totals).getByText(name)).toBeInTheDocument();
		}
		expect(within(totals).getAllByRole("img")).toHaveLength(3);
		expect(within(totals).getByTestId("sprint-time-gain")).toHaveTextContent(/Time saved ≈ .+if the 2 cards go through the agents/);
		expect(within(totals).getByTestId("sprint-time-unestimated")).toHaveTextContent(
			"1 card without points is not counted",
		);
		const trust = screen.getByTestId("sprint-time-trust");
		expect(within(trust).getByText("Do the ranges hold?")).toBeInTheDocument();
		expect(within(trust).getByText(/of the last 6 finished cards/)).toBeInTheDocument();
		// Each estimated card of the sprint gets its small ruler; the one without points none.
		const sprintPane = screen.getByTestId("sprint-planning-sprint");
		expect(within(sprintPane).getAllByTestId("time-range-rule")).toHaveLength(2);
		expect(localStorage.getItem("workpilot:sprint-planning-unit")).toBe("time");

		await user.click(within(screen.getByTestId("sprint-planning-unit")).getByRole("button", { name: "Points" }));
		expect(screen.queryByTestId("sprint-time-totals")).toBeNull();
		expect(within(sprintPane).queryAllByTestId("time-range-rule")).toHaveLength(0);
	});

	it("opens in the unit last chosen, and says when no card of the sprint has points", () => {
		localStorage.setItem("workpilot:sprint-planning-unit", "time");
		setBoard([card({ sprintId: PLANNED.id })]);
		useSprintStore.setState({ planningId: PLANNED.id });
		render(<SprintPlanningDialog />);
		const totals = screen.getByTestId("sprint-time-totals");
		expect(within(totals).getByText(/No card in the sprint has points yet/)).toBeInTheDocument();
		expect(within(totals).queryByTestId("sprint-time-gain")).toBeNull();
		expect(screen.getByText(/No finished card with measured agent time yet/)).toBeInTheDocument();
	});

	it("offers no switch when the project turns the ranges off", () => {
		localStorage.setItem("workpilot:sprint-planning-unit", "time");
		setBoard(sprintCards(), { enabled: false });
		useSprintStore.setState({ planningId: PLANNED.id });
		render(<SprintPlanningDialog />);
		expect(screen.queryByTestId("sprint-planning-unit")).toBeNull();
		expect(screen.queryByTestId("sprint-time-totals")).toBeNull();
	});

	it("stays on points when the machine's storage refuses, and still switches", async () => {
		vi.spyOn(localStorage, "getItem").mockImplementation(() => {
			throw new Error("denied");
		});
		vi.spyOn(localStorage, "setItem").mockImplementation(() => {
			throw new Error("denied");
		});
		const user = userEvent.setup();
		setBoard(sprintCards());
		useSprintStore.setState({ planningId: PLANNED.id });
		render(<SprintPlanningDialog />);
		expect(screen.queryByTestId("sprint-time-totals")).toBeNull();
		await user.click(screen.getByRole("button", { name: "Time" }));
		expect(screen.getByTestId("sprint-time-totals")).toBeInTheDocument();
	});
});

describe("the ranges' check", () => {
	it("says there are too few tasks to judge below five", () => {
		setBoard(finished(3));
		render(<SprintTimeTrust />);
		expect(screen.getByText(/Too few finished cards to tell/)).toBeInTheDocument();
		expect(screen.getByRole("img")).toHaveAccessibleName(/of 3 cards within their range/);
	});

	it("shows nothing, and no totals, while the ranges are off", () => {
		setBoard(finished(), { enabled: false });
		render(
			<>
				<SprintTimeTrust />
				<SprintTimeTotals tasks={finished(1)} />
			</>,
		);
		expect(screen.queryByTestId("sprint-time-trust")).toBeNull();
		expect(screen.getByText("Estimated times are turned off for this project.")).toBeInTheDocument();
	});
});

describe("the banner's line", () => {
	it("gives what is left of the active sprint in the three scenarios", () => {
		setBoard([
			card({ points: 5, sprintId: ACTIVE.id, status: "in_progress" }),
			card({ points: 3, sprintId: ACTIVE.id, status: "done" }),
		]);
		render(<SprintBanner />);
		const line = screen.getByTestId("kanban-sprint-time");
		expect(within(line).getByText("Left")).toBeInTheDocument();
		expect(line).toHaveAttribute("title", expect.stringMatching(/^Left: agents alone .+, with AI help .+, without AI .+\.$/));
		for (const name of ["Agents", "Mix", "No AI"]) expect(within(line).getByText(name)).toBeInTheDocument();
	});

	it("gives a planned sprint in all, and nothing without an estimated card or with the ranges off", () => {
		useKanbanFilterStore.setState({ filters: { ...EMPTY_FILTERS, sprint: PLANNED.id } });
		setBoard([card({ points: 3, sprintId: PLANNED.id })]);
		const { unmount } = render(<SprintBanner />);
		expect(within(screen.getByTestId("kanban-sprint-time")).getByText("In all")).toBeInTheDocument();
		unmount();

		setBoard([card({ sprintId: PLANNED.id })]);
		const second = render(<SprintBanner />);
		expect(screen.queryByTestId("kanban-sprint-time")).toBeNull();
		second.unmount();

		setBoard([card({ points: 3, sprintId: PLANNED.id })], { enabled: false });
		render(<SprintBanner />);
		expect(screen.getByTestId("kanban-sprint-banner")).toBeInTheDocument();
		expect(screen.queryByTestId("kanban-sprint-time")).toBeNull();
	});
});
