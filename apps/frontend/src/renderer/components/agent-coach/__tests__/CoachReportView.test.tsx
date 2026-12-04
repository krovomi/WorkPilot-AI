/**
 * @vitest-environment jsdom
 */
/**
 * The agent coach page: a report run, cancelled and reset, the run statistics
 * with costs in the app's currency, then the tips ranked by priority with
 * their category, evidence and action. The style profile has its own test.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { CoachReport, CoachTip } from "../../../../shared/types/agent-coach";
import { formatCurrency } from "../../../lib/currency";
import { useAgentCoachStore } from "../../../stores/agent-coach-store";
import { CoachReportView } from "../CoachReportView";

vi.mock("../CoachProfilePanel", () => ({
	CoachProfilePanel: ({ projectPath }: { projectPath?: string }) => <p>{`profile of ${projectPath}`}</p>,
}));
vi.mock("../../../hooks/useCurrency", () => ({ useCurrency: () => ({ rate: 0.9 }) }));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`agentCoach:${key}`, options);
const actions = { startScan: vi.fn(), cancelScan: vi.fn(), reset: vi.fn() };

const tip = (category: CoachTip["category"], priority: CoachTip["priority"], extra: Partial<CoachTip> = {}): CoachTip => ({
	category,
	priority,
	title: `Tip ${category}`,
	description: `About ${category}`,
	evidence: "",
	action: "",
	...extra,
});

function report(extra: Partial<CoachReport> = {}): CoachReport {
	return {
		tips: [
			tip("cost_optimisation", "high", { evidence: "12 runs on opus for typos", action: "Use haiku for typos" }),
			tip("workflow", "low"),
		],
		totalRuns: 40,
		successRate: 0.85,
		avgCostUsd: 0.1234,
		totalCostUsd: 4.94,
		mostUsedModel: "sonnet",
		mostFailingAgent: "qa_fixer",
		summary: "",
		...extra,
	};
}

function setStore(state: Partial<ReturnType<typeof useAgentCoachStore.getState>>) {
	act(() => useAgentCoachStore.setState(state));
}

const stat = (label: string) => screen.getByText(label, { selector: ".wp-stat > span" }).closest(".wp-stat") as HTMLElement;

beforeEach(() => {
	vi.clearAllMocks();
	act(() => {
		void i18n.changeLanguage("en");
	});
	useAgentCoachStore.setState({ phase: "idle", status: "", report: null, error: null, ...actions });
});

describe("generating a report", () => {
	it("asks for a project and keeps the report disabled without one", () => {
		render(<CoachReportView />);

		expect(screen.getByText(tr("errors.noProject"))).toBeTruthy();
		const run = screen.getByRole("button", { name: tr("actions.runScan") });
		expect(run).toHaveProperty("disabled", true);
		fireEvent.click(run);
		expect(actions.startScan).not.toHaveBeenCalled();
		expect(screen.getByText(tr("emptyHint"))).toBeTruthy();
		expect(screen.getByText(tr("tipsEmptyTitle"))).toBeTruthy();
		expect(screen.getByText("profile of undefined")).toBeTruthy();
	});

	it("analyses the selected project's runs", () => {
		render(<CoachReportView projectPath="/repo" />);

		expect(screen.queryByText(tr("errors.noProject"))).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.runScan") }));
		expect(actions.startScan).toHaveBeenCalledWith("/repo");
	});

	it("shows the analysis status and lets it be cancelled", () => {
		setStore({ phase: "scanning", status: "Reading 40 runs" });
		const { rerender } = render(<CoachReportView projectPath="/repo" />);

		expect(screen.getByText("Reading 40 runs")).toBeTruthy();
		expect(screen.queryByText(tr("emptyTitle"))).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.cancel") }));
		expect(actions.cancelScan).toHaveBeenCalled();

		setStore({ status: "" });
		rerender(<CoachReportView projectPath="/repo" />);
		expect(screen.getByText(tr("actions.scanning"))).toBeTruthy();
	});

	it("says why an analysis failed", () => {
		setStore({ phase: "error", error: "no run records" });
		render(<CoachReportView projectPath="/repo" />);

		expect(screen.getByRole("alert").textContent).toBe(tr("errors.failed", { error: "no run records" }));
	});

	it("says a finished report found no run, and resets", () => {
		setStore({ phase: "complete", report: report({ totalRuns: 0 }) });
		render(<CoachReportView projectPath="/repo" />);

		expect(screen.getByText(tr("noData"))).toBeTruthy();
		expect(screen.getByText(tr("tipsTitle", { count: 0 }))).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.reset") }));
		expect(actions.reset).toHaveBeenCalled();
	});
});

describe("the report", () => {
	it("shows the runs, the success rate, the average cost and the agent failing most", () => {
		setStore({ phase: "complete", report: report() });
		render(<CoachReportView projectPath="/repo" />);

		expect(stat(tr("stats.runs")).textContent).toContain("40");
		expect(stat(tr("stats.successRate")).textContent).toContain("85%");
		expect(stat(tr("stats.successRate")).className).toContain("wp-tone-green");
		expect(stat(tr("stats.avgCost")).textContent).toContain(formatCurrency(0.1234, "en", 0.9, 4));
		expect(stat(tr("stats.mostFailing")).textContent).toContain("qa_fixer");
		const cost = formatCurrency(4.94, "en", 0.9, 2);
		expect(screen.getByText(tr("summaryDetail", { tips: 2, runs: 40, successRate: "85", cost }))).toBeTruthy();
		expect(screen.getByText(tr("summary", { runs: 40, successRate: "85.0", cost }))).toBeTruthy();
	});

	it("marks a low success rate, and says when no agent fails", () => {
		setStore({ phase: "complete", report: report({ successRate: 0.5, mostFailingAgent: "" }) });
		render(<CoachReportView projectPath="/repo" />);

		expect(stat(tr("stats.successRate")).className).toContain("wp-tone-amber");
		expect(stat(tr("stats.mostFailing")).textContent).toContain(tr("stats.none"));
	});

	it("lists the tips with their priority, category, evidence and action", () => {
		setStore({ phase: "complete", report: report() });
		render(<CoachReportView projectPath="/repo" />);

		expect(screen.getByText(tr("tipsTitle", { count: 2 }))).toBeTruthy();
		expect(screen.getByText(`${tr("priority.high")} · ${tr("categories.cost_optimisation")}`)).toBeTruthy();
		expect(screen.getByText(`${tr("priority.low")} · ${tr("categories.workflow")}`)).toBeTruthy();
		expect(screen.getByText("About cost_optimisation")).toBeTruthy();
		expect(screen.getByText(`${tr("evidence")} 12 runs on opus for typos`)).toBeTruthy();
		expect(screen.getByText("→ Use haiku for typos")).toBeTruthy();
		expect(screen.getAllByText(new RegExp(tr("evidence")))).toHaveLength(1);
	});

	it("spells out a category it does not know", () => {
		setStore({
			phase: "complete",
			report: report({ tips: [tip("token_budget" as CoachTip["category"], "medium")] }),
		});
		render(<CoachReportView projectPath="/repo" />);

		expect(screen.getByText(`${tr("priority.medium")} · token budget`)).toBeTruthy();
	});

	it("names the tip categories in French", async () => {
		setStore({ phase: "complete", report: report() });
		await act(() => i18n.changeLanguage("fr"));
		render(<CoachReportView projectPath="/repo" />);

		expect(screen.getByText("Haute · Coût")).toBeTruthy();
	});
});
