/**
 * @vitest-environment jsdom
 */
/**
 * The notebook checker page: a scan run, cancelled and reset, the counts of
 * notebooks, cells and issues, then each notebook with its kernel, language,
 * cell summary and issues, worst first in its colour. Its details and the
 * metrics below have their own tests.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { NotebookIssue, ParsedNotebook } from "../../../../shared/types/notebook-agent";
import { useNotebookAgentStore } from "../../../stores/notebook-agent-store";
import { NotebookView } from "../NotebookView";

vi.mock("../NotebookDetails", () => ({
	NotebookDetails: ({ notebook }: { notebook: ParsedNotebook }) => <p>{`details of ${notebook.path}`}</p>,
}));
vi.mock("../NotebookMetrics", () => ({
	NotebookMetrics: ({ projectPath }: { projectPath?: string }) => <p>{`metrics of ${projectPath}`}</p>,
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`notebookAgent:${key}`, options);
const actions = { startScan: vi.fn(), cancelScan: vi.fn(), reset: vi.fn() };

const issue = (issueType: string, cellIndex: number, severity: string, suggestion = ""): NotebookIssue => ({
	issueType: issueType as NotebookIssue["issueType"],
	cellIndex,
	message: `${issueType} in cell ${cellIndex}`,
	severity,
	suggestion,
});

function notebook(path: string, issues: NotebookIssue[], extra: Partial<ParsedNotebook> = {}): ParsedNotebook {
	return { path, kernel: "python3", language: "python", totalCells: 10, codeCells: 6, markdownCells: 4, issues, ...extra };
}

const NOTEBOOKS = [
	notebook("analysis.ipynb", [issue("execution_error", 3, "error", "Fix the import"), issue("long_cell", 5, "warning")]),
	notebook("report.qmd", [issue("empty_plot", 1, "warning")], { kernel: "", language: "r", totalCells: 4, codeCells: 2, markdownCells: 2 }),
	notebook("clean.dib", [], { kernel: ".net-csharp", language: "", totalCells: 2, codeCells: 1, markdownCells: 1 }),
];

function setStore(state: Partial<ReturnType<typeof useNotebookAgentStore.getState>>) {
	act(() => useNotebookAgentStore.setState(state));
}

const stat = (label: string) => screen.getByText(label, { selector: ".wp-stat > span" }).parentElement?.textContent;
const panelOf = (path: string) => screen.getByTitle(path).closest(".wp-card") as HTMLElement;

beforeEach(() => {
	vi.clearAllMocks();
	act(() => {
		void i18n.changeLanguage("en");
	});
	useNotebookAgentStore.setState({ phase: "idle", status: "", notebooks: [], error: null, ...actions });
});

describe("running a scan", () => {
	it("asks for a project and keeps the scan disabled without one", () => {
		render(<NotebookView />);

		expect(screen.getByText(tr("errors.noProject"))).toBeTruthy();
		const run = screen.getByRole("button", { name: tr("actions.runScan") });
		expect(run).toHaveProperty("disabled", true);
		fireEvent.click(run);
		expect(actions.startScan).not.toHaveBeenCalled();
		expect(screen.getByText(tr("idleTitle"))).toBeTruthy();
	});

	it("scans the selected project", () => {
		render(<NotebookView projectPath="/repo" />);

		expect(screen.queryByText(tr("errors.noProject"))).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.runScan") }));
		expect(actions.startScan).toHaveBeenCalledWith("/repo");
	});

	it("shows the scan status, lets it be cancelled and hides the reset meanwhile", () => {
		setStore({ phase: "scanning", status: "Reading analysis.ipynb", notebooks: NOTEBOOKS });
		const { rerender } = render(<NotebookView projectPath="/repo" />);

		expect(screen.getByText("Reading analysis.ipynb")).toBeTruthy();
		expect(screen.queryByRole("button", { name: tr("actions.reset") })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.cancel") }));
		expect(actions.cancelScan).toHaveBeenCalled();

		setStore({ status: "", notebooks: [] });
		rerender(<NotebookView projectPath="/repo" />);
		expect(screen.getByText(tr("actions.scanning"))).toBeTruthy();
		expect(screen.queryByText(tr("idleTitle"))).toBeNull();
	});

	it("says why a scan failed", () => {
		setStore({ phase: "error", error: "jupyter missing" });
		render(<NotebookView projectPath="/repo" />);

		expect(screen.getByRole("alert").textContent).toBe(tr("errors.failed", { error: "jupyter missing" }));
	});

	it("says a finished scan found no notebook", () => {
		setStore({ phase: "complete" });
		render(<NotebookView projectPath="/repo" />);

		expect(screen.getByText(tr("emptyTitle"))).toBeTruthy();
	});
});

describe("the notebooks found", () => {
	it("counts the notebooks, their cells and their issues, then resets", () => {
		setStore({ phase: "complete", notebooks: NOTEBOOKS });
		render(<NotebookView projectPath="/repo" />);

		expect(stat(tr("notebooks"))).toContain("3");
		expect(stat(tr("totalCells"))).toContain("16");
		expect(stat(tr("issues"))).toContain("3");
		expect(screen.getByText("metrics of /repo")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.reset") }));
		expect(actions.reset).toHaveBeenCalled();
	});

	it("colours each notebook by its worst issue and shows its kernel and language", () => {
		setStore({ phase: "complete", notebooks: NOTEBOOKS });
		render(<NotebookView projectPath="/repo" />);

		expect(panelOf("analysis.ipynb").className).toContain("wp-tone-red");
		expect(panelOf("report.qmd").className).toContain("wp-tone-amber");
		expect(panelOf("clean.dib").className).toContain("wp-tone-green");
		expect(screen.getByText("python3")).toBeTruthy();
		expect(screen.getByText("r")).toBeTruthy();
		expect(screen.getByText(".net-csharp")).toBeTruthy();
		expect(screen.getByText(tr("cellSummary", { total: 4, code: 2, markdown: 2 }))).toBeTruthy();
		expect(screen.getByText("details of clean.dib")).toBeTruthy();
	});

	it("lists each issue with its severity, cell, type, message and suggestion", () => {
		setStore({ phase: "complete", notebooks: NOTEBOOKS });
		render(<NotebookView projectPath="/repo" />);

		expect(screen.getByText(tr("severities.error"))).toBeTruthy();
		expect(screen.getAllByText(tr("severities.warning"))).toHaveLength(2);
		expect(screen.getByText(`${tr("cellIndex", { index: 3 })} · ${tr("issueTypes.execution_error")}`)).toBeTruthy();
		expect(screen.getByText("execution_error in cell 3")).toBeTruthy();
		expect(screen.getByText("Fix the import")).toBeTruthy();
		expect(screen.getByText(tr("noIssues"))).toBeTruthy();
	});

	it("names an unknown severity or issue type as it came, and counts no issue in green", () => {
		setStore({
			phase: "complete",
			notebooks: [notebook("odd.ipynb", [issue("gpu_leak", 2, "hint")]), notebook("ok.ipynb", [])],
		});
		const { rerender } = render(<NotebookView projectPath="/repo" />);

		expect(screen.getByText("hint")).toBeTruthy();
		expect(screen.getByText(`${tr("cellIndex", { index: 2 })} · gpu_leak`)).toBeTruthy();

		setStore({ notebooks: [notebook("ok.ipynb", [])] });
		rerender(<NotebookView projectPath="/repo" />);
		expect(screen.getByText(tr("issues"), { selector: ".wp-stat > span" }).closest(".wp-stat")?.className).toContain(
			"wp-tone-green",
		);
	});
});
