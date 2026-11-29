/**
 * The conflict predictor dialog: it starts an analysis of the selected
 * project, follows it, shows the result in four tabs, copies a report in the
 * app's language, and lets the person retry after a failure.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { useConflictPredictorStore } from "../../../stores/conflict-predictor-store";
import { useProjectStore } from "../../../stores/project-store";

const start = vi.hoisted(() => vi.fn());
vi.mock("../../../stores/conflict-predictor-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../stores/conflict-predictor-store")>()),
	startConflictPrediction: start,
}));

import { ConflictPredictorDialog } from "../ConflictPredictorDialog";

const INITIAL = useConflictPredictorStore.getState();
const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

function result(overrides: Record<string, unknown> = {}) {
	return {
		summary: {
			risk_assessment: "HIGH risk",
			total_conflicts: 2,
			critical_conflicts: 1,
			high_conflicts: 1,
			medium_conflicts: 0,
		},
		total_worktrees: 3,
		active_worktrees: ["feat-a", "feat-b"],
		conflicts_detected: [
			{
				risk_level: "critical",
				file_path: "src/app.ts",
				worktree1: "feat-a",
				worktree2: "feat-b",
				description: "Both edit the router",
				resolution_strategy: "Merge feat-a first",
			},
			{
				risk_level: "medium",
				file_path: "src/b.ts",
				worktree1: "feat-a",
				worktree2: "feat-c",
				description: "Same import",
				resolution_strategy: "Rebase",
			},
			{ risk_level: "high", file_path: "c.ts", worktree1: "x", worktree2: "y", description: "", resolution_strategy: "" },
			{ risk_level: "low", file_path: "d.ts", worktree1: "x", worktree2: "y", description: "", resolution_strategy: "" },
			{ risk_level: "odd", file_path: "e.ts", worktree1: "x", worktree2: "y", description: "", resolution_strategy: "" },
		],
		recommendations: ["Merge feat-a before feat-b"],
		safe_merge_order: ["feat-a", "feat-b"],
		high_risk_areas: ["src/router"],
		modified_files: [
			{ worktree_name: "feat-a", file_path: "src/app.ts", modification_type: "modified", lines_added: 4, lines_removed: 2 },
			{ worktree_name: "feat-b", file_path: "src/new.ts", modification_type: "added", lines_added: 0, lines_removed: 0 },
		],
		...overrides,
	};
}

function setPredictor(state: Record<string, unknown>) {
	act(() => useConflictPredictorStore.setState(state as never));
}

beforeEach(async () => {
	start.mockReset();
	useConflictPredictorStore.setState({ ...INITIAL, isOpen: true }, true);
	useProjectStore.setState({ selectedProjectId: "p1" });
	await i18n.changeLanguage("en");
});

describe("starting", () => {
	it("analyzes the selected project", () => {
		render(<ConflictPredictorDialog />);
		fireEvent.click(screen.getByRole("button", { name: tr("conflictPredictor:actions.analyzeConflicts") }));
		expect(start).toHaveBeenCalledWith("p1");
	});

	it("cannot analyze without a project", () => {
		useProjectStore.setState({ selectedProjectId: null });
		render(<ConflictPredictorDialog />);
		const analyze = screen.getByRole("button", { name: tr("conflictPredictor:actions.analyzeConflicts") });
		expect(analyze).toBeDisabled();
	});

	it("shows the progress and closes while analyzing", () => {
		render(<ConflictPredictorDialog />);
		setPredictor({ phase: "analyzing", status: "Scanning worktrees" });
		expect(screen.getByText("Scanning worktrees")).toBeInTheDocument();
		expect(screen.getByText(tr("conflictPredictor:status.analyzing"))).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("conflictPredictor:actions.cancel") }));
		expect(useConflictPredictorStore.getState()).toMatchObject({ isOpen: false, phase: "idle" });
	});

	it("keeps the debug output scrolled to its end as it grows", () => {
		render(<ConflictPredictorDialog />);
		setPredictor({ phase: "analyzing", streamingOutput: "line 1" });
		const output = screen.getByText("line 1");
		Object.defineProperty(output, "scrollHeight", { value: 640, configurable: true });
		setPredictor({ streamingOutput: "line 1\nline 2" });
		expect(output.scrollTop).toBe(640);
	});

	it("closes before starting", () => {
		render(<ConflictPredictorDialog />);
		fireEvent.click(screen.getByRole("button", { name: tr("conflictPredictor:actions.cancel") }));
		expect(useConflictPredictorStore.getState().isOpen).toBe(false);
	});
});

describe("result", () => {
	it("shows the overview: risk, counts, worktrees and the merge order", () => {
		render(<ConflictPredictorDialog />);
		setPredictor({ phase: "complete", status: "Done", result: result() });
		expect(screen.getByText("HIGH risk")).toHaveClass("text-orange-600");
		expect(screen.getByText(tr("conflictPredictor:result.safeMergeOrder"))).toBeInTheDocument();
		expect(screen.getAllByText("feat-a").length).toBeGreaterThan(0);
	});

	it.each([
		["CRITICAL now", "text-destructive"],
		["MEDIUM", "text-warning"],
		["LOW", "text-success"],
		["unknown", "text-success"],
	])("colours the assessment %s", (assessment, cls) => {
		render(<ConflictPredictorDialog />);
		setPredictor({
			phase: "complete",
			result: result({ summary: { ...result().summary, risk_assessment: assessment }, safe_merge_order: ["only"] }),
		});
		expect(screen.getByText(assessment)).toHaveClass(cls);
		expect(screen.queryByText(tr("conflictPredictor:result.safeMergeOrder"))).toBeNull();
	});

	it("lists each conflict with its level, worktrees and resolution", async () => {
		const user = userEvent.setup();
		render(<ConflictPredictorDialog />);
		setPredictor({ phase: "complete", result: result() });
		await user.click(screen.getByRole("tab", { name: tr("conflictPredictor:tabs.conflicts") }));
		expect(screen.getByText("Both edit the router")).toBeInTheDocument();
		expect(screen.getByText("CRITICAL")).toBeInTheDocument();
		for (const level of ["MEDIUM", "HIGH", "LOW", "ODD"]) expect(screen.getByText(level)).toBeInTheDocument();
		expect(screen.getByText("Merge feat-a first")).toBeInTheDocument();
	});

	it("says when there is no conflict", async () => {
		const user = userEvent.setup();
		render(<ConflictPredictorDialog />);
		setPredictor({ phase: "complete", result: result({ conflicts_detected: [] }) });
		await user.click(screen.getByRole("tab", { name: tr("conflictPredictor:tabs.conflicts") }));
		expect(screen.getByText(tr("conflictPredictor:result.noConflicts"))).toBeInTheDocument();
	});

	it("lists the modified files with their lines", async () => {
		const user = userEvent.setup();
		render(<ConflictPredictorDialog />);
		setPredictor({ phase: "complete", result: result() });
		await user.click(screen.getByRole("tab", { name: tr("conflictPredictor:tabs.files") }));
		expect(screen.getByText("+4")).toBeInTheDocument();
		expect(screen.getByText("-2")).toBeInTheDocument();
		expect(screen.getByText("src/new.ts")).toBeInTheDocument();
	});

	it("shows the recommendations and the high-risk areas", async () => {
		const user = userEvent.setup();
		const view = render(<ConflictPredictorDialog />);
		setPredictor({ phase: "complete", result: result() });
		await user.click(screen.getByRole("tab", { name: tr("conflictPredictor:tabs.recommendations") }));
		expect(screen.getByText("Merge feat-a before feat-b")).toBeInTheDocument();
		expect(screen.getByText("src/router")).toBeInTheDocument();

		setPredictor({ result: result({ high_risk_areas: [] }) });
		expect(within(view.baseElement).queryByText(tr("conflictPredictor:result.highRiskAreas"))).toBeNull();
	});

	it("analyzes again and closes", () => {
		render(<ConflictPredictorDialog />);
		setPredictor({ phase: "complete", result: result() });
		fireEvent.click(screen.getByRole("button", { name: tr("conflictPredictor:actions.reanalyze") }));
		expect(start).toHaveBeenCalledWith("p1");
		const close = screen
			.getAllByRole("button", { name: tr("conflictPredictor:actions.close") })
			.find((element) => element.textContent === tr("conflictPredictor:actions.close"));
		fireEvent.click(close as HTMLElement);
		expect(useConflictPredictorStore.getState().isOpen).toBe(false);
	});
});

describe("copying the report", () => {
	async function copy(writeText: ReturnType<typeof vi.fn>) {
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: tr("conflictPredictor:actions.copy") }));
		});
	}

	it("copies a full report and says it was copied", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		const writeText = vi.fn().mockResolvedValue(undefined);
		render(<ConflictPredictorDialog />);
		setPredictor({ phase: "complete", result: result() });
		await copy(writeText);
		const report = writeText.mock.calls[0][0] as string;
		expect(report).toContain("# Conflict Prediction Analysis Report");
		expect(report).toContain("### 1. CRITICAL - src/app.ts");
		expect(report).toContain("**Worktrees:** feat-a vs feat-b");
		expect(report).toContain("## Safe Merge Order\n\n1. feat-a\n2. feat-b");
		expect(report).toContain("## High Risk Areas\n\n- src/router");
		expect(screen.getByRole("button", { name: tr("conflictPredictor:actions.copied") })).toBeInTheDocument();
		await act(async () => vi.advanceTimersByTime(2_100));
		expect(screen.getByRole("button", { name: tr("conflictPredictor:actions.copy") })).toBeInTheDocument();
		vi.useRealTimers();
	});

	it("writes the report in French, without the empty sections", async () => {
		await i18n.changeLanguage("fr");
		const writeText = vi.fn().mockResolvedValue(undefined);
		render(<ConflictPredictorDialog />);
		setPredictor({
			phase: "complete",
			result: result({
				summary: { ...result().summary, total_conflicts: 0 },
				recommendations: [],
				safe_merge_order: ["one"],
				high_risk_areas: [],
			}),
		});
		await copy(writeText);
		const report = writeText.mock.calls[0][0] as string;
		expect(report).toContain("# Rapport d'analyse des conflits");
		expect(report).toContain("Aucun conflit détecté");
		expect(report).not.toContain("Recommandations");
		expect(report).not.toContain("Ordre de fusion");
		expect(report).not.toContain("Zones à haut risque");
	});

	it("says when the clipboard refused the report", async () => {
		render(<ConflictPredictorDialog />);
		setPredictor({ phase: "complete", result: result() });
		await copy(vi.fn().mockRejectedValue(new Error("denied")));
		expect(screen.getByText(tr("conflictPredictor:report.copyFailed"))).toBeInTheDocument();

		await copy(vi.fn().mockResolvedValue(undefined));
		expect(screen.queryByText(tr("conflictPredictor:report.copyFailed"))).toBeNull();
	});
});

describe("failure", () => {
	it("shows the error and retries", () => {
		render(<ConflictPredictorDialog />);
		setPredictor({ phase: "error", error: "git failed" });
		expect(screen.getByText(tr("conflictPredictor:status.analysisFailed"))).toBeInTheDocument();
		expect(screen.getByRole("alert")).toHaveTextContent("git failed");
		fireEvent.click(screen.getByRole("button", { name: tr("conflictPredictor:actions.retry") }));
		expect(start).toHaveBeenCalledWith("p1");
	});

	it("closes after a failure", () => {
		render(<ConflictPredictorDialog />);
		setPredictor({ phase: "error", error: "git failed" });
		const close = screen
			.getAllByRole("button", { name: tr("conflictPredictor:actions.close") })
			.find((element) => element.textContent === tr("conflictPredictor:actions.close"));
		fireEvent.click(close as HTMLElement);
		expect(useConflictPredictorStore.getState()).toMatchObject({ isOpen: false, error: null });
	});
});
