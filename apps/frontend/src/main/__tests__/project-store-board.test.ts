/**
 * The project store's board state and the tasks it reads from damaged or
 * unusual spec folders: real files in a temporary project, as the board
 * finds them on disk.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../shared/types";

const h = vi.hoisted(() => ({ userData: "" }));

vi.mock("electron", () => ({ app: { getPath: () => h.userData } }));

const { ProjectStore } = await import("../project-store");

let root: string;
let projectDir: string;
let store: InstanceType<typeof ProjectStore>;
let project: Project;

const specs = () => path.join(projectDir, ".workpilot", "specs");
const worktrees = () => path.join(projectDir, ".workpilot", "worktrees", "tasks");

/** A spec folder with the given files (objects are written as JSON). */
function spec(name: string, files: Record<string, unknown>, base = specs()): string {
	const dir = path.join(base, name);
	mkdirSync(dir, { recursive: true });
	for (const [file, content] of Object.entries(files)) {
		writeFileSync(path.join(dir, file), typeof content === "string" ? content : JSON.stringify(content));
	}
	return dir;
}

const plan = (extra: Record<string, unknown> = {}) => ({
	feature: "Export the report",
	status: "in_progress",
	phases: [{ phase: 1, name: "P", subtasks: [{ id: "s1", description: "Do it", status: "pending" }] }],
	created_at: "2026-11-01T00:00:00Z",
	updated_at: "2026-11-01T00:00:00Z",
	...extra,
});

function task(id: string) {
	store.invalidateTasksCache(project.id);
	const found = store.getTasks(project.id).find((t) => t.id === id);
	if (!found) throw new Error(`no task ${id}`);
	return found;
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "wp-store-board-"));
	h.userData = path.join(root, "userData");
	projectDir = path.join(root, "app");
	mkdirSync(path.join(projectDir, ".workpilot"), { recursive: true });
	store = new ProjectStore();
	project = store.addProject(projectDir);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

const saved = () => JSON.parse(readFileSync(path.join(h.userData, "store", "projects.json"), "utf-8"));

describe("board state", () => {
	it("keeps only the open tabs of projects that still exist", () => {
		expect(store.getTabState()).toEqual({ openProjectIds: [], activeProjectId: null, tabOrder: [] });
		store.saveTabState({ openProjectIds: [project.id, "gone"], activeProjectId: "gone", tabOrder: ["gone", project.id] });
		expect(store.getTabState()).toEqual({ openProjectIds: [project.id], activeProjectId: null, tabOrder: [project.id] });
		store.saveTabState({ openProjectIds: [project.id], activeProjectId: project.id, tabOrder: [] });
		expect(saved().tabState.activeProjectId).toBe(project.id);
		store.saveTabState({ openProjectIds: [], activeProjectId: null, tabOrder: [] });
		expect(store.getTabState().activeProjectId).toBeNull();
	});

	it("keeps column preferences per project and forgets them with the project", () => {
		expect(store.getKanbanPreferences(project.id)).toBeNull();
		const prefs = { backlog: { width: 300, isCollapsed: false, isLocked: false } };
		store.saveKanbanPreferences(project.id, prefs as never);
		expect(store.getKanbanPreferences(project.id)).toEqual(prefs);
		const other = store.addProject(path.join(root, "other"));
		store.saveKanbanPreferences(other.id, prefs as never);
		expect(store.removeProject(project.id)).toBe(true);
		expect(saved().kanbanPreferences).toEqual({ [other.id]: prefs });
		expect(store.removeProject(other.id)).toBe(true);
		store.addProject(path.join(root, "third"));
	});

	it("merges each slice of a board's view state", () => {
		expect(store.getKanbanBoardState(project.id)).toBeNull();
		store.saveKanbanBoardState(project.id, { columnOrder: ["backlog", "done"] } as never);
		store.saveKanbanBoardState(project.id, { filters: { search: "x" } } as never);
		expect(store.getKanbanBoardState(project.id)).toEqual({ columnOrder: ["backlog", "done"], filters: { search: "x" } });
	});

	it("renames, re-points and re-initialises a project, saving each change", () => {
		expect(store.renameProject(project.id, "  Billing  ")?.name).toBe("Billing");
		expect(store.renameProject("gone", "x")).toBeUndefined();
		const moved = path.join(root, "moved");
		expect(store.repathProject(project.id, moved)?.path).toBe(moved);
		expect(store.repathProject("gone", moved)).toBeUndefined();
		expect(store.updateAutoBuildPath(project.id, ".workpilot")?.autoBuildPath).toBe(".workpilot");
		expect(store.updateAutoBuildPath("gone", ".workpilot")).toBeUndefined();
		expect(saved().projects[0]).toMatchObject({ name: "Billing", path: moved, autoBuildPath: ".workpilot" });
	});
});

