/**
 * Tests for the TASK_DUPLICATE IPC handler.
 *
 * Verifies that duplicating a task clones the spec-defining artifacts
 * (spec.md, requirements.json, task_metadata.json, attachments) into a fresh
 * backlog task while:
 *  - retitling spec.md H1 / requirements.display_title / plan.feature,
 *  - stripping runtime + tracker metadata (PR/worktree/archive/pause, Azure,
 *    Jira, GitHub, GitLab, Linear, importSource),
 *  - writing a fresh empty implementation_plan.json (no phases),
 *  - NOT copying runtime artifacts (QA report, progress, conversation logs).
 */
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ipcMain } from "electron";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../../shared/constants";
import type { Project, Task } from "../../../../shared/types";
import type { AgentManager } from "../../../agent";
import { registerTaskCRUDHandlers } from "../crud-handlers";

// Capture handlers registered through ipcMain.handle. Spread the shared electron
// mock so transitive imports (app, BrowserWindow, nativeImage…) keep working.
vi.mock("electron", async (importOriginal) => {
	const actual = (await importOriginal()) as Record<string, unknown>;
	return {
		...actual,
		ipcMain: { handle: vi.fn() },
	};
});

// vi.mock factories are hoisted above the imports, so the shared mock state has
// to be hoisted with them (cannot reference module-level consts otherwise).
const { mockProjects, mockTasksByProject, invalidateTasksCache, fsFail } = vi.hoisted(
	() => ({
		mockProjects: [] as Project[],
		mockTasksByProject: new Map<string, Task[]>(),
		invalidateTasksCache: vi.fn(),
		fsFail: { copy: false },
	}),
);

// The real file system, except a copy of the attachments refused on demand.
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		cpSync: (...args: Parameters<typeof actual.cpSync>) => {
			if (fsFail.copy) throw new Error("copy refused");
			return actual.cpSync(...args);
		},
	};
});

// Mock the project store used by both crud-handlers and findTaskAndProject.
vi.mock("../../../project-store", () => ({
	projectStore: {
		getProjects: () => mockProjects,
		getTasks: (projectId: string) => mockTasksByProject.get(projectId) || [],
		invalidateTasksCache,
	},
}));

// The captured IPC handlers differ in arity and payload shape, so the test
// helper deliberately keeps a loose signature.
// biome-ignore lint/suspicious/noExplicitAny: varied IPC handler shapes in a test helper
type Handler = (...args: any[]) => any;

function createProject(rootPath: string): Project {
	return {
		id: "proj-1",
		name: "Test Project",
		path: rootPath,
		autoBuildPath: ".workpilot",
		createdAt: new Date().toISOString(),
		lastOpenedAt: new Date().toISOString(),
	} as unknown as Project;
}

