/** The Costs page of a project of this computer: its budget shows, and a saved budget reloads the page. */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { Project } from "@shared/types";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectStore } from "../../stores/project-store";
import { CostEstimator } from "../CostEstimator";

vi.mock("../../hooks/use-toast", () => ({ useToast: () => ({ toast: vi.fn() }) }));

const summary = {
	total_cost: 1.25,
	cost_by_provider: { anthropic: 1.25 },
	cost_by_model: { "anthropic/sonnet": 1.25 },
	total_tokens: 300,
	tokens_input: 200,
	tokens_output: 100,
	period_days: 2,
	daily_avg: 0.625,
	trend_pct: 0,
};

const budget = {
	config: {
		limit: 50,
		period: "monthly",
		warning_threshold: 0.75,
		critical_threshold: 0.9,
		task_limit: 0,
		on_exceed: "pause",
		degrade: false,
		stall_multiplier: 3,
	},
	configured: true,
	spent: 1.25,
	complete: true,
	remaining: 48.75,
	utilizationPct: 2.5,
	level: "ok",
	forecastEndOfPeriod: 10,
	tasksOverWarning: [],
};

const api = {
	getCostSummary: vi.fn(async () => ({ success: true, summary })),
	getCostBudget: vi.fn(async () => ({ success: true, budget })),
	setCostBudget: vi.fn(async () => ({ success: true })),
	onCostsUpdated: vi.fn(() => () => undefined),
};

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockClear();
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = {
		...(globalThis as unknown as { electronAPI?: object }).electronAPI,
		...api,
	};
	useProjectStore.setState({ projects: [{ id: "l1", name: "Mine", path: "/home/me/mine" } as Project] });
});

describe("CostEstimator budget", () => {
	it("shows the project's budget and reads the page again once a new one is saved", async () => {
		render(<CostEstimator projectPath="/home/me/mine" />);
		const save = await screen.findByRole("button", { name: /save the budget/i });
		expect(screen.getByLabelText("Project budget")).toHaveValue(50);
		fireEvent.change(screen.getByLabelText("Project budget"), { target: { value: "80" } });
		fireEvent.click(save);
		await waitFor(() => expect(api.getCostSummary).toHaveBeenCalledTimes(2));
		expect(api.setCostBudget).toHaveBeenCalledWith("/home/me/mine", expect.objectContaining({ limit: 80 }));
		expect(api.getCostBudget).toHaveBeenCalledTimes(2);
	});
});