describe("checking projects against the disk", () => {
	it("resets a project whose data folder was deleted, on re-adding it or on validation", () => {
		expect(project.autoBuildPath).toBe(".workpilot");
		rmSync(path.join(projectDir, ".workpilot"), { recursive: true });
		expect(store.addProject(projectDir).autoBuildPath).toBe("");
		expect(saved().projects[0].autoBuildPath).toBe("");

		mkdirSync(path.join(projectDir, ".workpilot"));
		store.updateAutoBuildPath(project.id, ".workpilot");
		expect(store.addProject(projectDir).autoBuildPath).toBe(".workpilot");
	});

	it("reports the projects it reset, skipping uninitialised and vanished ones", () => {
		const bare = store.addProject(path.join(root, "bare"));
		const vanished = store.addProject(path.join(root, "vanished"));
		store.updateAutoBuildPath(vanished.id, ".workpilot");
		expect(bare.autoBuildPath).toBe("");
		expect(store.validateProjects()).toEqual([]);

		rmSync(path.join(projectDir, ".workpilot"), { recursive: true });
		expect(store.validateProjects()).toEqual([project.id]);
		expect(store.getProject(project.id)?.autoBuildPath).toBe("");
		expect(store.getProject(vanished.id)?.autoBuildPath).toBe(".workpilot");
	});
});

