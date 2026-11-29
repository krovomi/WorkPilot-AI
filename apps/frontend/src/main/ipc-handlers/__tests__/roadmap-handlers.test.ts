/**
 * The roadmap IPC handlers over a real `.workpilot/roadmap/` folder.
 *
 * Replaced seams: the project lookup and the server sync (their own tests:
 * roadmap/__tests__/server-roadmap.test.ts), the server feature puller, the
 * page's model settings and the agent manager (an event emitter that records
 * what it is asked to run). Roadmap files, competitor analysis, progress
 * checkpoints and the spec folders a conversion writes are real files.
 */

import { EventEmitter } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type Project = { id: string; name: string; path: string; autoBuildPath: string; remote?: boolean };

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	listeners: new Map<string, Handler>(),
	projects: new Map<string, Project>(),
	unreadable: null as string | null,
	saved: [] as string[],
	converted: [] as Array<[string, string]>,
	pulled: { success: true, data: { job: null as unknown } } as Record<string, unknown>,
	window: null as unknown,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: Handler) => {
			state.handlers.set(channel, handler);
		},
		on: (channel: string, handler: Handler) => {
			state.listeners.set(channel, handler);
		},
	},
}));

vi.mock("../roadmap/server-roadmap", () => ({
	roadmapProject: (id: string) => state.projects.get(id),
	refreshServerRoadmap: async () => state.unreadable,
	saveServerRoadmap: async (project: Project) => {
		state.saved.push(project.id);
		return { success: true };
	},
	convertOnServer: async (project: Project, featureId: string) => {
		state.converted.push([project.id, featureId]);
		return { success: true, data: { id: "server-card" } };
	},
}));

vi.mock("../../server-features", () => ({
	pullFeature: async () => state.pulled,
	isActiveJob: (job: { status?: string } | null) => job?.status === "running",
}));

vi.mock("../../services/page-llm-config", () => ({
	getPageFeatureSettings: () => ({ model: "sonnet", thinkingLevel: "medium" }),
}));

import { IPC_CHANNELS } from "../../../shared/constants";
import { registerRoadmapHandlers } from "../roadmap-handlers";

class FakeAgentManager extends EventEmitter {
	running = new Set<string>();
	started: unknown[][] = [];
	followed: Array<[string, string]> = [];
	isRoadmapRunning(id: string) {
		return this.running.has(id);
	}
	followServerRoadmap(project: Project, jobId: string) {
		this.followed.push([project.id, jobId]);
	}
	startRoadmapGeneration(...args: unknown[]) {
		this.started.push(args);
	}
	stopRoadmap(id: string) {
		return this.running.delete(id);
	}
}

let root: string;
let agent: FakeAgentManager;
let sent: unknown[][];

function call(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`No handler for ${channel}`);
	return handler({}, ...args) as Promise<Record<string, unknown>>;
}

function emit(channel: string, ...args: unknown[]): void {
	const listener = state.listeners.get(channel);
	if (!listener) throw new Error(`No listener for ${channel}`);
	listener({}, ...args);
}

function project(id = "p1", extra: Partial<Project> = {}): Project {
	const folder = path.join(root, id);
	mkdirSync(folder, { recursive: true });
	const value = { id, name: `Project ${id}`, path: folder, autoBuildPath: ".workpilot", ...extra };
	state.projects.set(id, value);
	return value;
}

function roadmapFile(p: Project, name = "roadmap.json"): string {
	return path.join(p.path, ".workpilot", "roadmap", name);
}

function writeJson(file: string, value: unknown): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value));
}

function readJson(file: string): Record<string, unknown> {
	return JSON.parse(readFileSync(file, "utf-8"));
}

