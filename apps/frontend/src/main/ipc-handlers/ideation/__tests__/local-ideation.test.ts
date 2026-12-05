/**
 * The ideation handlers on a project of this computer: the session is read
 * from `.workpilot/ideation/ideation.json`, each idea change is written back
 * to it, and an idea becomes a spec folder numbered under the spec lock. Real
 * files in a temporary project; only the server side is replaced.
 */

import type * as NodeFs from "node:fs";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readdirSync,
	readFileSync,
	rmSync,
	unlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../../shared/types";

const state = vi.hoisted(() => ({
	projects: new Map<string, unknown>(),
	server: new Map<string, unknown>(),
	pullFeature: vi.fn(),
	pushFeatureFile: vi.fn(),
	/** A path ending this way makes the next write throw `writeError`. */
	failWrite: null as string | null,
	writeError: null as unknown,
	/** A path ending this way makes the next read throw `readError`. */
	failRead: null as string | null,
	readError: null as unknown,
}));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof NodeFs>();
	const writeFileSync = (file: NodeFs.PathOrFileDescriptor, ...rest: unknown[]) => {
		if (state.failWrite && String(file).endsWith(state.failWrite)) {
			state.failWrite = null;
			throw state.writeError;
		}
		return (real.writeFileSync as (...args: unknown[]) => void)(file, ...rest);
	};
	const readFileSync = (file: NodeFs.PathOrFileDescriptor, ...rest: unknown[]) => {
		if (state.failRead && String(file).endsWith(state.failRead)) {
			state.failRead = null;
			throw state.readError;
		}
		return (real.readFileSync as (...args: unknown[]) => unknown)(file, ...rest);
	};
	return {
		...real,
		writeFileSync,
		readFileSync,
		default: { ...real, writeFileSync, readFileSync },
	};
});
vi.mock("../../../project-store", () => ({
	projectStore: { getProject: (id: string) => state.projects.get(id) },
}));
vi.mock("../../../server-projects", () => ({
	getServerProject: (id: unknown) => state.server.get(id as string),
}));
vi.mock("../../../server-features", () => ({
	pullFeature: state.pullFeature,
	pushFeatureFile: state.pushFeatureFile,
	isActiveJob: () => false,
}));
vi.mock("../../../server-connection", () => ({ authedFetch: vi.fn() }));
vi.mock("../../../server-board-actions", () => ({ serverCardTask: vi.fn() }));

import {
	deleteIdea,
	deleteMultipleIdeas,
	dismissAllIdeas,
	dismissIdea,
} from "../idea-manager";
import { getIdeationSession } from "../session-manager";
import { convertIdeaToTask } from "../task-converter";
import { transformIdeaFromSnakeCase } from "../transformers";

const EVENT = {} as never;
let root: string;
let project: Project;

function ideationFile(): string {
	return path.join(project.path, ".workpilot", "ideation", "ideation.json");
}

function writeIdeation(data: unknown): void {
	mkdirSync(path.dirname(ideationFile()), { recursive: true });
	writeFileSync(ideationFile(), JSON.stringify(data), "utf-8");
}

function readIdeation(): {
	updated_at?: string;
	ideas: Array<{ id: string; status?: string; linked_task_id?: string }>;
} {
	return JSON.parse(readFileSync(ideationFile(), "utf-8"));
}

function idea(id: string, extra: Record<string, unknown> = {}) {
	return {
		id,
		type: "code_improvements",
		title: `Idea ${id}`,
		description: `About ${id}`,
		rationale: `Because ${id}`,
		...extra,
	};
}

