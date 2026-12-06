/**
 * @vitest-environment jsdom
 */

import { act, render, renderHook, screen, within } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../shared/i18n";
import type { Project, Task } from "../../../shared/types";
import { useTimeEstimates } from "../../hooks/useTimeEstimates";
import { useProjectStore } from "../../stores/project-store";
import { useTaskStore } from "../../stores/task-store";
import { LIVE_TICK_MS, liveAgentMinutes, sameTimeInputs, timeSummary, useTaskTime } from "./task-time";
import { TaskCardTime } from "./TaskCardTime";
import { TaskTimeEstimateCard } from "./TaskTimeEstimateCard";
import { TaskTimePreview } from "./TaskTimePreview";
import { TimeRangeCell } from "./TimeRangeCell";

const T0 = Date.parse("2026-12-01T09:00:00Z");
const at = (minutes: number) => new Date(T0 + minutes * 60_000).toISOString();

function task(id: string, fields: Partial<Task> = {}, metadata: Task["metadata"] = {}): Task {
	return {
		id,
		specId: id,
		title: `Card ${id}`,
		status: "backlog",
		subtasks: [],
		...fields,
		metadata: { smartEstimate: { complexityScore: 3 }, category: "feature", ...metadata },
	} as unknown as Task;
}

/** A finished card whose agents worked `minutes`. */
function finished(id: string, minutes: number, metadata: Task["metadata"] = {}): Task {
	return task(
		id,
		{
			status: "done",
			statusHistory: [
				{ from: "backlog", to: "in_progress", at: at(0), actor: "agent" },
				{ from: "in_progress", to: "done", at: at(minutes), actor: "agent" },
			],
		} as Partial<Task>,
		metadata,
	);
}

function board(tasks: Task[], timeEstimates: Record<string, unknown> = {}) {
	const project = { id: "p", settings: { timeEstimates } } as unknown as Project;
	act(() => {
		useProjectStore.setState({ projects: [project], activeProjectId: "p", selectedProjectId: "p" });
		useTaskStore.setState({ tasks });
	});
}

beforeAll(async () => {
	await i18n.changeLanguage("en");
});

beforeEach(() => board([]));

afterEach(() => {
	vi.useRealTimers();
});

describe("liveAgentMinutes", () => {
	const working = (history: Task["statusHistory"]) => task("w", { status: "in_progress", statusHistory: history } as Partial<Task>);

	it("adds every finished working stretch to the open one", () => {
		const card = working([
			{ from: null, to: "in_progress", at: at(0), actor: "agent" },
			{ from: "in_progress", to: "human_review", at: at(10), actor: "agent" },
			{ from: "human_review", to: "in_progress", at: at(60), actor: "user" },
			{ from: "in_progress", to: "ai_review", at: at(70), actor: "agent" },
		]);
		expect(liveAgentMinutes(card, T0 + 75 * 60_000)).toBe(25);
	});

	it("knows nothing when the task does not work now or its history does not say since when", () => {
		expect(liveAgentMinutes(task("b"), T0)).toBeUndefined();
		expect(liveAgentMinutes(working(undefined), T0)).toBeUndefined();
		expect(liveAgentMinutes(working([{ from: null, to: "backlog", at: at(0), actor: "user" }]), T0)).toBeUndefined();
		expect(liveAgentMinutes(working([{ from: null, to: "in_progress", at: "not a date", actor: "agent" }]), T0)).toBeUndefined();
	});

	it("skips a stretch whose dates cannot be read, and a clock behind the history", () => {
		const card = working([
			{ from: null, to: "in_progress", at: "garbled", actor: "agent" },
			{ from: "in_progress", to: "backlog", at: at(5), actor: "agent" },
			{ from: "backlog", to: "in_progress", at: at(30), actor: "user" },
		]);
		expect(liveAgentMinutes(card, T0 + 40 * 60_000)).toBe(10);
		expect(liveAgentMinutes(card, T0)).toBe(0);
	});
});

describe("sameTimeInputs", () => {
	it("tells a change of points, category or history", () => {
		const base = finished("a", 20);
		expect(sameTimeInputs(base, { ...base })).toBe(true);
		expect(sameTimeInputs(base, finished("a", 20, { smartEstimate: { complexityScore: 5 } } as Task["metadata"]))).toBe(false);
		expect(sameTimeInputs(base, finished("a", 20, { category: "bug_fix" }))).toBe(false);
		expect(sameTimeInputs(base, { ...base, statusHistory: [] })).toBe(false);
	});
});