const fullRoadmap = {
	id: "rm-1",
	project_name: "Shop",
	version: "2.0",
	vision: "Sell more",
	target_audience: { primary: "devs", secondary: ["ops"] },
	status: "active",
	phases: [
		{
			id: "ph1",
			name: "MVP",
			description: "first",
			order: 1,
			features: ["f1"],
			milestones: [
				{ id: "m1", title: "Beta", description: "d", target_date: "2026-12-01T00:00:00Z" },
				{ id: "m2", title: "GA", description: "d", features: ["f1"], status: "done" },
			],
		},
		{ id: "ph2", name: "Later", description: "", order: 2, status: "planned" },
	],
	features: [
		{
			id: "f1",
			title: "Checkout",
			description: "Pay",
			phase_id: "ph1",
			acceptance_criteria: ["works"],
			user_stories: ["as a buyer"],
			competitor_insight_ids: ["pp1"],
		},
		{
			id: "f2",
			title: "Wishlist",
			description: "Save",
			rationale: "asked",
			priority: "must",
			complexity: "low",
			impact: "high",
			status: "planned",
			dependencies: ["f1"],
			linked_spec_id: "001-x",
		},
	],
	metadata: { created_at: "2026-11-01T10:00:00Z", updated_at: "2026-11-02T10:00:00Z" },
};

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "roadmap-handlers-"));
	state.handlers.clear();
	state.listeners.clear();
	state.projects.clear();
	state.unreadable = null;
	state.saved = [];
	state.converted = [];
	state.pulled = { success: true, data: { job: null } };
	sent = [];
	state.window = {
		isDestroyed: () => false,
		webContents: { isDestroyed: () => false, send: (...args: unknown[]) => sent.push(args) },
	};
	agent = new FakeAgentManager();
	registerRoadmapHandlers(agent as never, () => state.window as never);
});

afterEach(() => {
	vi.useRealTimers();
	rmSync(root, { recursive: true, force: true });
});