function specsDir(): string {
	return path.join(project.path, ".workpilot", "specs");
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "local-ideation-"));
	project = {
		id: "p-1",
		name: "shop",
		path: path.join(root, "shop"),
		autoBuildPath: ".workpilot",
	} as unknown as Project;
	mkdirSync(project.path, { recursive: true });
	state.projects = new Map([["p-1", project]]);
	state.server = new Map();
	state.pullFeature.mockReset();
	state.pushFeatureFile.mockReset();
	state.failWrite = null;
	state.failRead = null;
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("reading the ideation session", () => {
	it("is empty before any generation, and refused for an unknown project", async () => {
		expect(await getIdeationSession(EVENT, "p-1")).toEqual({
			success: true,
			data: null,
		});
		expect(await getIdeationSession(EVENT, "nope")).toEqual({
			success: false,
			error: "Project not found",
		});
	});

	it("turns the Python file into the view's session, dropping unknown idea types", async () => {
		writeIdeation({
			id: "session-7",
			config: {
				enabled_types: ["code_quality", "made_up", 42, "security_hardening"],
				include_roadmap_context: false,
				include_kanban_context: false,
				max_ideas_per_type: 3,
			},
			ideas: [idea("a", { status: "dismissed", created_at: "2026-11-01T10:00:00Z" })],
			project_context: {
				existing_features: ["cart"],
				tech_stack: ["TypeScript"],
				target_audience: "shops",
				planned_features: ["coupons"],
			},
			generated_at: "2026-11-01T09:00:00Z",
			updated_at: "2026-11-02T09:00:00Z",
		});

		const result = await getIdeationSession(EVENT, "p-1");
		expect(result.success).toBe(true);
		const session = result.data;
		expect(session?.id).toBe("session-7");
		expect(session?.projectId).toBe("p-1");
		expect(session?.config).toEqual({
			enabledTypes: ["code_quality", "security_hardening"],
			includeRoadmapContext: false,
			includeKanbanContext: false,
			maxIdeasPerType: 3,
		});
		expect(session?.projectContext).toEqual({
			existingFeatures: ["cart"],
			techStack: ["TypeScript"],
			targetAudience: "shops",
			plannedFeatures: ["coupons"],
		});
		expect(session?.ideas[0]).toMatchObject({ id: "a", status: "dismissed" });
		expect(session?.ideas[0].createdAt.toISOString()).toBe("2026-11-01T10:00:00.000Z");
		expect(session?.generatedAt.toISOString()).toBe("2026-11-01T09:00:00.000Z");
		expect(session?.updatedAt.toISOString()).toBe("2026-11-02T09:00:00.000Z");
	});

	it("also reads a file the view wrote in camelCase, and fills what is missing", async () => {
		writeIdeation({
			config: {
				enabledTypes: ["ui_ux_improvements"],
				includeRoadmapContext: false,
				includeKanbanContext: true,
				maxIdeasPerType: 2,
			},
			projectContext: {
				existingFeatures: ["login"],
				techStack: ["Go"],
				targetAudience: "admins",
				plannedFeatures: ["sso"],
			},
		});
		const session = (await getIdeationSession(EVENT, "p-1")).data;
		expect(session?.id).toMatch(/^ideation-\d+$/);
		expect(session?.config).toEqual({
			enabledTypes: ["ui_ux_improvements"],
			includeRoadmapContext: false,
			includeKanbanContext: true,
			maxIdeasPerType: 2,
		});
		expect(session?.projectContext).toEqual({
			existingFeatures: ["login"],
			techStack: ["Go"],
			targetAudience: "admins",
			plannedFeatures: ["sso"],
		});
		expect(session?.ideas).toEqual([]);

		// A list that is not a list keeps no type.
		writeIdeation({ config: { enabled_types: "code_quality" } });
		expect((await getIdeationSession(EVENT, "p-1")).data?.config.enabledTypes).toEqual([]);

		writeIdeation({});
		const bare = (await getIdeationSession(EVENT, "p-1")).data;
		expect(bare?.config).toEqual({
			enabledTypes: [],
			includeRoadmapContext: true,
			includeKanbanContext: true,
			maxIdeasPerType: 5,
		});
		expect(bare?.projectContext).toEqual({
			existingFeatures: [],
			techStack: [],
			targetAudience: undefined,
			plannedFeatures: [],
		});
	});

	it("reports a corrupt or unreadable file instead of failing the call", async () => {
		mkdirSync(path.dirname(ideationFile()), { recursive: true });
		writeFileSync(ideationFile(), "{ not json", "utf-8");
		const corrupt = await getIdeationSession(EVENT, "p-1");
		expect(corrupt.success).toBe(false);
		expect(corrupt.error).toMatch(/JSON/);

		state.failRead = "ideation.json";
		state.readError = "busy";
		expect(await getIdeationSession(EVENT, "p-1")).toEqual({
			success: false,
			error: "Failed to read ideation file",
		});
	});

	it("of a server project stops when the server cannot be read", async () => {
		const remote = {
			id: "s-1",
			path: path.join(root, "mirror"),
			remote: { repoUrl: "https://x", defaultBranch: "main", role: "member" },
		} as unknown as Project;
		state.server = new Map([["s-1", remote]]);
		state.pullFeature.mockResolvedValueOnce({ success: false, error: "Offline" });
		expect(await getIdeationSession(EVENT, "s-1")).toEqual({
			success: false,
			error: "Offline",
		});
		state.pullFeature.mockResolvedValueOnce({ success: false });
		expect(await getIdeationSession(EVENT, "s-1")).toEqual({
			success: false,
			error: "Server unavailable",
		});
		// Read, nothing running there, and nothing generated yet.
		state.pullFeature.mockResolvedValueOnce({ success: true, data: {} });
		expect(await getIdeationSession(EVENT, "s-1")).toEqual({ success: true, data: null });
	});
});

