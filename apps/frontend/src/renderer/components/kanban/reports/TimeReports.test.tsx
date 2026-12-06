/**
 * The reports' time tabs: « Estimated vs actual » (each finished card's
 * range against the agents' real time) and « Time saved » (week by week),
 * and both hidden while a project turns the ranges off.
 */
import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../../shared/types";
import { card, ran } from "../../../lib/__tests__/time-board";
import { useProjectStore } from "../../../stores/project-store";
import { useSprintStore } from "../../../stores/sprint-store";
import { useTaskStore } from "../../../stores/task-store";
import { BoardReportsButton } from "./BoardReports";

const MINUTE = 60_000;
const DAY = 24 * 60;

function setBoard(tasks: Task[], timeEstimates?: object) {
	const project = { id: "p1", name: "P", path: "/p", settings: timeEstimates ? { timeEstimates } : {} } as unknown as Project;
	useProjectStore.setState({ projects: [project], selectedProjectId: "p1", activeProjectId: "p1" });
	useTaskStore.setState({ tasks });
}

async function openTab(name: string) {
	const user = userEvent.setup();
	render(<BoardReportsButton />);
	await user.click(screen.getByRole("button", { name: "Reports" }));
	const dialog = screen.getByRole("dialog");
	await user.click(within(dialog).getByRole("tab", { name }));
	return within(dialog).getByRole("tabpanel");
}

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

beforeEach(() => {
	// The board's cards finished from 1 December 2026; « now » is two weeks later.
	vi.useFakeTimers({ toFake: ["Date"], now: new Date(Date.UTC(2026, 11, 1, 9) + 14 * DAY * MINUTE) });
	useSprintStore.setState({ sprints: [] });
});

/** Eight features done a day apart, the agents taking 20 to 41 minutes, then one that ran all night. */
function board(): Task[] {
	const tasks = Array.from({ length: 8 }, (_, index) =>
		card({ title: `Feature ${index}`, points: 3, category: "feature", history: ran(20 + index * 3, index * DAY) }),
	);
	tasks.push(card({ title: "All night", points: 3, category: "feature", history: ran(600, 9 * DAY) }));
	return tasks;
}

describe("Estimated vs actual", () => {
	it("lists the last finished cards, latest first, with their range, real time and verdict", async () => {
		setBoard([...board(), card({ points: 3 })]);
		const panel = await openTab("Estimated vs actual");
		expect(within(panel).getByText(/of the last 9 finished cards within their « agents alone » range/)).toBeInTheDocument();
		expect(within(panel).getByText("(aimed for: about 60%)")).toBeInTheDocument();
		const rows = within(panel).getAllByRole("listitem");
		expect(rows).toHaveLength(9);
		expect(rows[0]).toHaveTextContent("All night");
		expect(rows[0]).toHaveAttribute("data-verdict", "above");
		expect(within(rows[0]).getByText("Longer")).toBeInTheDocument();
		expect(within(rows[0]).getByTestId("time-track-actual")).toBeInTheDocument();
		expect(within(panel).getByText("Agents' actual time")).toBeInTheDocument();
	});

	it("says when no finished card has points and measured agent time", async () => {
		setBoard([card({ points: 3 }), card({ history: ran(20) })]);
		const panel = await openTab("Estimated vs actual");
		expect(within(panel).getByText("No finished card with points and measured agent time yet.")).toBeInTheDocument();
	});

	it("reads a short history as too few to tell", async () => {
		setBoard(board().slice(0, 3));
		const panel = await openTab("Estimated vs actual");
		expect(within(panel).getByText(/Too few finished cards to tell/)).toBeInTheDocument();
	});
});

describe("Time saved", () => {
	it("sums the agents' measured time against the time without AI, week by week", async () => {
		setBoard(board());
		const panel = await openTab("Time saved");
		expect(within(panel).getByText(/^Time saved ≈ /)).toBeInTheDocument();
		expect(within(panel).getByText(/on 9 cards finished in 8 weeks: agents .+ measured, against .+ without AI/)).toBeInTheDocument();
		const table = within(panel).getByRole("table");
		const rows = within(table).getAllByRole("row");
		// A header, then the 8 weeks; the weeks without a finished card show dashes.
		expect(rows).toHaveLength(9);
		expect(rows[1]).toHaveTextContent("—");
		// The week of the card that ran all night saved nothing on it: « 0 min » never shows « 5 min ».
		expect(within(table).queryByText("5 min")).toBeNull();
	});

	it("counts a week where the agents took longer than a person as nothing saved", async () => {
		setBoard([card({ title: "Slow", points: 1, history: ran(600, 9 * DAY) })]);
		const panel = await openTab("Time saved");
		expect(within(panel).getByText("Time saved ≈ 0 min")).toBeInTheDocument();
	});

	it("says when no card finished in the weeks shown", async () => {
		setBoard([card({ points: 3 })]);
		const panel = await openTab("Time saved");
		expect(within(panel).getByText(/No card finished in the last 8 weeks/)).toBeInTheDocument();
	});
});

it("hides both tabs when the project turns the ranges off", async () => {
	setBoard(board(), { enabled: false });
	const user = userEvent.setup();
	render(<BoardReportsButton />);
	await user.click(screen.getByRole("button", { name: "Reports" }));
	const dialog = screen.getByRole("dialog");
	expect(within(dialog).queryByRole("tab", { name: "Estimated vs actual" })).toBeNull();
	expect(within(dialog).queryByRole("tab", { name: "Time saved" })).toBeNull();
	expect(within(dialog).getByRole("tab", { name: "Burndown" })).toBeInTheDocument();
});