describe("TASK_DUPLICATE handler", () => {
	let tmpRoot: string;
	let specsDir: string;
	let registeredHandlers: Map<string, Handler>;
	let duplicateHandler: Handler;

	const sourceSpecId = "001-original-feature";

	beforeEach(() => {
		vi.clearAllMocks();
		fsFail.copy = false;
		mockProjects.length = 0;
		mockTasksByProject.clear();

		// Real temp filesystem for the spec artifacts.
		tmpRoot = mkdtempSync(path.join(tmpdir(), "wp-dup-"));
		specsDir = path.join(tmpRoot, ".workpilot", "specs");
		const sourceDir = path.join(specsDir, sourceSpecId);
		mkdirSync(sourceDir, { recursive: true });

		writeFileSync(
			path.join(sourceDir, "spec.md"),
			"# Original Feature\n\n## Overview\nDo the thing.\n",
			"utf-8",
		);
		writeFileSync(
			path.join(sourceDir, "requirements.json"),
			JSON.stringify(
				{
					task_description: "Do the thing.",
					workflow_type: "feature",
					display_title: "Original Feature",
					acceptance_criteria: ["AC1"],
				},
				null,
				2,
			),
			"utf-8",
		);
		writeFileSync(
			path.join(sourceDir, "task_metadata.json"),
			JSON.stringify(
				{
					sourceType: "imported",
					category: "feature",
					complexity: "medium",
					acceptanceCriteria: ["AC1"],
					prUrl: "https://github.com/x/y/pull/1",
					archivedAt: "2026-01-01T00:00:00.000Z",
					azureDevOpsIdentifier: "12345",
					azureDevOpsUrl: "https://dev.azure.com/x/y/_workitems/edit/12345",
					jiraIdentifier: "PROJ-1",
					importSource: "azure-devops",
					paused: {
						enabled: true,
						paused_at: "2026-01-01T00:00:00.000Z",
						paused_subtask_id: null,
					},
				},
				null,
				2,
			),
			"utf-8",
		);
		// Runtime artifacts that must NOT be copied.
		writeFileSync(path.join(sourceDir, "qa_report.md"), "issues", "utf-8");
		writeFileSync(path.join(sourceDir, "build-progress.txt"), "50%", "utf-8");
		writeFileSync(
			path.join(sourceDir, "conversation.jsonl"),
			'{"role":"user"}',
			"utf-8",
		);
		// Implementation plan WITH phases (clone must reset this).
		writeFileSync(
			path.join(sourceDir, "implementation_plan.json"),
			JSON.stringify({
				feature: "Original Feature",
				description: "Do the thing.",
				status: "in_progress",
				phases: [{ phase: 1, name: "P1", type: "code", subtasks: [] }],
			}),
			"utf-8",
		);
		// Attachment that must be copied.
		mkdirSync(path.join(sourceDir, "attachments"), { recursive: true });
		writeFileSync(
			path.join(sourceDir, "attachments", "diagram.png"),
			Buffer.from([0x89, 0x50, 0x4e, 0x47]),
		);

		const project = createProject(tmpRoot);
		const task: Task = {
			id: sourceSpecId,
			specId: sourceSpecId,
			projectId: project.id,
			title: "Original Feature",
			description: "Do the thing.",
			status: "human_review",
			subtasks: [],
			logs: [],
			metadata: {
				sourceType: "imported",
				category: "feature",
				complexity: "medium",
				acceptanceCriteria: ["AC1"],
				prUrl: "https://github.com/x/y/pull/1",
				archivedAt: "2026-01-01T00:00:00.000Z",
				azureDevOpsIdentifier: "12345",
				azureDevOpsUrl:
					"https://dev.azure.com/x/y/_workitems/edit/12345",
				jiraIdentifier: "PROJ-1",
				importSource: "azure-devops",
				paused: {
					enabled: true,
					paused_at: "2026-01-01T00:00:00.000Z",
					paused_subtask_id: null,
				},
			},
			createdAt: new Date(),
			updatedAt: new Date(),
		};
		mockProjects.push(project);
		mockTasksByProject.set(project.id, [task]);

		// Register handlers and capture the duplicate one.
		registeredHandlers = new Map();
		(ipcMain.handle as ReturnType<typeof vi.fn>).mockImplementation(
			(channel: string, handler: Handler) => {
				registeredHandlers.set(channel, handler);
			},
		);
		registerTaskCRUDHandlers({} as AgentManager);
		const handler = registeredHandlers.get(IPC_CHANNELS.TASK_DUPLICATE);
		if (!handler) throw new Error("TASK_DUPLICATE handler not registered");
		duplicateHandler = handler;
	});

	afterEach(() => {
		rmSync(tmpRoot, { recursive: true, force: true });
	});

	it("registers the TASK_DUPLICATE handler", () => {
		expect(ipcMain.handle).toHaveBeenCalledWith(
			IPC_CHANNELS.TASK_DUPLICATE,
			expect.any(Function),
		);
	});

	it("creates a fresh backlog task with a new spec id", async () => {
		const result = await duplicateHandler(null, sourceSpecId);

		expect(result.success).toBe(true);
		expect(result.data.status).toBe("backlog");
		// Next free number after 001 → 002.
		expect(result.data.id).toMatch(/^002-/);
		expect(result.data.id).not.toBe(sourceSpecId);
		expect(result.data.specId).toBe(result.data.id);
		expect(result.data.subtasks).toEqual([]);
		expect(invalidateTasksCache).toHaveBeenCalledWith("proj-1");
	});

	it("returns the spec folder, like a task loaded from disk", async () => {
		// Without it the task detail's "Fichiers" tab stayed empty until the
		// board was reloaded.
		const result = await duplicateHandler(null, sourceSpecId);

		expect(result.data.location).toBe("main");
		expect(result.data.specsPath).toBe(path.join(specsDir, result.data.id));
		expect(existsSync(result.data.specsPath)).toBe(true);
	});

	it("appends a default (copy) suffix when no title override is given", async () => {
		const result = await duplicateHandler(null, sourceSpecId);
		expect(result.data.title).toBe("Original Feature (copy)");
	});

	it("uses the caller-supplied title verbatim", async () => {
		const result = await duplicateHandler(
			null,
			sourceSpecId,
			"Original Feature (copie)",
		);
		expect(result.data.title).toBe("Original Feature (copie)");

		const reqPath = path.join(
			specsDir,
			result.data.id,
			"requirements.json",
		);
		const req = JSON.parse(readFileSync(reqPath, "utf-8"));
		expect(req.display_title).toBe("Original Feature (copie)");
	});

	it("retitles spec.md H1 and preserves the overview", async () => {
		const result = await duplicateHandler(null, sourceSpecId);
		const specMd = readFileSync(
			path.join(specsDir, result.data.id, "spec.md"),
			"utf-8",
		);
		expect(specMd).toContain("# Original Feature (copy)");
		expect(specMd).not.toContain("# Original Feature\n");
		expect(specMd).toContain("Do the thing.");
	});

	it("preserves task_description while keeping acceptance criteria", async () => {
		const result = await duplicateHandler(null, sourceSpecId);
		const req = JSON.parse(
			readFileSync(
				path.join(specsDir, result.data.id, "requirements.json"),
				"utf-8",
			),
		);
		expect(req.task_description).toBe("Do the thing.");
		expect(req.acceptance_criteria).toEqual(["AC1"]);
	});

	it("strips runtime + tracker metadata but keeps classification", async () => {
		const result = await duplicateHandler(null, sourceSpecId);
		const meta = JSON.parse(
			readFileSync(
				path.join(specsDir, result.data.id, "task_metadata.json"),
				"utf-8",
			),
		);

		// Kept
		expect(meta.category).toBe("feature");
		expect(meta.complexity).toBe("medium");
		expect(meta.acceptanceCriteria).toEqual(["AC1"]);
		expect(meta.sourceType).toBe("manual");

		// Stripped
		expect(meta.prUrl).toBeUndefined();
		expect(meta.archivedAt).toBeUndefined();
		expect(meta.paused).toBeUndefined();
		expect(meta.azureDevOpsIdentifier).toBeUndefined();
		expect(meta.azureDevOpsUrl).toBeUndefined();
		expect(meta.jiraIdentifier).toBeUndefined();
		expect(meta.importSource).toBeUndefined();

		// Lineage marker so the UI can treat the clone like an import.
		expect(meta.duplicatedFrom).toBe(sourceSpecId);

		// And the returned task object matches the persisted metadata.
		expect(result.data.metadata.sourceType).toBe("manual");
		expect(result.data.metadata.prUrl).toBeUndefined();
		expect(result.data.metadata.azureDevOpsIdentifier).toBeUndefined();
		expect(result.data.metadata.duplicatedFrom).toBe(sourceSpecId);
	});

	it("writes a fresh empty implementation plan", async () => {
		const result = await duplicateHandler(null, sourceSpecId);
		const plan = JSON.parse(
			readFileSync(
				path.join(specsDir, result.data.id, "implementation_plan.json"),
				"utf-8",
			),
		);
		expect(plan.status).toBe("pending");
		expect(plan.phases).toEqual([]);
		expect(plan.feature).toBe("Original Feature (copy)");
		expect(plan.description).toBe("Do the thing.");
	});

	it("copies attachments", async () => {
		const result = await duplicateHandler(null, sourceSpecId);
		const copied = path.join(
			specsDir,
			result.data.id,
			"attachments",
			"diagram.png",
		);
		expect(existsSync(copied)).toBe(true);
	});

	it("does not copy runtime artifacts", async () => {
		const result = await duplicateHandler(null, sourceSpecId);
		const dir = path.join(specsDir, result.data.id);
		expect(existsSync(path.join(dir, "qa_report.md"))).toBe(false);
		expect(existsSync(path.join(dir, "build-progress.txt"))).toBe(false);
		expect(existsSync(path.join(dir, "conversation.jsonl"))).toBe(false);
	});

	it("returns an error when the task is unknown", async () => {
		const result = await duplicateHandler(null, "does-not-exist");
		expect(result.success).toBe(false);
		expect(result.error).toBeTruthy();
	});

	it("returns an error when the source spec directory is missing", async () => {
		// Point the task at a spec id that has no directory on disk.
		const ghostTask: Task = {
			...(mockTasksByProject.get("proj-1") as Task[])[0],
			id: "009-ghost",
			specId: "009-ghost",
		};
		mockTasksByProject.set("proj-1", [ghostTask]);

		const result = await duplicateHandler(null, "009-ghost");
		expect(result.success).toBe(false);
		expect(result.error).toContain("Source spec directory not found");
	});

	function source(over: Partial<Task>): Task {
		const task = { ...(mockTasksByProject.get("proj-1") as Task[])[0], ...over };
		mockTasksByProject.set("proj-1", [task]);
		return task;
	}

	it("numbers after the highest spec folder, and names an untitled task", async () => {
		mkdirSync(path.join(specsDir, "drafts"));
		mkdirSync(path.join(specsDir, "007-later"));
		writeFileSync(path.join(specsDir, "099-notes.md"), "not a spec", "utf-8");
		source({ title: "", description: undefined as unknown as string, metadata: undefined });

		const result = await duplicateHandler(null, sourceSpecId);

		expect(result.data.id).toBe("008-untitled-copy");
		expect(result.data.title).toBe("Untitled (copy)");
		expect(result.data.metadata).toEqual({ sourceType: "manual", duplicatedFrom: sourceSpecId });
	});

	it("starts at 001 when no spec folder is numbered", async () => {
		const unnumbered = path.join(specsDir, "imported");
		mkdirSync(unnumbered);
		rmSync(path.join(specsDir, sourceSpecId), { recursive: true });
		source({ id: "imported", specId: "imported" });

		const result = await duplicateHandler(null, "imported", "Again");

		expect(result.data.id).toBe("001-again");
		expect(result.data.description).toBe("Do the thing.");
		expect(existsSync(path.join(specsDir, "001-again", "attachments"))).toBe(false);
	});

	it("keeps the task's own description when requirements carry no text to reuse", async () => {
		writeFileSync(
			path.join(specsDir, sourceSpecId, "requirements.json"),
			JSON.stringify({ workflow_type: "feature" }),
			"utf-8",
		);
		source({ description: "From the card" });

		const result = await duplicateHandler(null, sourceSpecId);

		const req = JSON.parse(readFileSync(path.join(specsDir, result.data.id, "requirements.json"), "utf-8"));
		expect(req).toEqual({ workflow_type: "feature" });
		expect(result.data.description).toBe("From the card");
	});

	it("still duplicates when spec.md, requirements or attachments cannot be copied", async () => {
		const sourceDir = path.join(specsDir, sourceSpecId);
		rmSync(path.join(sourceDir, "spec.md"));
		mkdirSync(path.join(sourceDir, "spec.md"));
		writeFileSync(path.join(sourceDir, "requirements.json"), "{ cut", "utf-8");
		fsFail.copy = true;
		const errors = vi.spyOn(console, "error").mockImplementation(() => undefined);

		const result = await duplicateHandler(null, sourceSpecId);

		expect(result.success).toBe(true);
		const dir = path.join(specsDir, result.data.id);
		expect(existsSync(path.join(dir, "spec.md"))).toBe(false);
		expect(existsSync(path.join(dir, "requirements.json"))).toBe(false);
		expect(existsSync(path.join(dir, "attachments"))).toBe(false);
		expect(errors.mock.calls.map((c) => c[0])).toEqual([
			"[TASK_DUPLICATE] Failed to copy spec.md:",
			"[TASK_DUPLICATE] Failed to copy requirements.json:",
			"[TASK_DUPLICATE] Failed to copy attachments:",
		]);
		errors.mockRestore();
	});
});