describe("changing ideas", () => {
	it("dismisses one idea and stamps the file", async () => {
		writeIdeation({ ideas: [idea("a"), idea("b")] });
		expect(await dismissIdea(EVENT, "p-1", "b")).toEqual({ success: true });
		const saved = readIdeation();
		expect(saved.ideas.map((i) => i.status)).toEqual([undefined, "dismissed"]);
		expect(saved.updated_at).toBeTruthy();
	});

	it("dismisses all the open ideas and counts them", async () => {
		writeIdeation({
			ideas: [
				idea("a", { status: "draft" }),
				idea("b", { status: "dismissed" }),
				idea("c", { status: "converted" }),
				idea("d"),
			],
		});
		expect(await dismissAllIdeas(EVENT, "p-1")).toEqual({
			success: true,
			data: { dismissedCount: 2 },
		});
		expect(readIdeation().ideas.map((i) => i.status)).toEqual([
			"dismissed",
			"dismissed",
			"converted",
			"dismissed",
		]);

		writeIdeation({});
		expect(await dismissAllIdeas(EVENT, "p-1")).toEqual({
			success: true,
			data: { dismissedCount: 0 },
		});
	});

	it("deletes one idea or several", async () => {
		writeIdeation({ ideas: [idea("a"), idea("b"), idea("c"), idea("d")] });
		expect(await deleteIdea(EVENT, "p-1", "b")).toEqual({ success: true });
		expect(readIdeation().ideas.map((i) => i.id)).toEqual(["a", "c", "d"]);

		expect(await deleteMultipleIdeas(EVENT, "p-1", ["a", "d", "zz"])).toEqual({
			success: true,
			data: { deletedCount: 2 },
		});
		expect(readIdeation().ideas.map((i) => i.id)).toEqual(["c"]);

		writeIdeation({});
		expect(await deleteMultipleIdeas(EVENT, "p-1", ["a"])).toEqual({
			success: true,
			data: { deletedCount: 0 },
		});
	});

	it("leaves the file as it was when the idea or the file is missing", async () => {
		expect(await dismissIdea(EVENT, "p-1", "a")).toEqual({
			success: false,
			error: "Ideation not found",
		});

		writeIdeation({ ideas: [idea("a")] });
		const before = readFileSync(ideationFile(), "utf-8");
		expect(await dismissIdea(EVENT, "p-1", "zz")).toEqual({
			success: false,
			error: "Idea not found",
		});
		expect(await deleteIdea(EVENT, "p-1", "zz")).toEqual({
			success: false,
			error: "Idea not found",
		});
		expect(readFileSync(ideationFile(), "utf-8")).toBe(before);

		writeIdeation({});
		expect(await deleteIdea(EVENT, "p-1", "a")).toEqual({
			success: false,
			error: "Idea not found",
		});
	});

	it("reports a write that fails, with its reason", async () => {
		writeIdeation({ ideas: [idea("a")] });
		state.failWrite = "ideation.json";
		state.writeError = new Error("disk full");
		expect(await deleteIdea(EVENT, "p-1", "a")).toEqual({
			success: false,
			error: "disk full",
		});
		state.failWrite = "ideation.json";
		state.writeError = "read-only";
		expect(await dismissIdea(EVENT, "p-1", "a")).toEqual({
			success: false,
			error: "Failed to write ideation file",
		});
		expect(readIdeation().ideas).toHaveLength(1);
	});
});

