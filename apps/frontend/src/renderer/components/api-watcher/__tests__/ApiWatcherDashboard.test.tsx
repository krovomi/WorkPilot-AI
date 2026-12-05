/**
 * @vitest-environment jsdom
 */
/**
 * The API contract watcher page: a comparison with a target branch or a saved
 * baseline, run and cancelled, then a baseline diff counted and filtered by
 * category with its migration guide; a branch report goes to its own
 * component (BranchReport.test.tsx).
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ApiWatcherResult } from "../../../../preload/api/modules/api-watcher-api";
import i18n from "../../../../shared/i18n";
import type { ContractChange } from "../../../../shared/types/api-watcher";
import { useApiWatcherStore } from "../../../stores/api-watcher-store";
import { ApiWatcherDashboard } from "../ApiWatcherDashboard";

vi.mock("../BranchReport", async (importOriginal) => ({
	...(await importOriginal<typeof import("../BranchReport")>()),
	BranchReport: ({ guide }: { guide: string }) => <p>{`branch report, guide ${guide}`}</p>,
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`apiWatcher:${key}`, options);
const actions = { startScan: vi.fn(), cancelScan: vi.fn(), reset: vi.fn() };

const change = (category: ContractChange["category"], path: string): ContractChange => ({
	changeType: "endpoint_removed" as ContractChange["changeType"],
	category,
	path,
	description: `${path} changed`,
});

function result(extra: Partial<ApiWatcherResult> = {}): ApiWatcherResult {
	return {
		diff: {
			oldVersion: "1.0",
			newVersion: "2.0",
			format: "openapi",
			changes: [change("breaking", "/orders"), change("non_breaking", "/cart"), change("non_breaking", "/users")],
			breakingCount: 1,
			potentiallyBreakingCount: 0,
			nonBreakingCount: 2,
		},
		migrationGuideMarkdown: "# Move to /v2",
		summary: "One endpoint removed",
		...extra,
	};
}

function setStore(state: Partial<ReturnType<typeof useApiWatcherStore.getState>>) {
	act(() => useApiWatcherStore.setState(state));
}

beforeEach(() => {
	vi.clearAllMocks();
	useApiWatcherStore.setState({ phase: "idle", status: "", result: null, error: null, ...actions });
});

describe("running a comparison", () => {
	it("compares with the target branch typed, or saves a baseline", () => {
		render(<ApiWatcherDashboard projectPath="/repo/api" />);
		expect(screen.getByText(tr("idleTitle"))).toBeInTheDocument();
		fireEvent.change(screen.getByRole("textbox", { name: tr("branch.targetLabel") }), { target: { value: " release/2 " } });
		fireEvent.click(screen.getByRole("button", { name: tr("actions.compareBranch") }));
		expect(actions.startScan).toHaveBeenCalledWith("/repo/api", false, "release/2");
		fireEvent.click(screen.getByRole("button", { name: tr("actions.saveBaseline") }));
		expect(actions.startScan).toHaveBeenCalledWith("/repo/api", true);
	});

	it("asks for a project first", () => {
		render(<ApiWatcherDashboard />);
		expect(screen.getByText(tr("errors.noProject"))).toBeInTheDocument();
		expect(screen.getByRole("button", { name: tr("actions.compareBranch") })).toBeDisabled();
		expect(screen.getByRole("button", { name: tr("actions.saveBaseline") })).toBeDisabled();
	});

	it("follows the scan and cancels it", () => {
		render(<ApiWatcherDashboard projectPath="/repo/api" />);
		setStore({ phase: "scanning" });
		expect(screen.getByText(tr("actions.scanning"))).toBeInTheDocument();
		expect(screen.queryByText(tr("idleTitle"))).toBeNull();
		setStore({ status: "Reading openapi.yaml" });
		expect(screen.getByText("Reading openapi.yaml")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.cancel") }));
		expect(actions.cancelScan).toHaveBeenCalled();
	});

	it("says why it failed", () => {
		render(<ApiWatcherDashboard projectPath="/repo/api" />);
		setStore({ phase: "error", error: "no contract" });
		expect(screen.getByRole("alert")).toHaveTextContent(tr("errors.failed", { error: "no contract" }));
	});
});

describe("a baseline diff", () => {
	it("counts the changes by category, filters them and shows the guide", () => {
		render(<ApiWatcherDashboard projectPath="/repo/api" />);
		setStore({ phase: "complete", result: result() });
		expect(screen.getByText(tr("changesDetected", { count: 3 }))).toBeInTheDocument();
		expect(screen.getByText("OpenAPI")).toBeInTheDocument();
		expect(screen.getByText("One endpoint removed")).toBeInTheDocument();
		expect(screen.getByText("# Move to /v2")).toBeInTheDocument();
		expect(screen.getByText("/orders changed")).toBeInTheDocument();
		// No chip for a category without changes.
		expect(screen.queryByRole("button", { name: new RegExp(tr("categories.potentiallyBreaking")) })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: new RegExp(tr("categories.nonBreaking")) }));
		expect(screen.queryByText("/orders changed")).toBeNull();
		expect(screen.getByText("/users changed")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: new RegExp(tr("allCategories")) }));
		expect(screen.getByText("/orders changed")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.reset") }));
		expect(actions.reset).toHaveBeenCalled();
	});

	it("says when nothing changed, without a format, summary or guide", () => {
		render(<ApiWatcherDashboard projectPath="/repo/api" />);
		setStore({
			phase: "complete",
			result: result({
				diff: { oldVersion: "", newVersion: "", format: "unknown", changes: [], breakingCount: 0, potentiallyBreakingCount: 0, nonBreakingCount: 0 },
				migrationGuideMarkdown: "",
				summary: "",
			}),
		});
		expect(screen.getByText(tr("noChanges"))).toBeInTheDocument();
		expect(screen.queryByText(tr("migrationGuide"))).toBeNull();
		expect(screen.queryByRole("button", { name: new RegExp(tr("allCategories")) })).toBeNull();
	});

	it("hands a branch report to its own view", () => {
		render(<ApiWatcherDashboard projectPath="/repo/api" />);
		setStore({ phase: "complete", result: result({ report: {} as ApiWatcherResult["report"] }) });
		expect(screen.getByText("branch report, guide # Move to /v2")).toBeInTheDocument();
	});
});
