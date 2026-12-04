/**
 * @vitest-environment jsdom
 */
/**
 * The project dashboard on this computer: its figures in the app's language
 * (costs in euros in French), the empty sections of a new project, a reload
 * when the snapshot file changes, what it says when loading fails, and the
 * JSON and CSV exports.
 *
 * A server project's dashboard is in server-workspace-views.test.tsx.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../shared/i18n";
import type { DashboardSnapshot } from "../../../shared/types";
import { useProjectStore } from "../../stores/project-store";
import { DashboardMetrics } from "../DashboardMetrics";

vi.mock("../../lib/currency", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../lib/currency")>()),
	getEurRate: vi.fn(async () => 0.5),
}));

const PROJECT = "/repo/shop";
const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

const snapshot = {
	tasks_by_status: { completed: 6, in_progress: 2, odd_state: 2 },
	avg_completion_by_complexity: { Simple: 1800, large: 7200, Exotic: 60 },
	qa_first_pass_rate: 66.66,
	qa_avg_score: 8.25,
	total_tokens: 1234567,
	tokens_by_provider: { openai: 1000, anthropic: 4000 },
	total_cost: 2,
	cost_by_model: { haiku: 0.5, opus: 1.5 },
	merge_auto_count: 3,
	merge_manual_count: 1,
} as DashboardSnapshot;

const api = {
	getDashboardSnapshot: vi.fn(),
	onDashboardSnapshotUpdated: vi.fn(),
};
let notify: (path: string) => void = () => undefined;
const unsubscribe = vi.fn();

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(globalThis.electronAPI, api);
	api.getDashboardSnapshot.mockResolvedValue({ success: true, snapshot });
	api.onDashboardSnapshotUpdated.mockImplementation((listener: (path: string) => void) => {
		notify = listener;
		return unsubscribe;
	});
	useProjectStore.setState({ projects: [{ id: "p1", name: "Shop", path: PROJECT } as never] });
});
afterEach(() => i18n.changeLanguage("en"));

async function renderDashboard() {
	const view = render(<DashboardMetrics projectPath={PROJECT} />);
	await screen.findByText(tr("dashboard:sections.costByModel"));
	await waitFor(() => expect(screen.queryByText(tr("dashboard:loading"))).toBeNull());
	return view;
}

describe("the figures", () => {
	it("shows tasks, QA, tokens, costs and merges in English", async () => {
		await renderDashboard();
		expect(api.getDashboardSnapshot).toHaveBeenCalledWith(PROJECT);
		expect(screen.getByText(tr("dashboard:kpi.totalTasks.completed", { count: 6 }))).toBeInTheDocument();
		expect(screen.getByText("66.7%")).toBeInTheDocument();
		expect(screen.getByText(tr("dashboard:kpi.qaFirstPassRate.avgScore", { score: "8.3" }))).toBeInTheDocument();
		expect(screen.getByText("1,234,567")).toBeInTheDocument();
		expect(screen.getByText(tr("dashboard:kpi.totalTokens.totalCost", { cost: "$2.0000" }))).toBeInTheDocument();
		expect(screen.getAllByText("75%").length).toBeGreaterThan(0);
		expect(screen.getByText(tr("dashboard:status.completed"))).toBeInTheDocument();
		// A status without a label reads as words.
		expect(screen.getByText("odd state")).toBeInTheDocument();
		expect(screen.getByText(tr("dashboard:complexity.simple"))).toBeInTheDocument();
		expect(screen.getByText("Exotic")).toBeInTheDocument();
		expect(screen.getByText("30m")).toBeInTheDocument();
		expect(screen.getByText("2.0h")).toBeInTheDocument();
		// Models by cost, largest first, with their share.
		const shares = screen.getAllByText(/\$\d\.\d{4}/).map((node) => node.textContent);
		expect(shares).toContain(tr("dashboard:costShare", { cost: "$1.5000", pct: "75" }));
		expect(screen.getByText("4,000")).toBeInTheDocument();
		expect(screen.getByText(tr("dashboard:subtitle"))).toBeInTheDocument();
	});

	it("writes numbers and costs the French way", async () => {
		await i18n.changeLanguage("fr");
		await renderDashboard();
		expect(screen.getByText((1234567).toLocaleString("fr"), { normalizer: (text) => text })).toBeInTheDocument();
		await waitFor(() =>
			expect(screen.getByText(tr("dashboard:kpi.totalTokens.totalCost", { cost: "1.0000\u00a0€" }), { normalizer: (text) => text })).toBeInTheDocument(),
		);
	});

	it("shows the empty sections of a project with nothing yet, an older snapshot included", async () => {
		api.getDashboardSnapshot.mockResolvedValue({
			success: true,
			snapshot: {
				tasks_by_status: null,
				avg_completion_by_complexity: null,
				cost_by_model: { idle: 0 },
				tokens_by_provider: { none: 0 },
				// A partial server answer: nulls read as zero.
				total_tokens: null,
				total_cost: null,
				qa_first_pass_rate: null,
				qa_avg_score: null,
				merge_auto_count: null,
				merge_manual_count: null,
			},
		});
		await renderDashboard();
		expect(screen.getByText(tr("dashboard:empty.noTasks"))).toBeInTheDocument();
		expect(screen.getByText(tr("dashboard:empty.noCompletionData"))).toBeInTheDocument();
		expect(screen.getByText(tr("dashboard:costShare", { cost: "$0.0000", pct: "0" }))).toBeInTheDocument();
		expect(screen.getAllByText("0%").length).toBeGreaterThan(0);
		expect(screen.getByText("0.0%")).toBeInTheDocument();
		expect(screen.getByText(tr("dashboard:kpi.totalTokens.totalCost", { cost: "$0.0000" }))).toBeInTheDocument();
	});

	it("shows nothing but empty sections when the answer has no snapshot", async () => {
		api.getDashboardSnapshot.mockResolvedValue({ success: true });
		await renderDashboard();
		expect(screen.getByText(tr("dashboard:empty.noCostData"))).toBeInTheDocument();
		expect(screen.getByText(tr("dashboard:empty.noTokenData"))).toBeInTheDocument();
	});
});

describe("loading", () => {
	it("reloads when this project's snapshot changes, not another's, and stops listening when it closes", async () => {
		const view = await renderDashboard();
		expect(api.getDashboardSnapshot).toHaveBeenCalledTimes(1);
		act(() => notify("/repo/other"));
		expect(api.getDashboardSnapshot).toHaveBeenCalledTimes(1);
		act(() => notify(PROJECT));
		await waitFor(() => expect(api.getDashboardSnapshot).toHaveBeenCalledTimes(2));
		fireEvent.click(screen.getByRole("button", { name: tr("common:buttons.refresh") }));
		await waitFor(() => expect(api.getDashboardSnapshot).toHaveBeenCalledTimes(3));
		view.unmount();
		expect(unsubscribe).toHaveBeenCalled();
	});

	it.each([
		[{ success: false, error: "snapshot unreadable" }, "snapshot unreadable"],
		[{ success: false }, "dashboard:errors.loadFailed"],
	])("says why it could not load %o", async (answer, message) => {
		api.getDashboardSnapshot.mockResolvedValue(answer);
		render(<DashboardMetrics projectPath={PROJECT} />);
		expect(await screen.findByRole("alert")).toHaveTextContent(tr(message));
	});

	it("says it could not load when the call throws", async () => {
		api.getDashboardSnapshot.mockRejectedValue(new Error("ipc down"));
		render(<DashboardMetrics projectPath={PROJECT} />);
		expect(await screen.findByRole("alert")).toHaveTextContent(tr("dashboard:errors.loadFailed"));
	});
});

describe("exporting", () => {
	let saved: { name: string; blob: Blob }[] = [];

	beforeEach(() => {
		saved = [];
		let current: Blob | null = null;
		Object.assign(URL, {
			createObjectURL: vi.fn((blob: Blob) => {
				current = blob;
				return "blob:dashboard";
			}),
			revokeObjectURL: vi.fn(),
		});
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
			if (current) saved.push({ name: this.download, blob: current });
		});
	});

	it("saves the snapshot as JSON and as CSV", async () => {
		await renderDashboard();
		fireEvent.click(screen.getByRole("button", { name: tr("dashboard:export.json") }));
		await waitFor(() => expect(saved).toHaveLength(1));
		expect(saved[0].name).toBe("dashboard-export.json");
		expect(saved[0].blob.type).toBe("application/json");
		expect(JSON.parse(await saved[0].blob.text())).toEqual(JSON.parse(JSON.stringify(snapshot)));
		fireEvent.click(screen.getByRole("button", { name: tr("dashboard:export.csv") }));
		await waitFor(() => expect(saved).toHaveLength(2));
		expect(saved[1].name).toBe("dashboard-export.csv");
		const csv = (await saved[1].blob.text()).split("\n");
		expect(csv[0]).toBe("metric,value");
		expect(csv).toContain("total_tokens,1234567");
		expect(csv).toContain("tasks_completed,6");
		expect(csv).toContain("tokens_anthropic,4000");
		expect(csv).toContain("cost_opus,1.5");
		expect(URL.revokeObjectURL).toHaveBeenCalledWith("blob:dashboard");
	});

	it("writes a CSV of an older snapshot without its maps", async () => {
		await renderDashboard();
		api.getDashboardSnapshot.mockResolvedValue({ success: true, snapshot: { total_tokens: 5 } });
		fireEvent.click(screen.getByRole("button", { name: tr("dashboard:export.csv") }));
		await waitFor(() => expect(saved).toHaveLength(1));
		expect((await saved[0].blob.text()).split("\n")).toHaveLength(7);
	});

	it.each([
		[{ success: false, error: "locked" }, "locked"],
		[{ success: true }, "dashboard:errors.exportFailed"],
	])("says why nothing was saved for %o", async (answer, message) => {
		await renderDashboard();
		api.getDashboardSnapshot.mockResolvedValue(answer);
		fireEvent.click(screen.getByRole("button", { name: tr("dashboard:export.json") }));
		expect(await screen.findByRole("alert")).toHaveTextContent(tr(message));
		expect(saved).toHaveLength(0);
	});

	it("says the export failed when the file cannot be made", async () => {
		await renderDashboard();
		vi.mocked(URL.createObjectURL).mockImplementation(() => {
			throw new Error("no blob");
		});
		fireEvent.click(screen.getByRole("button", { name: tr("dashboard:export.csv") }));
		expect(await screen.findByRole("alert")).toHaveTextContent(tr("dashboard:errors.exportFailed"));
	});
});
