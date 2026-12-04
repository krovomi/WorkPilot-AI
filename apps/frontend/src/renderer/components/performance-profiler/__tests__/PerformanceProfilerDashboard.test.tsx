/**
 * @vitest-environment jsdom
 */
/**
 * The performance profiler page: an analysis of the active project run (with
 * or without the safe fixes applied) and cancelled, its phases and output,
 * then the summary, the benchmarks, the bottlenecks by type and severity and
 * the optimizations with their effort and implementation.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PerformanceProfilerResult } from "../../../../main/performance-profiler-service";
import i18n from "../../../../shared/i18n";
import type { Project } from "../../../../shared/types";
import { usePerformanceProfilerStore } from "../../../stores/performance-profiler-store";
import { useProjectStore } from "../../../stores/project-store";
import { PerformanceProfilerDashboard } from "../PerformanceProfilerDashboard";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`performanceProfiler:${key}`, options);
const api = { startPerformanceProfiling: vi.fn(), cancelPerformanceProfiling: vi.fn() };

type Report = PerformanceProfilerResult["report"];
const bottleneck = (extra: Partial<Report["bottlenecks"][number]>): Report["bottlenecks"][number] => ({
	bottleneck_id: "b",
	file_path: "src/orders.ts",
	line_start: 42,
	line_end: 50,
	type: "n_plus_one_query",
	severity: "critical",
	description: "One query per order",
	estimated_impact: "",
	code_snippet: "",
	...extra,
});

function result(extra: Partial<Report> = {}): PerformanceProfilerResult {
	return {
		status: "ok",
		report: {
			project_dir: "/repo",
			bottlenecks: [
				bottleneck({}),
				bottleneck({ type: "large_bundle", severity: "high", description: "Bundle of 4 MB", file_path: "vite.config.ts", line_start: 0 }),
				bottleneck({ type: "gpu_stall", severity: "weird", description: "Unknown kind", file_path: "" }),
			],
			suggestions: [
				{ suggestion_id: "s1", bottleneck_id: "b", title: "Batch the orders", description: "Use one IN query", implementation: "SELECT * FROM orders WHERE id IN (...)", estimated_improvement: "10x faster", effort: "low", auto_implementable: true },
				{ suggestion_id: "s2", bottleneck_id: "b", title: "Split the bundle", description: "Lazy routes", implementation: "", estimated_improvement: "", effort: "epic", auto_implementable: false },
			],
			benchmarks: [
				{ name: "list orders", duration_ms: 123.456, memory_mb: 0, timestamp: "" },
				{ name: "cold start", duration_ms: null as unknown as number, memory_mb: 0, timestamp: "" },
			],
			summary: { total_bottlenecks: 3, critical_count: 1, high_count: 1, medium_count: 0, low_count: 0, total_suggestions: 2, auto_implementable_suggestions: 1 },
			generated_at: "",
			...extra,
		} as Report,
	} as PerformanceProfilerResult;
}

function setStore(state: Partial<ReturnType<typeof usePerformanceProfilerStore.getState>>) {
	act(() => usePerformanceProfilerStore.setState(state));
}

const stat = (label: string) => screen.getByText(label, { selector: ".wp-stat > span" }).closest(".wp-stat") as HTMLElement;

beforeEach(() => {
	vi.clearAllMocks();
	act(() => {
		void i18n.changeLanguage("en");
	});
	Object.assign(globalThis.electronAPI, api);
	useProjectStore.setState({ projects: [{ id: "p1", name: "Shop", path: "/repo" } as Project], activeProjectId: "p1" });
	usePerformanceProfilerStore.setState({
		phase: "idle",
		status: "",
		streamingOutput: "",
		result: null,
		implementationResult: null,
		error: null,
		autoImplement: false,
	});
});

describe("running an analysis", () => {
	it("analyses the active project, with the safe fixes applied when asked", () => {
		render(<PerformanceProfilerDashboard />);

		expect(screen.getByText("/repo")).toBeTruthy();
		expect(screen.getAllByText(tr("empty.body")).length).toBe(2);
		fireEvent.click(screen.getByRole("checkbox"));
		expect(usePerformanceProfilerStore.getState().autoImplement).toBe(true);
		fireEvent.click(screen.getByRole("button", { name: tr("actions.analyze") }));

		expect(api.startPerformanceProfiling).toHaveBeenCalledWith(expect.objectContaining({ projectDir: "/repo" }));
		expect(usePerformanceProfilerStore.getState().phase).toBe("profiling");
	});

	it("needs an active project", () => {
		useProjectStore.setState({ activeProjectId: null });
		render(<PerformanceProfilerDashboard />);

		expect(screen.getByText("—")).toBeTruthy();
		expect(screen.getByRole("button", { name: tr("actions.analyze") })).toHaveProperty("disabled", true);
	});

	it("follows the phases and the output, locks the option and can be cancelled", () => {
		setStore({ phase: "analyzing", status: tr("phases.analyzing"), streamingOutput: "bench: list orders" });
		const { rerender } = render(<PerformanceProfilerDashboard />);

		expect(screen.getAllByText(tr("phases.analyzing")).length).toBeGreaterThan(0);
		expect(screen.getByText("bench: list orders")).toBeTruthy();
		expect(screen.getByRole("checkbox")).toHaveProperty("disabled", true);

		setStore({ status: "Timing list orders" });
		rerender(<PerformanceProfilerDashboard />);
		expect(screen.getByText("Timing list orders")).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: tr("actions.cancel") }));
		expect(api.cancelPerformanceProfiling).toHaveBeenCalled();
		expect(usePerformanceProfilerStore.getState().phase).toBe("idle");
	});

	it("keeps the output of a run that stopped before the end, and shows its error", () => {
		setStore({ phase: "error", streamingOutput: "Traceback ...", error: "profiler crashed" });
		render(<PerformanceProfilerDashboard />);

		expect(screen.getByText("Traceback ...")).toBeTruthy();
		expect(screen.getByRole("alert").textContent).toBe("profiler crashed");
	});
});

describe("the analysis report", () => {
	it("sums up the bottlenecks, the critical and high ones, and the optimizations", () => {
		setStore({ phase: "complete", result: result(), streamingOutput: "done" });
		render(<PerformanceProfilerDashboard />);

		expect(stat(tr("summary.bottlenecks")).textContent).toContain("3");
		expect(stat(tr("summary.critical")).className).toContain("wp-tone-red");
		expect(stat(tr("summary.highPriority")).className).toContain("wp-tone-orange");
		expect(stat(tr("summary.optimizations")).textContent).toContain("2");
		expect(screen.queryByText("done")).toBeNull();
		expect(screen.getByRole("button", { name: tr("actions.reanalyze") })).toBeTruthy();
	});

	it("lists the benchmarks, with a duration or not available", () => {
		setStore({ phase: "complete", result: result() });
		render(<PerformanceProfilerDashboard />);

		expect(screen.getByText("123.5ms")).toBeTruthy();
		expect(screen.getByText(tr("results.notAvailable"))).toBeTruthy();
	});

	it("shows each bottleneck with its type, severity and place", () => {
		setStore({ phase: "complete", result: result() });
		render(<PerformanceProfilerDashboard />);

		expect(screen.getByText(tr("results.bottlenecks", { count: 3 }))).toBeTruthy();
		expect(screen.getByText(tr("types.n_plus_one_query"))).toBeTruthy();
		expect(screen.getByText("src/orders.ts:42")).toBeTruthy();
		expect(screen.getByText("vite.config.ts")).toBeTruthy();
		expect(screen.getByText(tr("severity.high"))).toBeTruthy();
		expect(screen.getByText("gpu stall")).toBeTruthy();
		expect(screen.getByText("weird")).toBeTruthy();
	});

	it("shows each optimization with its effort, gain and implementation", () => {
		setStore({ phase: "complete", result: result() });
		render(<PerformanceProfilerDashboard />);

		expect(screen.getByText(tr("results.optimizations", { count: 2 }))).toBeTruthy();
		expect(screen.getByText(tr("effort.low"))).toBeTruthy();
		expect(screen.getByText("epic")).toBeTruthy();
		expect(screen.getByText("↑ 10x faster")).toBeTruthy();
		expect(screen.getAllByText(tr("results.viewImplementation"))).toHaveLength(1);
		expect(screen.getByText(/WHERE id IN/)).toBeTruthy();
	});

	it("says no bottleneck was found, in green, and that the safe fixes were applied", () => {
		setStore({
			phase: "complete",
			result: result({
				bottlenecks: [],
				suggestions: [],
				benchmarks: [],
				summary: { ...result().report.summary, total_bottlenecks: 0, total_suggestions: 0 },
			}),
			implementationResult: { applied: 1 },
		});
		render(<PerformanceProfilerDashboard />);

		expect(screen.getByText(tr("results.noBottlenecks"))).toBeTruthy();
		expect(stat(tr("summary.critical")).className).toContain("wp-tone-green");
		expect(stat(tr("summary.highPriority")).className).toContain("wp-tone-green");
		expect(screen.getByText(tr("results.autoImplemented"))).toBeTruthy();
		expect(screen.getByText(tr("emptyFixes"))).toBeTruthy();
		expect(screen.queryByText(tr("results.benchmarks"))).toBeNull();
	});

	it("names bottleneck types in French", async () => {
		setStore({ phase: "complete", result: result() });
		await act(() => i18n.changeLanguage("fr"));
		render(<PerformanceProfilerDashboard />);

		expect(screen.getByText("Requêtes N+1")).toBeTruthy();
	});
});