describe("useTimeEstimates", () => {
	it("learns a board's history once for all its cards, and again when the cards change", () => {
		board([finished("a", 20)]);
		const one = renderHook(() => useTimeEstimates());
		const two = renderHook(() => useTimeEstimates());
		expect(two.result.current.history).toBe(one.result.current.history);
		expect(two.result.current.settings).toBe(one.result.current.settings);
		act(() => useTaskStore.setState({ tasks: [finished("a", 20), finished("b", 30)] }));
		expect(one.result.current.history.agents).toHaveLength(2);
		expect(two.result.current.history).toBe(one.result.current.history);
	});

	it("follows the project's settings", () => {
		board([], { hoursPerDay: 8 });
		const { result } = renderHook(() => useTimeEstimates());
		expect(result.current.settings.hoursPerDay).toBe(8);
	});
});

describe("useTaskTime", () => {
	it("is null without points or when the project turned the ranges off", () => {
		expect(renderHook(() => useTaskTime(task("a", {}, { smartEstimate: undefined }))).result.current).toBeNull();
		board([], { enabled: false });
		expect(renderHook(() => useTaskTime(task("a"))).result.current).toBeNull();
	});

	it("moves the live time while the agents work, and stops at rest", () => {
		vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
		vi.setSystemTime(T0 + 10 * 60_000);
		const card = task("w", { status: "in_progress", statusHistory: [{ from: null, to: "in_progress", at: at(0), actor: "agent" }] } as Partial<Task>);
		const { result, rerender, unmount } = renderHook(({ value }) => useTaskTime(value), { initialProps: { value: card } });
		expect(result.current?.live).toBe(10);
		act(() => {
			vi.advanceTimersByTime(LIVE_TICK_MS * 4);
		});
		expect(result.current?.live).toBe(12);
		rerender({ value: { ...card, status: "backlog" } as Task });
		expect(result.current?.live).toBeUndefined();
		unmount();
	});

	it("says the real time against the range once finished", () => {
		const { result } = renderHook(() => useTaskTime(finished("a", 20)));
		expect(result.current?.actual).toBe(20);
		expect(result.current?.verdict).toBe("inside");
		expect(timeSummary(result.current as NonNullable<typeof result.current>, i18n.t.bind(i18n), "en")).toBe(
			"Agents alone 10–45 min · with an AI's help 1.5–6 h · without AI 3–6 h. The agents took 20 min, within the range.",
		);
	});
});

describe("TaskCardTime", () => {
	it("draws the ruler and the three figures under an estimated card", () => {
		render(<TaskCardTime task={task("a")} />);
		const row = screen.getByTestId("task-card-time");
		expect(within(row).getByRole("img")).toBeInTheDocument();
		expect(row.querySelectorAll("[data-scenario]")).toHaveLength(6);
		expect(row).toHaveTextContent("Agents alone10–45 min");
		expect(screen.queryByTestId("time-range-verdict")).toBeNull();
		expect(screen.queryByTestId("time-range-live-chip")).toBeNull();
	});

	it("shows nothing for a card without points", () => {
		const { container } = render(<TaskCardTime task={task("a", {}, { smartEstimate: undefined })} />);
		expect(container).toBeEmptyDOMElement();
	});

	it("shows the agents at work", () => {
		vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
		vi.setSystemTime(T0 + 20 * 60_000);
		render(
			<TaskCardTime
				task={task("w", { status: "ai_review", statusHistory: [{ from: null, to: "ai_review", at: at(0), actor: "agent" }] } as Partial<Task>)}
			/>,
		);
		expect(screen.getByTestId("time-range-live-chip")).toHaveTextContent("agents · 20 min so far");
		expect(screen.getByTestId("time-range-live")).toBeInTheDocument();
	});

	it.each([
		[20, "inside", "20 min · within range"],
		[5, "below", "5 min · below"],
		[300, "above", "5 h · above"],
	] as const)("tells %s minutes of agents' time as %s", (minutes, verdict, text) => {
		render(<TaskCardTime task={finished("a", minutes)} />);
		const chip = screen.getByTestId("time-range-verdict");
		expect(chip).toHaveAttribute("data-verdict", verdict);
		expect(chip).toHaveTextContent(text);
		expect(screen.getByTestId("time-range-actual")).toBeInTheDocument();
	});
});

