/**
 * @vitest-environment jsdom
 */
/**
 * Context Mesh, which compares the projects registered with it: add or remove
 * the open project, run or stop the analysis (two projects at least), then
 * one tab per finding: projects, patterns, handbook, skill transfers and
 * recommendations, each with its own actions.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { useContextMeshStore } from "../../../stores/context-mesh-store";
import { useProjectStore } from "../../../stores/project-store";
import { ContextMeshDashboard } from "../ContextMeshDashboard";

const h = vi.hoisted(() => ({
	loadAllContextMeshData: vi.fn(),
	registerProject: vi.fn(),
	unregisterProject: vi.fn(),
	startContextMeshAnalysis: vi.fn(),
	stopContextMeshAnalysis: vi.fn(),
	deletePattern: vi.fn(),
	deleteHandbookEntry: vi.fn(),
	updateSkillTransferStatus: vi.fn(),
	updateRecommendationStatus: vi.fn(),
}));

vi.mock("../../../stores/context-mesh-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../stores/context-mesh-store")>()),
	...h,
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

const project = (path: string, extra: Record<string, unknown> = {}) => ({
	project_path: path,
	project_name: path.split("/").pop(),
	pattern_count: 2,
	last_analyzed_at: "2026-11-02T10:00:00Z",
	tech_stack: ["react"],
	languages: ["typescript"],
	...extra,
});

function setStore(state: Record<string, unknown>) {
	act(() => useContextMeshStore.setState(state as never));
}

beforeEach(async () => {
	vi.clearAllMocks();
	useContextMeshStore.setState({
		phase: "idle",
		activeTab: "overview",
		status: "",
		streamingOutput: "",
		projects: [],
		patterns: [],
		handbookEntries: [],
		skillTransfers: [],
		recommendations: [],
		summary: null,
		error: null,
	} as never);
	useProjectStore.setState({ projects: [{ id: "p1", name: "shop", path: "/work/shop", settings: {} } as never], activeProjectId: "p1" });
	await i18n.changeLanguage("en");
});

describe("analysis", () => {
	it("registers the open project, and needs two projects to analyse", () => {
		render(<ContextMeshDashboard />);
		expect(h.loadAllContextMeshData).toHaveBeenCalled();
		expect(screen.getByText(tr("contextMesh:errors.analysisRequired"))).toBeInTheDocument();
		expect(screen.getByRole("button", { name: tr("contextMesh:actions.analyze") })).toBeDisabled();
		expect(screen.getByText(tr("contextMesh:empty.title"))).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("contextMesh:projects.addProject") }));
		expect(h.registerProject).toHaveBeenCalledWith("/work/shop");

		setStore({ projects: [project("/work/shop"), project("/work/blog")] });
		fireEvent.click(screen.getAllByRole("button", { name: tr("contextMesh:projects.removeProject") })[0]);
		expect(h.unregisterProject).toHaveBeenCalledWith("/work/shop");
		fireEvent.click(screen.getByRole("button", { name: tr("contextMesh:actions.analyze") }));
		expect(h.startContextMeshAnalysis).toHaveBeenCalled();
	});

	it("streams the analysis, stops it and offers to run it again", () => {
		useContextMeshStore.setState({
			phase: "analyzing",
			streamingOutput: "reading shop…",
			summary: { project_count: 2, pattern_count: 1, handbook_entry_count: 0, skill_transfer_count: 3, pending_transfers: 1, active_recommendations: 4 },
		} as never);
		render(<ContextMeshDashboard />);
		expect(screen.getByText(tr("contextMesh:status.analyzing"))).toBeInTheDocument();
		expect(screen.getByText("reading shop…")).toBeInTheDocument();
		expect(screen.getByText(tr("contextMesh:overview.activeRecommendations"))).toBeInTheDocument();
		expect(screen.queryByText(tr("contextMesh:errors.analysisRequired"))).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("contextMesh:actions.stop") }));
		expect(h.stopContextMeshAnalysis).toHaveBeenCalled();

		setStore({ status: "Comparing" });
		expect(screen.getByText("Comparing")).toBeInTheDocument();
		setStore({ phase: "complete", status: "" });
		expect(screen.getByText(tr("contextMesh:status.complete"))).toBeInTheDocument();
		expect(screen.getByRole("button", { name: tr("contextMesh:actions.reanalyze") })).toBeInTheDocument();
		setStore({ status: "Done in 3 s" });
		expect(screen.getByText("Done in 3 s")).toBeInTheDocument();
		setStore({ streamingOutput: "", error: "backend down" });
		expect(screen.queryByText("Done in 3 s")).toBeNull();
		expect(screen.getByRole("alert")).toHaveTextContent("backend down");
	});

	it("offers nothing to register without an open project, and switches tabs", () => {
		useProjectStore.setState({ activeProjectId: null });
		render(<ContextMeshDashboard />);
		expect(screen.queryByRole("button", { name: tr("contextMesh:projects.addProject") })).toBeNull();
		fireEvent.click(screen.getByRole("tab", { name: tr("contextMesh:tabs.patterns") }));
		expect(useContextMeshStore.getState().activeTab).toBe("patterns");
	});
});

describe("tabs", () => {
	it("lists the projects with their stack, and an analysis date that may be missing", () => {
		useContextMeshStore.setState({
			activeTab: "projects",
			projects: [
				project("/work/shop"),
				project("/work/blog", { last_analyzed_at: "", tech_stack: [], languages: [] }),
				project("/work/docs", { last_analyzed_at: "not a date" }),
			],
		} as never);
		render(<ContextMeshDashboard />);
		expect(screen.getByText(tr("contextMesh:projects.title", { count: 3 }))).toBeInTheDocument();
		expect(screen.getAllByText(new RegExp(tr("contextMesh:projects.never")))).toHaveLength(2);
		expect(screen.getAllByText(/react/)).toHaveLength(2);
		fireEvent.click(screen.getAllByRole("button", { name: tr("contextMesh:projects.removeProject") })[2]);
		expect(h.unregisterProject).toHaveBeenLastCalledWith("/work/blog");
	});

	it("says each tab is empty", () => {
		render(<ContextMeshDashboard />);
		for (const [tab, empty] of [
			["projects", "noProjects"],
			["patterns", "noPatterns"],
			["handbook", "noHandbook"],
			["transfers", "noTransfers"],
			["recommendations", "noRecommendations"],
		]) {
			setStore({ activeTab: tab });
			expect(screen.getByText(tr(`contextMesh:empty.${empty}`))).toBeInTheDocument();
		}
	});

	it("shows the patterns found, and deletes one", () => {
		useContextMeshStore.setState({
			activeTab: "patterns",
			patterns: [
				{
					pattern_id: "pt1",
					title: "Result type",
					description: "Errors as values",
					confidence: 0.876,
					category: "error_handling",
					occurrence_count: 3,
					adoption_rate: 0.5,
					source_projects: ["shop", "blog"],
					migration_hint: "Wrap throws",
					code_example: "type Result = Ok | Err",
				},
				{ pattern_id: "pt2", title: "Bare", description: "", confidence: 0.1, category: "other", occurrence_count: 1, adoption_rate: 0, source_projects: [], migration_hint: "", code_example: "" },
			],
		} as never);
		render(<ContextMeshDashboard />);
		expect(screen.getByText(/88%/)).toBeInTheDocument();
		expect(screen.getByText(/shop, blog/)).toBeInTheDocument();
		expect(screen.getByText(/Wrap throws/)).toBeInTheDocument();
		expect(screen.getByText("type Result = Ok | Err")).toBeInTheDocument();
		expect(screen.getByText(new RegExp(tr("contextMesh:patterns.adoptionRate", { rate: 50 })))).toBeInTheDocument();
		fireEvent.click(screen.getAllByRole("button", { name: tr("contextMesh:actions.delete") })[1]);
		expect(h.deletePattern).toHaveBeenCalledWith("pt2");
	});

	it("shows the handbook, and deletes an entry", () => {
		useContextMeshStore.setState({
			activeTab: "handbook",
			handbookEntries: [
				{ entry_id: "e1", title: "Use zod", description: "At every boundary", version: 2, decision_rationale: "One schema", domain: "security", tags: ["ipc", "api"] },
				{ entry_id: "e2", title: "Plain", description: "", version: 1, decision_rationale: "", domain: "general", tags: [] },
			],
		} as never);
		render(<ContextMeshDashboard />);
		expect(screen.getByText(tr("contextMesh:handbook.version", { version: 2 }))).toBeInTheDocument();
		expect(screen.getByText(/One schema/)).toBeInTheDocument();
		expect(screen.getByText(/ipc, api/)).toBeInTheDocument();
		expect(screen.getByText(new RegExp(tr("contextMesh:domains.general")))).toBeInTheDocument();
		fireEvent.click(screen.getAllByRole("button", { name: tr("contextMesh:actions.delete") })[0]);
		expect(h.deleteHandbookEntry).toHaveBeenCalledWith("e1");
	});

	it("accepts or dismisses a pending skill transfer, and shows a settled one", () => {
		const transfer = (id: string, status: string, extra: Record<string, unknown> = {}) => ({
			transfer_id: id,
			skill_name: `Skill ${id}`,
			description: "",
			confidence: 0.5,
			source_project: "shop",
			target_projects: [],
			framework_or_api: "",
			status,
			...extra,
		});
		useContextMeshStore.setState({
			activeTab: "transfers",
			skillTransfers: [
				transfer("t1", "pending", { target_projects: ["blog", "docs"], framework_or_api: "Stripe" }),
				transfer("t2", "accepted"),
				transfer("t3", "dismissed"),
			],
		} as never);
		render(<ContextMeshDashboard />);
		expect(screen.getByText(/blog, docs/)).toBeInTheDocument();
		expect(screen.getByText(/Stripe/)).toBeInTheDocument();
		expect(screen.getByText(tr("contextMesh:transfers.statusAccepted"))).toBeInTheDocument();
		expect(screen.getByText(tr("contextMesh:transfers.statusDismissed"))).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("contextMesh:actions.accept") }));
		expect(h.updateSkillTransferStatus).toHaveBeenCalledWith("t1", "accepted");
		fireEvent.click(screen.getByRole("button", { name: tr("contextMesh:actions.dismiss") }));
		expect(h.updateSkillTransferStatus).toHaveBeenLastCalledWith("t1", "dismissed");
	});

	it("applies or dismisses an active recommendation", () => {
		useContextMeshStore.setState({
			activeTab: "recommendations",
			recommendations: [
				{ recommendation_id: "r1", title: "Reuse auth", description: "", relevance_score: 0.9, recommendation_type: "pattern_reuse", source_project: "shop", action_suggestion: "Copy the guard", status: "active" },
				{ recommendation_id: "r2", title: "Old", description: "", relevance_score: 0.2, recommendation_type: "bug_prevention", source_project: "", action_suggestion: "", status: "applied" },
			],
		} as never);
		render(<ContextMeshDashboard />);
		expect(screen.getByText(`${tr("contextMesh:recommendations.types.pattern_reuse")} · ${tr("contextMesh:recommendations.source")}: shop`)).toBeInTheDocument();
		expect(screen.getByText(tr("contextMesh:recommendations.types.bug_prevention"))).toBeInTheDocument();
		expect(screen.getByText(/Copy the guard/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("contextMesh:actions.apply") }));
		expect(h.updateRecommendationStatus).toHaveBeenCalledWith("r1", "applied");
		fireEvent.click(screen.getByRole("button", { name: tr("contextMesh:actions.dismiss") }));
		expect(h.updateRecommendationStatus).toHaveBeenLastCalledWith("r1", "dismissed");
	});
});
