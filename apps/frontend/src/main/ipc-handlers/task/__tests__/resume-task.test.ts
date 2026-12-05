/**
 * @vitest-environment node
 *
 * Relaunching a task from where it stopped, on real spec folders: the phase a
 * pause names, the spec metadata handed to the spec pipeline, the persisted
 * session read back, and the failure state left before a relaunch.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../../shared/types";

const state = vi.hoisted(() => ({
	found: true,
	task: null as unknown,
	project: null as unknown,
	currentState: undefined as string | undefined,
	handleUiEvent: vi.fn(),
	resetForNewRun: vi.fn(),
	warn: vi.fn(),
}));

vi.mock("../../../task-state-manager", () => ({
	taskStateManager: {
		getCurrentState: () => state.currentState,
		handleUiEvent: state.handleUiEvent,
		resetForNewRun: state.resetForNewRun,
	},
}));
vi.mock("../../../project-store", () => ({ projectStore: { invalidateTasksCache: vi.fn() } }));
vi.mock("../../../file-watcher", () => ({ fileWatcher: { watch: vi.fn() } }));
vi.mock("../../../worktree-paths", () => ({ findTaskWorktree: () => null }));
vi.mock("../../../app-logger", () => ({ appLog: { info: vi.fn(), warn: state.warn } }));
vi.mock("../shared", () => ({
	findTaskAndProject: () => (state.found ? { task: state.task, project: state.project } : {}),
}));

import {
	convertTaskMetadataToSpecCreation,
	currentPausePhase,
	getSpecPaths,
	leaveFailureStateForRelaunch,
	readPersistedSessionId,
	resumePausedTask,
} from "../resume-task";

let root = "";
let project: Project;

function task(over: Partial<Task> = {}): Task {
	return { id: "t1", specId: "001-x", status: "in_progress", subtasks: [], ...over } as Task;
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "resume-task-"));
	project = { id: "p1", path: root, autoBuildPath: ".workpilot" } as Project;
	state.found = true;
	state.currentState = undefined;
	state.handleUiEvent.mockClear();
	state.resetForNewRun.mockClear();
	state.warn.mockClear();
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("currentPausePhase", () => {
	it("tells the spec pipeline from the planner by the plan file", () => {
		const t = task({ executionProgress: { phase: "planning" } as Task["executionProgress"] });
		const paths = getSpecPaths(t, project);
		expect(currentPausePhase(t, paths)).toBe("spec");
		mkdirSync(paths.specDir, { recursive: true });
		writeFileSync(path.join(paths.specDir, "implementation_plan.json"), "{}", "utf-8");
		expect(currentPausePhase(t, paths)).toBe("planning");
	});

	it("names the QA phases, and coding or QA review from the status otherwise", () => {
		const paths = getSpecPaths(task(), project);
		const at = (phase: string, status = "in_progress") =>
			currentPausePhase(
				task({ status, executionProgress: { phase } } as Partial<Task>),
				paths,
			);
		expect(at("qa_review")).toBe("qa_review");
		expect(at("qa_fixing")).toBe("qa_fixing");
		expect(at("coding")).toBe("coding");
		expect(at("idle", "ai_review")).toBe("qa_review");
	});
});

describe("convertTaskMetadataToSpecCreation", () => {
	it("has nothing to hand over without metadata", () => {
		expect(convertTaskMetadataToSpecCreation(undefined)).toBeUndefined();
	});

	it("fills the phases left empty with the defaults", () => {
		const converted = convertTaskMetadataToSpecCreation({
			provider: "openai",
			phaseModels: { coding: "opus" },
			phaseThinking: { qa: "high" },
		});
		expect(converted.provider).toBe("openai");
		expect(converted.phaseModels).toEqual({ spec: "sonnet", planning: "sonnet", coding: "opus", qa: "sonnet" });
		expect(converted.phaseThinking).toEqual({ spec: "medium", planning: "medium", coding: "medium", qa: "high" });
	});
});

describe("readPersistedSessionId", () => {
	it("starts fresh on a session file it cannot read", () => {
		mkdirSync(root, { recursive: true });
		writeFileSync(path.join(root, ".session.json"), "{ cut", "utf-8");
		expect(readPersistedSessionId(root)).toBeUndefined();
		expect(state.warn).toHaveBeenCalledWith(
			expect.stringContaining("[readPersistedSessionId] Could not read"),
			expect.any(SyntaxError),
		);
	});
});

describe("leaveFailureStateForRelaunch", () => {
	it("sends the relaunch event of a task that ended in error, then resets the counter", () => {
		state.currentState = "error";
		const t = task({ subtasks: [{ id: "s" }] as Task["subtasks"] });
		leaveFailureStateForRelaunch("t1", t, project);
		expect(state.handleUiEvent).toHaveBeenCalledWith("t1", { type: "USER_RESUMED" }, t, project);
		expect(state.resetForNewRun).toHaveBeenCalledWith("t1");
	});
});

describe("resumePausedTask", () => {
	const agent = { startSpecCreation: vi.fn(), startTaskExecution: vi.fn() };

	it("refuses an unknown task, and a task whose spec folder is gone", async () => {
		state.found = false;
		expect(await resumePausedTask(agent as never, "t1")).toEqual({ success: false, error: "Task not found" });
		state.found = true;
		state.task = task();
		state.project = project;
		expect(await resumePausedTask(agent as never, "t1")).toEqual({
			success: false,
			error: "Spec directory not found",
		});
		expect(agent.startSpecCreation).not.toHaveBeenCalled();
		expect(agent.startTaskExecution).not.toHaveBeenCalled();
	});
});