describe("tasks from the disk", () => {
	it("serves the cached list for a few seconds, then reads again", () => {
		spec("001-first", { "implementation_plan.json": plan() });
		expect(store.getTasks(project.id)).toHaveLength(1);
		spec("002-second", { "implementation_plan.json": plan() });
		expect(store.getTasks(project.id)).toHaveLength(1);
		const now = Date.now();
		vi.spyOn(Date, "now").mockReturnValue(now + 5_000);
		expect(store.getTasks(project.id)).toHaveLength(2);
	});

	it("reads a mirrored board without caching or registering it", () => {
		const mirrorDir = path.join(root, "mirror");
		spec("001-remote", { "implementation_plan.json": plan() }, path.join(mirrorDir, ".workpilot", "specs"));
		const mirror = { ...project, id: "server-1", path: mirrorDir };
		expect(store.getMirrorTasks(mirror).map((t) => t.id)).toEqual(["001-remote"]);
		expect(store.getProject("server-1")).toBeUndefined();
	});

	it("takes a worktree's copy only for a spec of the project, and prefers the project's", () => {
		spec("001-shared", { "implementation_plan.json": plan({ status: "backlog" }) });
		spec("001-shared", { "implementation_plan.json": plan({ status: "human_review" }) }, path.join(worktrees(), "001-shared", ".workpilot", "specs"));
		spec("009-orphan", { "implementation_plan.json": plan() }, path.join(worktrees(), "009-orphan", ".workpilot", "specs"));
		mkdirSync(path.join(worktrees(), "empty"), { recursive: true });
		writeFileSync(path.join(worktrees(), "stray-file"), "");
		const tasks = store.getTasks(project.id);
		expect(tasks.map((t) => [t.id, t.location, t.status])).toEqual([["001-shared", "main", "backlog"]]);
	});

	it("reads a specs path that is not a folder as no task, and skips a spec it cannot read", () => {
		rmSync(specs(), { recursive: true, force: true });
		writeFileSync(specs(), "not a folder");
		expect(store.getTasks(project.id)).toEqual([]);

		rmSync(specs());
		spec("001-ok", { "implementation_plan.json": plan() });
		mkdirSync(path.join(specs(), "002-broken", "implementation_plan.json"), { recursive: true });
		store.invalidateTasksCache(project.id);
		const ids = store.getTasks(project.id).map((t) => t.id);
		expect(ids).toContain("001-ok");
	});

	it("falls back when the files around a plan are damaged", () => {
		const dir = spec("001-damaged", {
			"implementation_plan.json": plan({ feature: "", description: "" }),
			"requirements.json": "{broken",
			"task_metadata.json": "{broken",
			"pause_state.json": { reason: "rate limit", paused_at: "2026-11-01" },
		});
		mkdirSync(path.join(dir, "spec.md"));
		const found = task("001-damaged");
		expect(found.title).toBe("Damaged");
		expect(found.description).toBe("");
		expect(found.metadata?.paused).toEqual({ reason: "rate limit", paused_at: "2026-11-01" });
	});

	it("describes a task by its imported rich text first, then by its plan", () => {
		spec("001-rich", {
			"implementation_plan.json": plan({ description: "From the plan" }),
			"requirements.json": { display_description: "<p>From the <b>tracker</b></p>" },
		});
		expect(task("001-rich").description).toBe("<p>From the <b>tracker</b></p>");
		spec("002-plan", { "implementation_plan.json": plan({ description: "From the plan" }) });
		expect(task("002-plan").description).toBe("From the plan");
	});

	it("names a task from its folder when its title is only markup or a spec id", () => {
		spec("001-markup", { "implementation_plan.json": plan({ feature: "<b><i></i></b>" }) });
		expect(task("001-markup").title).toBe("Markup");

		spec("002-rich", { "implementation_plan.json": plan({ feature: "<b>Fix the <i>login</i></b>" }) });
		expect(task("002-rich").title).toBe("Fix the login");

		spec("003-", { "implementation_plan.json": plan({ feature: "" }) });
		expect(task("003-").title).toBe("003-");

		spec("004-long", { "implementation_plan.json": plan({ feature: "A".repeat(250) }) });
		expect(task("004-long").title).toBe(`${"A".repeat(200)}…`);
	});

	it("keeps a spec heading too short to compare with the description", () => {
		spec("001-short", {
			"implementation_plan.json": plan({ feature: "" }),
			"spec.md": "# Specification: Login\n",
			"requirements.json": { task_description: "Login page shows errors" },
		});
		expect(task("001-short").title).toBe("Login");
	});

	it("never overwrites a display title already stored", () => {
		const dir = spec("001-kept", {
			"implementation_plan.json": plan({ feature: "Better title" }),
			"requirements.json": { display_title: "   " },
		});
		expect(task("001-kept").title).toBe("Better title");
		expect(JSON.parse(readFileSync(path.join(dir, "requirements.json"), "utf-8")).display_title).toBe("Better title");

		spec("002-set", {
			"implementation_plan.json": plan({ feature: "Plan feature" }),
			"requirements.json": "{broken",
		});
		expect(task("002-set").title).toBe("Plan feature");
	});

	it("moves a stale task whose subtasks are all done to review, and saves the correction", () => {
		const done = [{ id: "s1", description: "Do it", status: "completed" }];
		const dir = spec("001-stale", {
			"implementation_plan.json": plan({ status: "backlog", phases: [{ phase: 1, name: "P", subtasks: done }] }),
		});
		const found = task("001-stale");
		expect(found).toMatchObject({ status: "human_review", reviewReason: "completed" });
		expect(found.executionProgress?.phase).toBe("complete");
		const written = JSON.parse(readFileSync(path.join(dir, "implementation_plan.json"), "utf-8"));
		expect(written).toMatchObject({ status: "human_review", xstateState: "human_review", executionPhase: "complete" });

		spec("002-fresh", {
			"implementation_plan.json": plan({
				status: "backlog",
				updated_at: new Date().toISOString(),
				phases: [{ phase: 1, name: "P", subtasks: done }],
			}),
		});
		expect(task("002-fresh").status).toBe("backlog");
	});

	it("reads the phase of a task from its saved machine state", () => {
		spec("001-qa", { "implementation_plan.json": plan({ xstateState: "qa_fixing" }) });
		expect(task("001-qa").executionProgress).toMatchObject({ phase: "qa_fixing" });
		spec("002-done", { "implementation_plan.json": plan({ xstateState: "pr_created" }) });
		expect(task("002-done").executionProgress).toMatchObject({ phase: "complete", phaseProgress: 100 });
		spec("003-odd", { "implementation_plan.json": plan({ xstateState: "teleporting" }) });
		expect(task("003-odd").executionProgress).toBeUndefined();
	});
});

describe("archiving", () => {
	it("refuses metadata it cannot read, and keeps going with the other tasks", () => {
		spec("001-ok", { "implementation_plan.json": plan() });
		spec("002-bad", { "implementation_plan.json": plan(), "task_metadata.json": "{broken" });
		expect(store.archiveTasks(project.id, ["001-ok", "002-bad"], "1.6.2")).toBe(false);
		const metadata = JSON.parse(readFileSync(path.join(specs(), "001-ok", "task_metadata.json"), "utf-8"));
		expect(metadata).toMatchObject({ archivedInVersion: "1.6.2" });

		expect(store.unarchiveTasks(project.id, ["001-ok", "002-bad"])).toBe(false);
		expect(JSON.parse(readFileSync(path.join(specs(), "001-ok", "task_metadata.json"), "utf-8"))).toEqual({});
	});

	it("skips a task without metadata or without a spec when unarchiving", () => {
		spec("001-plain", { "implementation_plan.json": plan() });
		expect(store.unarchiveTasks(project.id, ["001-plain", "404-gone"])).toBe(true);
		expect(existsSync(path.join(specs(), "001-plain", "task_metadata.json"))).toBe(false);
		expect(store.unarchiveTasks("gone", ["x"])).toBe(false);
	});
});
