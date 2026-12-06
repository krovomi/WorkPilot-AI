/**
 * @vitest-environment jsdom
 */

import { render, renderHook, screen } from "@testing-library/react";
import "@testing-library/jest-dom";
import { act } from "react";
import { beforeAll, describe, expect, it } from "vitest";
import i18n from "../../../shared/i18n";
import type { Project, Task } from "../../../shared/types";
import { estimateTime, resolveTimeSettings } from "../../../shared/utils/time-ranges";
import { useTimeEstimates } from "../../hooks/useTimeEstimates";
import { useProjectStore } from "../../stores/project-store";
import { useTaskStore } from "../../stores/task-store";
import { RULE_MAX_MINUTES, RULE_MIN_MINUTES, rulePosition } from "./rule-scale";
import { formatTimeRange, formatWorkDuration } from "./time-range-format";
import { TimeRangeRule } from "./TimeRangeRule";

const empty = { agents: [], manual: [], mix: [] };
const settings = resolveTimeSettings({});

function estimate() {
	const value = estimateTime(5, "feature", empty, settings);
	if (!value) throw new Error("expected an estimate");
	return value;
}

describe("formatting", () => {
	beforeAll(async () => {
		await i18n.changeLanguage("fr");
	});

	it("rounds a duration to what a person reads, in the app's language", () => {
		const t = i18n.t.bind(i18n);
		expect(formatWorkDuration(22, 7, t, "fr")).toBe("20 min");
		expect(formatWorkDuration(100, 7, t, "fr")).toBe("1,5 h");
		expect(formatWorkDuration(11 * 60, 7, t, "fr")).toBe("1,5 j");
		expect(formatWorkDuration(100, 7, t, "en")).toBe("1.5 h");
	});

	it("writes the unit once when both ends share it", () => {
		const t = i18n.t.bind(i18n);
		expect(formatTimeRange({ low: 25, median: 35, high: 50 }, 7, t, "fr")).toBe("25–50 min");
		expect(formatTimeRange({ low: 6 * 60, median: 8 * 60, high: 10.5 * 60 }, 7, t, "fr")).toBe("6 h – 1,5 j");
		expect(formatTimeRange({ low: 21, median: 22, high: 22 }, 7, t, "fr")).toBe("20 min");
	});
});

describe("rulePosition", () => {
	it("puts 5 minutes at the left, three weeks at the right, on a log scale", () => {
		expect(rulePosition(RULE_MIN_MINUTES)).toBe(0);
		expect(rulePosition(1)).toBe(0);
		expect(rulePosition(RULE_MAX_MINUTES)).toBe(100);
		expect(rulePosition(RULE_MAX_MINUTES * 4)).toBe(100);
		const mid = Math.sqrt(RULE_MIN_MINUTES * RULE_MAX_MINUTES);
		expect(rulePosition(mid)).toBeCloseTo(50);
	});
});

describe("TimeRangeRule", () => {
	beforeAll(async () => {
		await i18n.changeLanguage("fr");
	});

	it("draws the three spans in order and reads as one sentence", () => {
		render(<TimeRangeRule estimate={estimate()} hoursPerDay={7} />);
		const rule = screen.getByRole("img");
		expect(rule.getAttribute("aria-label")).toMatch(/^Agents seuls 20–75 min, avec l'aide de l'IA .+, sans IA 6 h – 1,5 j\.$/);
		const spans = rule.querySelectorAll("[data-scenario]");
		expect([...spans].map((s) => s.getAttribute("data-scenario"))).toEqual(["agents", "mix", "manual"]);
		const lefts = [...spans].map((s) => Number.parseFloat((s as HTMLElement).style.left));
		expect(lefts[0]).toBeLessThan(lefts[2]);
		// Starting values are a guess: drawn paler.
		expect(spans[0]).toHaveClass("opacity-60");
	});

	it("shows the agents' real time and says it", () => {
		render(<TimeRangeRule estimate={estimate()} hoursPerDay={7} actualMinutes={22} size="full" />);
		expect(screen.getByTestId("time-range-actual")).toBeInTheDocument();
		expect(screen.getByRole("img").getAttribute("aria-label")).toContain("Les agents ont mis 20 min.");
		expect(screen.queryByTestId("time-range-live")).toBeNull();
	});

	it("shows the agents at work", () => {
		render(<TimeRangeRule estimate={estimate()} hoursPerDay={7} liveMinutes={10} />);
		expect(screen.getByTestId("time-range-live")).toBeInTheDocument();
	});
});

describe("useTimeEstimates", () => {
	it("reads the open project's settings and the board's cards", () => {
		const project = { id: "p", settings: { timeEstimates: { hoursPerDay: 8 } } } as unknown as Project;
		const card = { id: "c", status: "backlog", metadata: { smartEstimate: { complexityScore: 3 } } } as unknown as Task;
		act(() => {
			useProjectStore.setState({ projects: [project], activeProjectId: "p", selectedProjectId: "p" });
			useTaskStore.setState({ tasks: [card] });
		});
		const { result } = renderHook(() => useTimeEstimates());
		expect(result.current.settings.hoursPerDay).toBe(8);
		expect(result.current.history.agents).toEqual([]);
		expect(result.current.estimate(card)?.points).toBe(3);
	});
});