describe("ROADMAP_GET", () => {
	const get = (id: string) => call(IPC_CHANNELS.ROADMAP_GET, id);

	it("needs a project and a server copy it can read", async () => {
		expect(await get("nope")).toEqual({ success: false, error: "Project not found" });
		project();
		state.unreadable = "Server roadmap unreadable";
		expect(await get("p1")).toEqual({ success: false, error: "Server roadmap unreadable" });
	});

	it("answers nothing before a roadmap is generated", async () => {
		project();
		expect(await get("p1")).toEqual({ success: true, data: null });
	});

	it("turns the file into the renderer's shape, defaults included", async () => {
		const p = project();
		writeJson(roadmapFile(p), fullRoadmap);
		const { data } = (await get("p1")) as { data: Record<string, unknown> };
		expect(data).toMatchObject({
			id: "rm-1",
			projectId: "p1",
			projectName: "Shop",
			version: "2.0",
			vision: "Sell more",
			targetAudience: { primary: "devs", secondary: ["ops"] },
			status: "active",
			competitorAnalysis: undefined,
			createdAt: new Date("2026-11-01T10:00:00Z"),
			updatedAt: new Date("2026-11-02T10:00:00Z"),
		});
		expect(data.phases).toEqual([
			{
				id: "ph1",
				name: "MVP",
				description: "first",
				order: 1,
				status: "planned",
				features: ["f1"],
				milestones: [
					{
						id: "m1",
						title: "Beta",
						description: "d",
						features: [],
						status: "planned",
						targetDate: new Date("2026-12-01T00:00:00Z"),
					},
					{
						id: "m2",
						title: "GA",
						description: "d",
						features: ["f1"],
						status: "done",
						targetDate: undefined,
					},
				],
			},
			{
				id: "ph2",
				name: "Later",
				description: "",
				order: 2,
				status: "planned",
				features: [],
				milestones: [],
			},
		]);
		expect(data.features).toEqual([
			{
				id: "f1",
				title: "Checkout",
				description: "Pay",
				rationale: "",
				priority: "should",
				complexity: "medium",
				impact: "medium",
				phaseId: "ph1",
				dependencies: [],
				status: "under_review",
				acceptanceCriteria: ["works"],
				userStories: ["as a buyer"],
				linkedSpecId: undefined,
				competitorInsightIds: ["pp1"],
			},
			{
				id: "f2",
				title: "Wishlist",
				description: "Save",
				rationale: "asked",
				priority: "must",
				complexity: "low",
				impact: "high",
				phaseId: undefined,
				dependencies: ["f1"],
				status: "planned",
				acceptanceCriteria: [],
				userStories: [],
				linkedSpecId: "001-x",
				competitorInsightIds: undefined,
			},
		]);
	});

	it("fills an almost empty file with defaults", async () => {
		vi.useFakeTimers({ now: new Date("2026-11-29T12:00:00Z"), toFake: ["Date"] });
		const p = project();
		writeJson(roadmapFile(p), {});
		const { data } = (await get("p1")) as { data: Record<string, unknown> };
		expect(data).toEqual({
			id: `roadmap-${Date.now()}`,
			projectId: "p1",
			projectName: "Project p1",
			version: "1.0",
			vision: "",
			targetAudience: { primary: "", secondary: [] },
			phases: [],
			features: [],
			status: "draft",
			competitorAnalysis: undefined,
			createdAt: new Date(),
			updatedAt: new Date(),
		});
	});

	it("adds the competitor analysis next to it", async () => {
		const p = project();
		writeJson(roadmapFile(p), {});
		writeJson(roadmapFile(p, "competitor_analysis.json"), {
			project_context: { project_name: "Shop", project_type: "web", target_audience: "smb" },
			competitors: [
				{
					id: "c1",
					name: "Rival",
					url: "https://rival.test",
					description: "big",
					pain_points: [{ id: "pp1", description: "slow", source: "forum" }],
				},
				{ id: "c2", name: "Other", relevance: "high", strengths: ["cheap"], market_position: "low end",
					pain_points: [{ id: "pp2", description: "d", source: "s", severity: "high", frequency: "often", opportunity: "speed" }] },
			],
			market_gaps: [
				{ id: "g1", description: "mobile" },
				{ id: "g2", description: "api", affected_competitors: ["c1"], opportunity_size: "large", suggested_feature: "API" },
			],
			insights_summary: { top_pain_points: ["slow"], differentiator_opportunities: ["fast"], market_trends: ["ai"] },
			research_metadata: { search_queries_used: ["q"], sources_consulted: ["s"], limitations: ["l"] },
			metadata: { created_at: "2026-10-01T00:00:00Z" },
		});
		const { data } = (await get("p1")) as { data: { competitorAnalysis: Record<string, unknown> } };
		expect(data.competitorAnalysis).toEqual({
			projectContext: { projectName: "Shop", projectType: "web", targetAudience: "smb" },
			competitors: [
				{
					id: "c1",
					name: "Rival",
					url: "https://rival.test",
					description: "big",
					relevance: "medium",
					painPoints: [
						{ id: "pp1", description: "slow", source: "forum", severity: "medium", frequency: "", opportunity: "" },
					],
					strengths: [],
					marketPosition: "",
				},
				{
					id: "c2",
					name: "Other",
					url: undefined,
					description: undefined,
					relevance: "high",
					painPoints: [
						{ id: "pp2", description: "d", source: "s", severity: "high", frequency: "often", opportunity: "speed" },
					],
					strengths: ["cheap"],
					marketPosition: "low end",
				},
			],
			marketGaps: [
				{ id: "g1", description: "mobile", affectedCompetitors: [], opportunitySize: "medium", suggestedFeature: "" },
				{ id: "g2", description: "api", affectedCompetitors: ["c1"], opportunitySize: "large", suggestedFeature: "API" },
			],
			insightsSummary: { topPainPoints: ["slow"], differentiatorOpportunities: ["fast"], marketTrends: ["ai"] },
			researchMetadata: { searchQueriesUsed: ["q"], sourcesConsulted: ["s"], limitations: ["l"] },
			createdAt: new Date("2026-10-01T00:00:00Z"),
		});
	});

	it("defaults an empty analysis, and ignores one it cannot parse", async () => {
		const p = project();
		writeJson(roadmapFile(p), {});
		writeJson(roadmapFile(p, "competitor_analysis.json"), {});
		const { data } = (await get("p1")) as { data: { competitorAnalysis: Record<string, unknown> } };
		expect(data.competitorAnalysis).toMatchObject({
			projectContext: { projectName: "", projectType: "", targetAudience: "" },
			competitors: [],
			marketGaps: [],
			insightsSummary: { topPainPoints: [], differentiatorOpportunities: [], marketTrends: [] },
			researchMetadata: { searchQueriesUsed: [], sourcesConsulted: [], limitations: [] },
		});
		expect(data.competitorAnalysis.createdAt).toBeInstanceOf(Date);

		writeJson(roadmapFile(p, "competitor_analysis.json"), "{not json");
		const again = (await get("p1")) as { data: { competitorAnalysis: unknown } };
		expect(again.data.competitorAnalysis).toBeUndefined();
	});

	it("reports a roadmap file it cannot parse", async () => {
		const p = project();
		writeJson(roadmapFile(p), "{broken");
		expect(await get("p1")).toMatchObject({ success: false, error: expect.stringContaining("JSON") });
	});
});