describe("TaskTimePreview", () => {
	it("spells out each range, what it rests on and how far to trust it", () => {
		const history = ["h1", "h2", "h3", "h4", "h5"].map((id, index) => finished(id, 20 + index * 2));
		board(history);
		render(<TaskTimePreview task={task("a")} />);
		const preview = screen.getByTestId("task-time-preview");
		expect(within(preview).getByText("Estimated time")).toBeInTheDocument();
		const rows = preview.querySelectorAll("li");
		expect(rows).toHaveLength(3);
		expect(rows[0]).toHaveTextContent(/^Agents alone.+measured on this project's tasks of the same kind \(5 tasks\) · medium reliability · \+ PR review 10–30 min$/);
		expect(rows[2]).toHaveTextContent(/^Without AI3–6 hstarting values, no history yet · low reliability$/);
		expect(screen.queryByTestId("time-range-verdict")).toBeNull();
	});

	it("shows nothing without points, and the verdict once done", () => {
		const { container, rerender } = render(<TaskTimePreview task={task("a", {}, { smartEstimate: undefined })} />);
		expect(container).toBeEmptyDOMElement();
		rerender(<TaskTimePreview task={finished("a", 20)} />);
		expect(screen.getByTestId("time-range-verdict")).toHaveTextContent("within range");
	});
});

describe("TaskTimeEstimateCard", () => {
	it("before the run: the ranges on one ruler and the expected saving", () => {
		render(<TaskTimeEstimateCard task={task("a")} />);
		const card = screen.getByTestId("task-time-estimate");
		expect(within(card).getByRole("heading", { name: "Estimated time" })).toBeInTheDocument();
		expect(card).toHaveTextContent("3 pts");
		expect(card).toHaveTextContent("Feature");
		expect(card.querySelectorAll("li")).toHaveLength(3);
		expect(within(card).getByText("5 min")).toBeInTheDocument();
		expect(within(card).getByText("3 wk")).toBeInTheDocument();
		expect(screen.getByTestId("time-estimate-gain")).toHaveTextContent(/^Expected saving ≈ .+Medians: .+ for the agents, .+ without AI\.$/);
		expect(screen.queryByTestId("time-estimate-actual")).toBeNull();
		expect(card).toHaveTextContent("Nothing is counted per person.");
	});

	it("once done: the real time, the verdict and the time saved", () => {
		render(<TaskTimeEstimateCard task={finished("a", 20, { category: undefined })} />);
		const card = screen.getByTestId("task-time-estimate");
		expect(within(card).getByRole("heading", { name: "Estimated and real time" })).toBeInTheDocument();
		expect(card).not.toHaveTextContent("Feature");
		expect(screen.getByTestId("time-estimate-actual")).toBeInTheDocument();
		expect(screen.getByTestId("time-range-verdict")).toHaveTextContent("20 min · within range");
		expect(screen.getByTestId("time-estimate-gain")).toHaveTextContent(
			/^Time saved ≈ .+Agents: 20 min measured, against 3–6 h without AI \(median .+\)\.$/,
		);
	});

	it("hides a saving there was not, and says the agents are at work", () => {
		vi.useFakeTimers({ toFake: ["Date", "setInterval", "clearInterval"] });
		vi.setSystemTime(T0 + 15 * 60_000);
		const { rerender } = render(<TaskTimeEstimateCard task={finished("a", 60 * 60)} />);
		expect(screen.queryByTestId("time-estimate-gain")).toBeNull();
		rerender(
			<TaskTimeEstimateCard
				task={task("w", { status: "in_progress", statusHistory: [{ from: null, to: "in_progress", at: at(0), actor: "agent" }] } as Partial<Task>)}
			/>,
		);
		expect(screen.getByTestId("time-estimate-live")).toBeInTheDocument();
		expect(screen.getByText("The agents have been at it for 15 min.")).toBeInTheDocument();
	});

	it("shows nothing for a card without points", () => {
		const { container } = render(<TaskTimeEstimateCard task={task("a", {}, { smartEstimate: undefined })} />);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("TimeRangeCell", () => {
	it("draws a short ruler and the agents' range, a dash without points", () => {
		const { rerender } = render(<TimeRangeCell task={task("a")} />);
		const cell = screen.getByTestId("time-range-cell");
		expect(cell).toHaveTextContent("10–45 min");
		expect(within(cell).getByRole("img")).toBeInTheDocument();
		rerender(<TimeRangeCell task={task("a", {}, { smartEstimate: undefined })} />);
		expect(screen.queryByTestId("time-range-cell")).toBeNull();
		expect(screen.getByText("—")).toBeInTheDocument();
	});
});
