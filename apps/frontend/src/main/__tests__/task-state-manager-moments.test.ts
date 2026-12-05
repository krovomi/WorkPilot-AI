/**
 * The task state machine's less travelled moments: a build that exits cleanly
 * without saying it finished, a crash logged, the board's other listeners
 * (one that throws never breaks it), a task restored from each saved status,
 * and a status that cannot reach a window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task, TaskStatus } from "../../shared/types";
import { safeSendToRenderer } from "../ipc-handlers/utils";
import { TaskStateManager } from "../task-state-manager";

vi.mock("../ipc-handlers/utils", () => ({ safeSendToRenderer: vi.fn() }));
vi.mock("../ipc-handlers/task/plan-file-utils", () => ({
	getPlanPath: vi.fn(() => "/mock/path/implementation_plan.json"),
	persistPlanStatusAndReasonSync: vi.fn(),
}));
vi.mock("../worktree-paths", () => ({ findTaskWorktree: vi.fn(() => null) }));
vi.mock("node:fs", () => {
	const mod = { existsSync: vi.fn(() => false), readFileSync: vi.fn(() => ""), writeFileSync: vi.fn(), mkdirSync: vi.fn(), promises: {} };
	return { ...mod, default: mod };
});

const project = { id: "p1", name: "Shop", path: "/mock/project" } as Project;

function task(status: TaskStatus, extra: Partial<Task> = {}): Task {
	return {
		id: "t1",
		specId: "001-a",
		projectId: "p1",
		title: "A",
		description: "",
		status,
		subtasks: [],
		logs: [],
		createdAt: new Date(),
		updatedAt: new Date(),
		...extra,
	} as Task;
}

const phase = (p: string) => ({ executionProgress: { phase: p } }) as unknown as Partial<Task>;

let manager: TaskStateManager;

beforeEach(() => {
	manager = new TaskStateManager();
	manager.configure(() => ({}) as never);
	vi.mocked(safeSendToRenderer).mockClear();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	manager.clearAllTasks();
	vi.restoreAllMocks();
});

describe("a build that exits with code 0 without its last event", () => {
	it("moves a task still coding or in QA to review", () => {
		for (const p of ["coding", "qa_review"]) {
			manager.clearTask("t1");
			manager.handleProcessExited("t1", 0, task("in_progress", phase(p)), project);
			expect(manager.getCurrentState("t1")).toBe("human_review");
		}
		expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("synthesising QA_PASSED"));
	});

	it("leaves a waiting plan alone, and an exit with no code is a crash", () => {
		manager.handleProcessExited("t1", 0, task("human_review", { reviewReason: "plan_review" }), project);
		expect(manager.isInPlanReview("t1")).toBe(true);

		manager.clearTask("t1");
		manager.handleProcessExited("t1", null, task("in_progress", phase("coding")), project);
		expect(manager.getCurrentState("t1")).toBe("error");
		expect(manager.isInPlanReview("t1")).toBe(false);
	});

	it("of a task never seen moves nothing on the board", () => {
		manager.handleProcessExited("t1", 1);
		expect(safeSendToRenderer).not.toHaveBeenCalled();
	});
});

it("a coding failure is logged with what the task looked like", () => {
	manager.handleTaskEvent(
		"t1",
		{ type: "CODING_FAILED", sequence: 1 } as never,
		task("in_progress", { ...phase("coding"), reviewReason: "errors" }),
		project,
	);
	expect(console.error).toHaveBeenCalledWith(
		"[TaskStateManager] CODING_FAILED EVENT DETECTED:",
		expect.objectContaining({ taskId: "t1", taskStatus: "in_progress", executionPhase: "coding" }),
	);
});

describe("the board's other listeners", () => {
	it("hear every status, survive one that throws, and stop when unsubscribed", () => {
		const heard: unknown[] = [];
		const unsubscribe = manager.addStatusListener((...args) => heard.push(args));
		manager.addStatusListener(() => {
			throw new Error("listener bug");
		});
		manager.handleManualStatusChange("t1", "done", task("human_review"), project);
		expect(heard.at(-1)).toEqual(["t1", "done", undefined, "p1"]);
		expect(console.error).toHaveBeenCalledWith("[TaskStateManager] status listener failed:", expect.any(Error));

		unsubscribe();
		const count = heard.length;
		manager.handleManualStatusChange("t1", "human_review", task("done"), project);
		expect(heard).toHaveLength(count);
	});

	it("a status with no window to show it is only logged", () => {
		const alone = new TaskStateManager();
		alone.handleManualStatusChange("t1", "human_review", task("human_review"), project);
		expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("No main window, cannot emit status human_review for t1"));
		alone.clearAllTasks();
	});
});

describe("a task restored from its saved status", () => {
	it("resumes in the state of its phase or status", () => {
		const cases: [TaskStatus, Partial<Task>, string][] = [
			["in_progress", phase("planning"), "planning"],
			["in_progress", phase("qa_review"), "qa_review"],
			["in_progress", phase("qa_fixing"), "qa_fixing"],
			["in_progress", phase("idle"), "planning"],
			["in_progress", phase("paused"), "coding"],
			["ai_review", {}, "qa_review"],
			["build_failed", {}, "human_review"],
			["pr_created", {}, "pr_created"],
			["done", {}, "done"],
			["error", {}, "error"],
			["backlog", {}, "backlog"],
		];
		for (const [status, extra, state] of cases) {
			manager.clearTask("t1");
			// An unknown event only restores the actor.
			manager.handleUiEvent("t1", { type: "NOTHING" } as never, task(status, extra), project);
			expect([status, manager.getCurrentState("t1")]).toEqual([status, state]);
		}
	});
});

it("a new run forgets the last run's finish and sequence", () => {
	manager.handleTaskEvent("t1", { type: "QA_PASSED", sequence: 5, iteration: 1, testsRun: {} } as never, task("ai_review"), project);
	expect(manager.getLastSequence("t1")).toBe(5);
	expect(manager.handleTaskEvent("t1", { type: "CODING_STARTED", sequence: 1 } as never, task("ai_review"), project)).toBe(false);
	manager.resetForNewRun("t1");
	expect(manager.getLastSequence("t1")).toBeUndefined();
	// The new run counts its events from the start again.
	expect(manager.handleTaskEvent("t1", { type: "CODING_STARTED", sequence: 1 } as never, task("ai_review"), project)).toBe(true);
});