describe("generation", () => {
	it("runs here, or follows a teammate's job on the server", async () => {
		agent.running.add("p1");
		expect(await call(IPC_CHANNELS.ROADMAP_GET_STATUS, "p1")).toEqual({
			success: true,
			data: { isRunning: true },
		});

		project("local");
		expect((await call(IPC_CHANNELS.ROADMAP_GET_STATUS, "local")).data).toEqual({ isRunning: false });

		project("shared", { remote: true });
		state.pulled = { success: true, data: { job: { id: "job-7", status: "running" } } };
		expect((await call(IPC_CHANNELS.ROADMAP_GET_STATUS, "shared")).data).toEqual({ isRunning: true });
		expect(agent.followed).toEqual([["shared", "job-7"]]);

		state.pulled = { success: true, data: { job: { id: "job-8", status: "done" } } };
		expect((await call(IPC_CHANNELS.ROADMAP_GET_STATUS, "shared")).data).toEqual({ isRunning: false });
		state.pulled = { success: true, data: {} };
		expect((await call(IPC_CHANNELS.ROADMAP_GET_STATUS, "shared")).data).toEqual({ isRunning: false });
		state.pulled = { success: false };
		expect((await call(IPC_CHANNELS.ROADMAP_GET_STATUS, "shared")).data).toEqual({ isRunning: false });
		expect(agent.followed).toHaveLength(1);
	});

	it.each([
		[IPC_CHANNELS.ROADMAP_GENERATE, false, "Analyzing project structure..."],
		[IPC_CHANNELS.ROADMAP_REFRESH, true, "Refreshing roadmap..."],
	])("%s starts the agent with the page's model and says so", (channel, refresh, message) => {
		const p = project();
		emit(channel, "p1", true);
		expect(agent.started).toEqual([
			["p1", p.path, refresh, true, false, { model: "sonnet", thinkingLevel: "medium" }],
		]);
		expect(sent).toEqual([
			[IPC_CHANNELS.ROADMAP_PROGRESS, "p1", { phase: "analyzing", progress: 10, message }],
		]);

		emit(channel, "p1", undefined, true);
		expect(agent.started[1].slice(3, 5)).toEqual([false, true]);
	});

	it.each([[IPC_CHANNELS.ROADMAP_GENERATE], [IPC_CHANNELS.ROADMAP_REFRESH]])(
		"%s reports an unknown project, and does nothing without a window",
		(channel) => {
			emit(channel, "nope");
			expect(sent).toEqual([[IPC_CHANNELS.ROADMAP_ERROR, "nope", "Project not found"]]);
			project();
			state.window = null;
			emit(channel, "p1");
			expect(agent.started).toEqual([]);
		},
	);

	it("stops a running generation and tells the renderer", async () => {
		agent.running.add("p1");
		expect(await call(IPC_CHANNELS.ROADMAP_STOP, "p1")).toEqual({ success: true });
		expect(sent).toEqual([[IPC_CHANNELS.ROADMAP_STOPPED, "p1"]]);
		expect(await call(IPC_CHANNELS.ROADMAP_STOP, "p1")).toEqual({ success: false });
		expect(sent).toHaveLength(1);
	});

	it("forwards the agent's progress, result and error", () => {
		agent.emit("roadmap-progress", "p1", { phase: "generating", progress: 50 });
		agent.emit("roadmap-complete", "p1", { id: "rm" });
		agent.emit("roadmap-error", "p1", "model refused");
		expect(sent).toEqual([
			[IPC_CHANNELS.ROADMAP_PROGRESS, "p1", { phase: "generating", progress: 50 }],
			[IPC_CHANNELS.ROADMAP_COMPLETE, "p1", { id: "rm" }],
			[IPC_CHANNELS.ROADMAP_ERROR, "p1", "model refused"],
		]);
	});
});