describe("making an idea a task", () => {
	it("writes a numbered spec folder with its plan, spec and metadata, and archives the idea", async () => {
		mkdirSync(path.join(specsDir(), "004-earlier"), { recursive: true });
		writeIdeation({
			ideas: [
				idea("ci-1", {
					title: "Cache the price list",
					builds_upon: ["price service"],
					implementation_approach: "Wrap the reader",
					affected_files: ["src/prices.ts"],
					existing_patterns: ["memoize()"],
					estimated_effort: "small",
				}),
			],
		});

		const result = await convertIdeaToTask(EVENT, "p-1", "ci-1");
		expect(result.success).toBe(true);
		const task = result.data;
		expect(task?.id).toBe("005-cache-the-price-list");
		expect(task).toMatchObject({
			specId: "005-cache-the-price-list",
			projectId: "p-1",
			title: "Cache the price list",
			status: "backlog",
			subtasks: [],
		});
		expect(task?.description).toBe(
			"# Cache the price list\n\nAbout ci-1\n\n## Rationale\nBecause ci-1\n\n" +
				"## Builds Upon\n- price service\n\n" +
				"## Implementation Approach\nWrap the reader\n\n" +
				"## Affected Files\n- src/prices.ts\n\n" +
				"## Patterns to Follow\n- memoize()\n\n",
		);

		const specDir = path.join(specsDir(), "005-cache-the-price-list");
		const plan = JSON.parse(readFileSync(path.join(specDir, "implementation_plan.json"), "utf-8"));
		expect(plan).toMatchObject({
			feature: "Cache the price list",
			description: "About ci-1",
			status: "backlog",
			planStatus: "pending",
			phases: [],
			spec_file: "spec.md",
		});
		expect(readFileSync(path.join(specDir, "spec.md"), "utf-8")).toContain(
			"## Rationale\n\nBecause ci-1",
		);
		expect(JSON.parse(readFileSync(path.join(specDir, "task_metadata.json"), "utf-8"))).toEqual({
			sourceType: "ideation",
			ideationType: "code_improvements",
			ideaId: "ci-1",
			rationale: "Because ci-1",
			category: "feature",
			estimatedEffort: "small",
			complexity: "small",
			affectedFiles: ["src/prices.ts"],
		});
		expect(readIdeation().ideas[0]).toMatchObject({
			status: "archived",
			linked_task_id: "005-cache-the-price-list",
		});
		// The lock is released.
		expect(existsSync(path.join(project.path, ".workpilot", ".locks", "spec-numbering.lock"))).toBe(false);

		// A second conversion of the same idea is refused.
		expect(await convertIdeaToTask(EVENT, "p-1", "ci-1")).toEqual({
			success: false,
			error: "Idea has already been converted to task: 005-cache-the-price-list",
		});
	});

	it("describes each idea type with its own sections and metadata", async () => {
		writeIdeation({
			ideas: [
				idea("bare"),
				idea("ux", {
					type: "ui_ux_improvements",
					category: "accessibility",
					current_state: "Low contrast",
					proposed_change: "Darker text",
					user_benefit: "Readable",
					affected_components: ["Button", "Card"],
				}),
				idea("ux-min", { type: "ui_ux_improvements", category: "visual" }),
				idea("doc", {
					type: "documentation_gaps",
					estimated_effort: "trivial",
					priority: "low",
					target_audience: "contributors",
					affected_areas: ["docs/"],
				}),
				idea("sec-c", { type: "security_hardening", severity: "critical", affected_files: ["a.ts"] }),
				idea("sec-h", { type: "security_hardening", severity: "high" }),
				idea("sec-l", { type: "security_hardening", severity: "low" }),
				idea("perf", {
					type: "performance_optimizations",
					category: "bundle",
					impact: "high",
					estimated_effort: "medium",
					affected_areas: ["web"],
				}),
				idea("cq-c", { type: "code_quality", severity: "critical", estimated_effort: "large", affected_files: ["b.ts"] }),
				idea("cq-m", { type: "code_quality", severity: "major" }),
				idea("cq-s", { type: "code_quality", severity: "suggestion" }),
				idea("odd", { type: "something_else" }),
			],
		});

		const convert = async (id: string) => {
			const result = await convertIdeaToTask(EVENT, "p-1", id);
			expect(result.success).toBe(true);
			return result.data as NonNullable<typeof result.data>;
		};

		const bare = await convert("bare");
		expect(bare.description).toBe("# Idea bare\n\nAbout bare\n\n## Rationale\nBecause bare\n\n");

		const ux = await convert("ux");
		expect(ux.description).toContain(
			"## Category\naccessibility\n\n## Current State\nLow contrast\n\n" +
				"## Proposed Change\nDarker text\n\n## User Benefit\nReadable\n\n" +
				"## Affected Components\n- Button\n- Card\n\n",
		);
		expect(ux.metadata).toMatchObject({
			category: "ui_ux",
			uiuxCategory: "accessibility",
			affectedFiles: ["Button", "Card"],
			problemSolved: "Low contrast",
		});
		expect((await convert("ux-min")).description).not.toContain("Affected Components");

		expect((await convert("doc")).metadata).toMatchObject({
			category: "documentation",
			estimatedEffort: "trivial",
			priority: "low",
			targetAudience: "contributors",
			affectedFiles: ["docs/"],
		});

		expect((await convert("sec-c")).metadata).toMatchObject({
			category: "security",
			securitySeverity: "critical",
			impact: "critical",
			priority: "urgent",
			affectedFiles: ["a.ts"],
		});
		expect((await convert("sec-h")).metadata?.priority).toBe("high");
		expect((await convert("sec-l")).metadata?.priority).toBe("medium");

		expect((await convert("perf")).metadata).toMatchObject({
			category: "performance",
			performanceCategory: "bundle",
			impact: "high",
			estimatedEffort: "medium",
			affectedFiles: ["web"],
		});

		expect((await convert("cq-c")).metadata).toMatchObject({
			category: "refactoring",
			codeQualitySeverity: "critical",
			estimatedEffort: "large",
			affectedFiles: ["b.ts"],
			priority: "urgent",
		});
		expect((await convert("cq-m")).metadata?.priority).toBe("high");
		expect((await convert("cq-s")).metadata?.priority).toBe("medium");

		// An unknown type still becomes a plain feature task.
		const odd = await convert("odd");
		expect(odd.metadata).toEqual({
			sourceType: "ideation",
			ideationType: "something_else",
			ideaId: "odd",
			rationale: "Because odd",
			category: "feature",
		});

		// Each conversion took the next number.
		expect(readdirSync(specsDir()).sort()[0]).toBe("001-idea-bare");
		expect(odd.id).toBe("012-idea-odd");
	});

	it("is refused for an unknown project, a missing file or an unknown idea", async () => {
		expect(await convertIdeaToTask(EVENT, "nope", "a")).toEqual({
			success: false,
			error: "Project not found",
		});
		expect(await convertIdeaToTask(EVENT, "p-1", "a")).toEqual({
			success: false,
			error: "Ideation not found",
		});
		writeIdeation({});
		expect(await convertIdeaToTask(EVENT, "p-1", "a")).toEqual({
			success: false,
			error: "Idea not found",
		});
	});

	it("reads the ideas again once it holds the spec lock", async () => {
		writeIdeation({ ideas: [idea("a")] });
		// Another conversion holds the lock; the file is removed meanwhile.
		const lockDir = path.join(project.path, ".workpilot", ".locks");
		mkdirSync(lockDir, { recursive: true });
		const lockFile = path.join(lockDir, "spec-numbering.lock");
		writeFileSync(lockFile, String(process.pid), "utf-8");

		const pending = convertIdeaToTask(EVENT, "p-1", "a");
		await new Promise((resolve) => setTimeout(resolve, 30));
		unlinkSync(ideationFile());
		unlinkSync(lockFile);

		expect(await pending).toEqual({ success: false, error: "Ideation not found" });
		expect(readdirSync(specsDir())).toEqual([]);
	});

	it("reports a spec folder it cannot create, and releases the lock", async () => {
		writeIdeation({ ideas: [idea("a", { title: "Taken" })] });
		mkdirSync(specsDir(), { recursive: true });
		// A file already sits where the spec folder goes.
		writeFileSync(path.join(specsDir(), "001-taken"), "", "utf-8");

		const result = await convertIdeaToTask(EVENT, "p-1", "a");
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/EEXIST|ENOTDIR/);
		expect(readIdeation().ideas[0].linked_task_id).toBeUndefined();
		expect(existsSync(path.join(project.path, ".workpilot", ".locks", "spec-numbering.lock"))).toBe(false);

		state.failWrite = "task_metadata.json";
		state.writeError = "no space";
		writeIdeation({ ideas: [idea("b", { title: "Other" })] });
		expect(await convertIdeaToTask(EVENT, "p-1", "b")).toEqual({
			success: false,
			error: "Failed to convert idea to task",
		});
	});
});

