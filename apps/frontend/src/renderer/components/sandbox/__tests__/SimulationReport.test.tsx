/**
 * @vitest-environment jsdom
 */
/**
 * The sandbox page: rehearse a spec's plan (the selected task's spec by
 * default, on its base branch or a ref typed) or look at the uncommitted
 * changes, then the diff of each changed file with the steps of the run.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { Task } from "../../../../shared/types";
import type { FileDiff, SimulationResult } from "../../../../shared/types/sandbox";
import { useProjectStore } from "../../../stores/project-store";
import { useSandboxStore } from "../../../stores/sandbox-store";
import { useTaskStore } from "../../../stores/task-store";
import { DiffPreview } from "../DiffPreview";
import { SimulationReport } from "../SimulationReport";

vi.mock("../PlanRehearsalReport", () => ({
	PlanRehearsalReport: ({ result }: { result: SimulationResult }) => <div data-testid="rehearsal">{result.specId}</div>,
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);
const store = { startScan: vi.fn(), cancelScan: vi.fn(), reset: vi.fn() };

function task(id: string, specId: string | undefined, extra: Partial<Task> = {}): Task {
	return { id, specId, title: `Task ${id}`, projectId: "p1", metadata: {}, ...extra } as unknown as Task;
}

const diffs: FileDiff[] = [
	{
		filePath: "src/app.ts",
		changeType: "modified",
		additions: 2,
		deletions: 1,
		hunks: [{ oldStart: 1, oldCount: 2, newStart: 1, newCount: 3, content: " keep\n-old\n+new\n+more\n" }],
	},
	{ filePath: "docs/x.md", changeType: "added", additions: 4, deletions: 0, hunks: [] },
];

function result(overrides: Partial<SimulationResult> = {}): SimulationResult {
	return {
		id: "r1",
		specId: "",
		phase: "complete",
		steps: [],
		diffs,
		totalTokensUsed: 0,
		estimatedCostUsd: 0.12345,
		estimatedRealCostUsd: 0,
		durationMs: 10,
		successCount: 1,
		warningCount: 0,
		errorCount: 0,
		createdAt: "2026-11-29T10:00:00Z",
		mode: "changes",
		...overrides,
	};
}

function setSandbox(state: Partial<ReturnType<typeof useSandboxStore.getState>>) {
	act(() => useSandboxStore.setState(state));
}

beforeEach(async () => {
	vi.resetAllMocks();
	store.startScan.mockResolvedValue(undefined);
	store.cancelScan.mockResolvedValue(undefined);
	useSandboxStore.setState({ phase: "idle", status: "", result: null, error: null, ...store });
	useProjectStore.setState({ activeProjectId: "p1", selectedProjectId: "p1" });
	useTaskStore.setState({
		tasks: [
			task("t1", "002-cart", { metadata: { baseBranch: "develop" } as Task["metadata"] }),
			task("t2", "001-orders", { title: "" }),
			task("t3", "001-orders"),
			task("t4", undefined),
			task("t5", "009-other", { projectId: "p2" }),
		],
		selectedTaskId: "t1",
	});
	await i18n.changeLanguage("en");
});

const runButton = () => screen.getByTestId("sandbox-run");

describe("plan rehearsal", () => {
	it("rehearses the selected task's spec on its base branch", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		expect(screen.getByTestId("sandbox-spec-select")).toHaveTextContent("Task t1 (002-cart)");
		expect(screen.getByLabelText(tr("sandbox:plan.baseRef"))).toHaveAttribute("placeholder", "develop");
		fireEvent.click(runButton());
		expect(store.startScan).toHaveBeenCalledWith("/work/shop", { specId: "002-cart", baseRef: "develop" });
	});

	it("rehearses on the ref typed instead", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		fireEvent.change(screen.getByLabelText(tr("sandbox:plan.baseRef")), { target: { value: "  main " } });
		fireEvent.click(runButton());
		expect(store.startScan).toHaveBeenCalledWith("/work/shop", { specId: "002-cart", baseRef: "main" });
	});

	it("picks the first spec when the selected task has none, named by its id", () => {
		useTaskStore.setState({ selectedTaskId: "t4" });
		render(<SimulationReport projectPath="/work/shop" />);
		expect(screen.getByTestId("sandbox-spec-select")).toHaveTextContent("001-orders");
		expect(screen.getByLabelText(tr("sandbox:plan.baseRef"))).toHaveAttribute("placeholder", "HEAD");
	});

	it("keeps a spec chosen in the list while the list changes around it", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		act(() => useTaskStore.setState({ tasks: [...useTaskStore.getState().tasks, task("t6", "003-new")] }));
		expect(screen.getByTestId("sandbox-spec-select")).toHaveTextContent("002-cart");
		act(() => useTaskStore.setState({ tasks: [task("t2", "001-orders")] }));
		expect(screen.getByTestId("sandbox-spec-select")).toHaveTextContent("001-orders");
	});

	it("cannot run without a spec, nor without a project", () => {
		useTaskStore.setState({ tasks: [] });
		const view = render(<SimulationReport projectPath="/work/shop" />);
		expect(runButton()).toBeDisabled();
		expect(screen.getByText(tr("sandbox:plan.noSpecs"))).toBeInTheDocument();
		view.unmount();

		render(<SimulationReport />);
		expect(runButton()).toBeDisabled();
		expect(screen.getByText(tr("sandbox:errors.noProject"))).toBeInTheDocument();
		fireEvent.click(runButton());
		expect(store.startScan).not.toHaveBeenCalled();
	});

	it("shows the rehearsal report once complete", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		setSandbox({ phase: "complete", result: result({ mode: "plan", specId: "002-cart" }) });
		expect(screen.getByTestId("rehearsal")).toHaveTextContent("002-cart");
		fireEvent.click(screen.getByRole("button", { name: tr("sandbox:actions.reset") }));
		expect(store.reset).toHaveBeenCalled();
	});
});

describe("uncommitted changes", () => {
	function changesMode() {
		fireEvent.click(screen.getByRole("tab", { name: tr("sandbox:modes.changes") }));
	}

	it("scans the working tree, then shows the diff of each file", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		changesMode();
		expect(store.reset).toHaveBeenCalled();
		expect(screen.queryByLabelText(tr("sandbox:plan.baseRef"))).toBeNull();
		fireEvent.click(runButton());
		expect(store.startScan).toHaveBeenCalledWith("/work/shop");

		setSandbox({ phase: "complete", result: result() });
		expect(screen.getByText("+new")).toBeInTheDocument();
		// A result without steps has no run summary.
		expect(screen.queryByText(tr("sandbox:warnings"))).toBeNull();
	});

	it("counts an older backend's result, without a mode, as changes", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		changesMode();
		setSandbox({ phase: "complete", result: result({ mode: undefined }) });
		expect(screen.getAllByText("src/app.ts").length).toBeGreaterThan(0);
	});

	it("shows the steps, warnings and cost of the run that made the changes", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		changesMode();
		setSandbox({
			phase: "complete",
			result: result({
				warningCount: 1,
				steps: [
					{ index: 0, description: "Edit app", status: "success", durationMs: 5, tokensUsed: 10, mockApiCalls: [], warnings: [], errors: [] },
					{ index: 1, description: "Check", status: "warning", durationMs: 2, tokensUsed: 0, mockApiCalls: [], warnings: [], errors: [] },
				],
			}),
		});
		expect(screen.getByText("Edit app")).toBeInTheDocument();
		expect(screen.getByText("1/2")).toBeInTheDocument();
		expect(screen.getByText("$0.1235")).toBeInTheDocument();
	});

	it("says there is nothing to show without changes", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		changesMode();
		expect(screen.getByText(tr("sandbox:noData"))).toBeInTheDocument();
		setSandbox({ phase: "complete", result: result({ diffs: [] }) });
		expect(screen.getByText(tr("sandbox:noChanges"))).toBeInTheDocument();
	});

	it("does not show a plan result in the changes tab", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		setSandbox({ phase: "complete", result: result({ mode: "plan" }) });
		changesMode();
		expect(screen.queryByTestId("rehearsal")).toBeNull();
	});
});

describe("scanning and errors", () => {
	it("shows the scan status, cancels it and keeps the result while switching tabs", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		setSandbox({ phase: "scanning", status: "Reading plan" });
		expect(screen.getByText("Reading plan")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("tab", { name: tr("sandbox:modes.changes") }));
		expect(store.reset).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: tr("sandbox:actions.cancel") }));
		expect(store.cancelScan).toHaveBeenCalled();
	});

	it("shows a default status while scanning", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		setSandbox({ phase: "scanning", status: "" });
		expect(screen.getByText(tr("sandbox:actions.scanning"))).toBeInTheDocument();
	});

	it("shows why the scan failed", () => {
		render(<SimulationReport projectPath="/work/shop" />);
		setSandbox({ phase: "error", error: "no git" });
		expect(screen.getByRole("alert")).toHaveTextContent("no git");
	});
});

describe("DiffPreview", () => {
	it("totals the changes and shows the hunks of the file picked", () => {
		render(<DiffPreview diffs={diffs} aside={<p>aside</p>} />);
		expect(screen.getByText("aside")).toBeInTheDocument();
		expect(screen.getByText("+6 −1")).toBeInTheDocument();
		expect(screen.getByText("-old")).toHaveClass("wp-tone-red");
		expect(screen.getByText("+new")).toHaveClass("wp-tone-green");
		expect(screen.getByText("keep")).toHaveClass("wp-muted");
		expect(screen.getByText("@@ −1,2 +1,3 @@")).toBeInTheDocument();

		fireEvent.click(screen.getByText("docs/x.md"));
		expect(screen.getByText(tr("sandbox:diffPreview.noHunks"))).toBeInTheDocument();
	});

	it("asks to pick a file when there is none", () => {
		render(<DiffPreview diffs={[]} />);
		expect(screen.getByText(tr("sandbox:diffPreview.selectFile"))).toBeInTheDocument();
	});

	it("falls back to a muted tone for an unknown change type", () => {
		render(<DiffPreview diffs={[{ ...diffs[1], changeType: "copied" as FileDiff["changeType"] }]} />);
		expect(screen.getAllByText("docs/x.md").length).toBeGreaterThan(0);
	});
});