describe("saving", () => {
	it("writes the features back in the file's shape and syncs the server", async () => {
		const p = project();
		writeJson(roadmapFile(p), { vision: "keep me", features: [] });
		const result = await call(IPC_CHANNELS.ROADMAP_SAVE, "p1", {
			features: [
				{ id: "f1", title: "T", description: "D", priority: "must", complexity: "low", impact: "high",
					phaseId: "ph1", status: "planned", linkedSpecId: "001-t", competitorInsightIds: ["x"] },
				{ id: "f2", title: "U", description: "E", rationale: "r", dependencies: ["f1"],
					acceptanceCriteria: ["a"], userStories: ["s"] },
			],
		});
		expect(result).toEqual({ success: true });
		const written = readJson(roadmapFile(p));
		expect(written.vision).toBe("keep me");
		expect(written.features).toEqual([
			{ id: "f1", title: "T", description: "D", rationale: "", priority: "must", complexity: "low",
				impact: "high", phase_id: "ph1", dependencies: [], status: "planned", acceptance_criteria: [],
				user_stories: [], linked_spec_id: "001-t", competitor_insight_ids: ["x"] },
			{ id: "f2", title: "U", description: "E", rationale: "r", dependencies: ["f1"],
				acceptance_criteria: ["a"], user_stories: ["s"] },
		]);
		expect(typeof (written.metadata as Record<string, unknown>).updated_at).toBe("string");
		expect(state.saved).toEqual(["p1"]);
	});

	it("updates one feature's status", async () => {
		const p = project();
		writeJson(roadmapFile(p), { features: [{ id: "f1", status: "planned" }], metadata: { created_at: "x" } });
		expect(await call(IPC_CHANNELS.ROADMAP_UPDATE_FEATURE, "p1", "f1", "done")).toEqual({ success: true });
		const written = readJson(roadmapFile(p));
		expect(written.features).toEqual([{ id: "f1", status: "done" }]);
		expect(written.metadata).toMatchObject({ created_at: "x" });
		expect(await call(IPC_CHANNELS.ROADMAP_UPDATE_FEATURE, "p1", "nope", "done")).toEqual({
			success: false,
			error: "Feature not found",
		});
		writeJson(roadmapFile(p), {});
		expect((await call(IPC_CHANNELS.ROADMAP_UPDATE_FEATURE, "p1", "f1", "done")).error).toBe(
			"Feature not found",
		);
	});

	it("refuses an update when the server copy cannot be read", async () => {
		project();
		state.unreadable = "conflict";
		expect(await call(IPC_CHANNELS.ROADMAP_UPDATE_FEATURE, "p1", "f1", "done")).toEqual({
			success: false,
			error: "conflict",
		});
	});

	it.each([
		[IPC_CHANNELS.ROADMAP_SAVE, { features: [] }],
		[IPC_CHANNELS.ROADMAP_UPDATE_FEATURE, "f1"],
		[IPC_CHANNELS.ROADMAP_CONVERT_TO_SPEC, "f1"],
	])("%s needs a project and its roadmap", async (channel, arg) => {
		expect(await call(channel, "nope", arg)).toEqual({ success: false, error: "Project not found" });
		const p = project();
		expect(await call(channel, "p1", arg)).toEqual({ success: false, error: "Roadmap not found" });

		// A folder where the file should be: not "missing", a real read error
		mkdirSync(roadmapFile(p), { recursive: true });
		expect((await call(channel, "p1", arg)).error).toContain("EISDIR");
	});

	it("reports a save it cannot apply", async () => {
		const p = project();
		writeJson(roadmapFile(p), {});
		expect((await call(IPC_CHANNELS.ROADMAP_SAVE, "p1", {})).success).toBe(false);
		writeJson(roadmapFile(p), "{broken");
		expect((await call(IPC_CHANNELS.ROADMAP_SAVE, "p1", { features: [] })).error).toContain("JSON");
	});
});