describe("reading one idea for the view", () => {
	const base = { id: "i", title: "T", description: "D", rationale: "R" };

	it("fills each type's defaults when the file has nothing", () => {
		expect(transformIdeaFromSnakeCase({ ...base, type: "code_improvements" })).toMatchObject({
			status: "draft",
			buildsUpon: [],
			estimatedEffort: "small",
			affectedFiles: [],
			existingPatterns: [],
			implementationApproach: "",
		});
		expect(transformIdeaFromSnakeCase({ ...base, type: "ui_ux_improvements" })).toMatchObject({
			category: "usability",
			affectedComponents: [],
			screenshots: [],
			currentState: "",
			proposedChange: "",
			userBenefit: "",
		});
		expect(transformIdeaFromSnakeCase({ ...base, type: "documentation_gaps" })).toMatchObject({
			category: "readme",
			targetAudience: "developers",
			affectedAreas: [],
			currentDocumentation: "",
			proposedContent: "",
			priority: "medium",
			estimatedEffort: "small",
		});
		expect(transformIdeaFromSnakeCase({ ...base, type: "security_hardening" })).toMatchObject({
			category: "configuration",
			severity: "medium",
			affectedFiles: [],
			vulnerability: "",
			currentRisk: "",
			remediation: "",
			references: [],
			compliance: [],
		});
		expect(transformIdeaFromSnakeCase({ ...base, type: "performance_optimizations" })).toMatchObject({
			category: "runtime",
			impact: "medium",
			affectedAreas: [],
			currentMetric: "",
			expectedImprovement: "",
			implementation: "",
			tradeoffs: "",
			estimatedEffort: "medium",
		});
		expect(transformIdeaFromSnakeCase({ ...base, type: "code_quality" })).toMatchObject({
			category: "code_smells",
			severity: "minor",
			affectedFiles: [],
			currentState: "",
			proposedChange: "",
			codeExample: "",
			bestPractice: "",
			metrics: {},
			estimatedEffort: "medium",
			breakingChange: false,
			prerequisites: [],
		});
		// An unknown type is shown as a plain code improvement.
		expect(transformIdeaFromSnakeCase({ ...base, type: "other", status: "archived" })).toMatchObject({
			type: "code_improvements",
			status: "archived",
			buildsUpon: [],
			estimatedEffort: "small",
		});
	});

	it("reads the Python names", () => {
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "code_improvements",
				builds_upon: ["x"],
				estimated_effort: "large",
				affected_files: ["a"],
				existing_patterns: ["p"],
				implementation_approach: "do",
			}),
		).toMatchObject({
			buildsUpon: ["x"],
			estimatedEffort: "large",
			affectedFiles: ["a"],
			existingPatterns: ["p"],
			implementationApproach: "do",
		});
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "ui_ux_improvements",
				category: "visual",
				affected_components: ["B"],
				screenshots: ["s.png"],
				current_state: "c",
				proposed_change: "p",
				user_benefit: "u",
			}),
		).toMatchObject({
			category: "visual",
			affectedComponents: ["B"],
			screenshots: ["s.png"],
			currentState: "c",
			proposedChange: "p",
			userBenefit: "u",
		});
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "documentation_gaps",
				category: "api_docs",
				target_audience: "users",
				affected_areas: ["api"],
				current_documentation: "none",
				proposed_content: "guide",
				priority: "high",
				estimated_effort: "medium",
			}),
		).toMatchObject({
			category: "api_docs",
			targetAudience: "users",
			affectedAreas: ["api"],
			currentDocumentation: "none",
			proposedContent: "guide",
			priority: "high",
			estimatedEffort: "medium",
		});
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "security_hardening",
				category: "authentication",
				severity: "high",
				affected_files: ["auth.ts"],
				vulnerability: "v",
				current_risk: "r",
				remediation: "fix",
				references: ["ref"],
				compliance: ["SOC2"],
			}),
		).toMatchObject({
			category: "authentication",
			severity: "high",
			affectedFiles: ["auth.ts"],
			vulnerability: "v",
			currentRisk: "r",
			remediation: "fix",
			references: ["ref"],
			compliance: ["SOC2"],
		});
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "performance_optimizations",
				category: "database",
				impact: "low",
				affected_areas: ["db"],
				current_metric: "2s",
				expected_improvement: "1s",
				implementation: "index",
				tradeoffs: "space",
				estimated_effort: "small",
			}),
		).toMatchObject({
			category: "database",
			impact: "low",
			affectedAreas: ["db"],
			currentMetric: "2s",
			expectedImprovement: "1s",
			implementation: "index",
			tradeoffs: "space",
			estimatedEffort: "small",
		});
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "code_quality",
				category: "duplication",
				severity: "major",
				affected_files: ["d.ts"],
				current_state: "c",
				proposed_change: "p",
				code_example: "x()",
				best_practice: "DRY",
				metrics: { lines: 10 },
				estimated_effort: "trivial",
				breaking_change: true,
				prerequisites: ["tests"],
			}),
		).toMatchObject({
			category: "duplication",
			severity: "major",
			affectedFiles: ["d.ts"],
			currentState: "c",
			proposedChange: "p",
			codeExample: "x()",
			bestPractice: "DRY",
			metrics: { lines: 10 },
			estimatedEffort: "trivial",
			breakingChange: true,
			prerequisites: ["tests"],
		});
	});

	it("reads the view's own names", () => {
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "code_improvements",
				buildsUpon: ["x"],
				estimatedEffort: "medium",
				affectedFiles: ["a"],
				existingPatterns: ["p"],
				implementationApproach: "do",
			}),
		).toMatchObject({
			buildsUpon: ["x"],
			estimatedEffort: "medium",
			affectedFiles: ["a"],
			existingPatterns: ["p"],
			implementationApproach: "do",
		});
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "ui_ux_improvements",
				affectedComponents: ["B"],
				currentState: "c",
				proposedChange: "p",
				userBenefit: "u",
			}),
		).toMatchObject({ affectedComponents: ["B"], currentState: "c", proposedChange: "p", userBenefit: "u" });
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "documentation_gaps",
				targetAudience: "users",
				affectedAreas: ["api"],
				currentDocumentation: "none",
				proposedContent: "guide",
				estimatedEffort: "large",
			}),
		).toMatchObject({
			targetAudience: "users",
			affectedAreas: ["api"],
			currentDocumentation: "none",
			proposedContent: "guide",
			estimatedEffort: "large",
		});
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "security_hardening",
				affectedFiles: ["auth.ts"],
				currentRisk: "r",
			}),
		).toMatchObject({ affectedFiles: ["auth.ts"], currentRisk: "r" });
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "performance_optimizations",
				affectedAreas: ["db"],
				currentMetric: "2s",
				expectedImprovement: "1s",
				estimatedEffort: "large",
			}),
		).toMatchObject({
			affectedAreas: ["db"],
			currentMetric: "2s",
			expectedImprovement: "1s",
			estimatedEffort: "large",
		});
		expect(
			transformIdeaFromSnakeCase({
				...base,
				type: "code_quality",
				affectedFiles: ["d.ts"],
				currentState: "c",
				proposedChange: "p",
				codeExample: "x()",
				bestPractice: "DRY",
				estimatedEffort: "small",
				breakingChange: true,
			}),
		).toMatchObject({
			affectedFiles: ["d.ts"],
			currentState: "c",
			proposedChange: "p",
			codeExample: "x()",
			bestPractice: "DRY",
			estimatedEffort: "small",
			breakingChange: true,
		});
	});
});