describe("ROADMAP_CONVERT_TO_SPEC", () => {
	const convert = (id: string, featureId: string) =>
		call(IPC_CHANNELS.ROADMAP_CONVERT_TO_SPEC, id, featureId);

	it("leaves a server project's card to the server", async () => {
		project("shared", { remote: true });
		expect(await convert("shared", "f1")).toEqual({ success: true, data: { id: "server-card" } });
		expect(state.converted).toEqual([["shared", "f1"]]);
	});

	it("writes the next numbered spec folder and links the feature to it", async () => {
		const p = project();
		writeJson(roadmapFile(p), fullRoadmap);
		const specs = path.join(p.path, ".workpilot", "specs");
		mkdirSync(path.join(specs, "007-old"), { recursive: true });
		mkdirSync(path.join(specs, "notes"), { recursive: true });
		writeFileSync(path.join(specs, "012-a-file"), "");

		const result = (await convert("p1", "f1")) as { success: boolean; data: Record<string, unknown> };
		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({
			id: "008-checkout",
			specId: "008-checkout",
			projectId: "p1",
			title: "Checkout",
			status: "backlog",
			metadata: { sourceType: "roadmap", featureId: "f1", category: "feature" },
		});
		const description = `# Checkout

Pay

## Rationale
N/A

## User Stories
- as a buyer

## Acceptance Criteria
- [ ] works
`;
		expect(result.data.description).toBe(description);
		const specDir = path.join(specs, "008-checkout");
		expect(readFileSync(path.join(specDir, "spec.md"), "utf-8")).toBe(description);
		expect(readJson(path.join(specDir, "requirements.json"))).toEqual({
			task_description: description,
			workflow_type: "feature",
		});
		expect(readJson(path.join(specDir, "implementation_plan.json"))).toMatchObject({
			feature: "Checkout",
			status: "pending",
			phases: [],
		});
		expect(readJson(path.join(specDir, "task_metadata.json"))).toEqual(result.data.metadata);
		const linked = (readJson(roadmapFile(p)).features as Array<Record<string, unknown>>)[0];
		expect(linked).toMatchObject({ status: "planned", linked_spec_id: "008-checkout" });
	});

	it("starts at 001 in a project without specs, and writes N/A for what is missing", async () => {
		const p = project();
		writeJson(roadmapFile(p), { features: [{ id: "f9", title: "Été 2027 !", description: "x", rationale: "why" }] });
		const result = (await convert("p1", "f9")) as { data: Record<string, unknown> };
		expect(result.data.id).toBe("001-ete-2027");
		expect(result.data.description).toContain("## Rationale\nwhy\n");
		expect(result.data.description).toContain("## User Stories\nN/A\n");
		expect(result.data.description).toContain("## Acceptance Criteria\nN/A\n");
		expect(readdirSync(path.join(p.path, ".workpilot", "specs"))).toEqual(["001-ete-2027"]);
	});

	it("refuses a feature the roadmap does not hold", async () => {
		const p = project();
		writeJson(roadmapFile(p), {});
		expect(await convert("p1", "f1")).toEqual({ success: false, error: "Feature not found" });
		expect(existsSync(path.join(p.path, ".workpilot", "specs"))).toBe(false);
	});
});

describe("ROADMAP_PROGRESS_LOAD", () => {
	const load = (id: string) => call(IPC_CHANNELS.ROADMAP_PROGRESS_LOAD, id);

	it("needs a project, and answers nothing without a checkpoint", async () => {
		expect(await load("nope")).toEqual({ success: false, error: "Project not found" });
		project();
		expect(await load("p1")).toEqual({ success: true, data: null });
	});

	it("restores a valid checkpoint in the renderer's shape", async () => {
		const p = project();
		writeJson(roadmapFile(p, "generation_progress.json"), {
			phase: "discovering",
			progress: 40,
			started_at: "2026-11-29T10:00:00Z",
			last_update_at: "2026-11-29T10:05:00Z",
		});
		expect(await load("p1")).toEqual({
			success: true,
			data: {
				phase: "discovering",
				progress: 40,
				message: "",
				startedAt: "2026-11-29T10:00:00Z",
				lastActivityAt: "2026-11-29T10:05:00Z",
			},
		});
	});

	it.each([
		[{ progress: 10 }],
		[{ phase: "analyzing", progress: "10" }],
		[{ phase: "dreaming", progress: 10 }],
	])("ignores a checkpoint it does not recognise: %j", async (checkpoint) => {
		const p = project();
		writeJson(roadmapFile(p, "generation_progress.json"), checkpoint);
		expect(await load("p1")).toEqual({ success: true, data: null });
	});

	it("reports a checkpoint it cannot parse", async () => {
		const p = project();
		writeJson(roadmapFile(p, "generation_progress.json"), "{");
		expect((await load("p1")).success).toBe(false);
	});
});
