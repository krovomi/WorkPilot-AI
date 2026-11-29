/**
 * Agent events → renderer: logs, errors, limits and auth failures reach the
 * window with the task's project; an exit moves the card only when the task
 * did not stop on purpose; lifecycle events reach the state machine and the
 * plan files of the project and of its worktree.
 */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../shared/types";

const sent = vi.hoisted(() => [] as unknown[][]);
vi.mock("../utils", () => ({
	safeSendToRenderer: (_win: unknown, ...args: unknown[]) => {
		sent.push(args);
		return true;
	},
}));

const state = vi.hoisted(() => ({
	configure: vi.fn(),
	getCurrentState: vi.fn((): string | undefined => undefined),
	handleProcessExited: vi.fn(),
	handleTaskEvent: vi.fn(() => true),
	getLastSequence: vi.fn((): number | undefined => undefined),
	setLastSequence: vi.fn(),
}));
vi.mock("../../task-state-manager", () => ({ taskStateManager: state }));

const watcher = vi.hoisted(() => ({
	current: null as unknown,
	plan: null as unknown,
	throws: 0,
}));
vi.mock("../../file-watcher", async () => {
	const { EventEmitter: Emitter } = await import("node:events");
	const emitter = Object.assign(new Emitter(), {
		getCurrentPlan: () => {
			if (watcher.throws > 0) {
				watcher.throws -= 1;
				throw new Error("watcher gone");
			}
			return watcher.plan;
		},
		unwatch: vi.fn(),
	});
	watcher.current = emitter;
	return { fileWatcher: emitter };
});
const titles = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("../../title-generator", async () => {
	const { EventEmitter: Emitter } = await import("node:events");
	titles.current = new Emitter();
	return { titleGenerator: titles.current };
});

const profiles = vi.hoisted(() => ({
	getProfile: vi.fn((id: string) => (id === "p1" ? { id: "p1", name: "Work" } : undefined)),
	getActiveProfile: vi.fn(() => ({ id: "active", name: "Main" }) as { id: string; name: string } | undefined),
}));
vi.mock("../../claude-profile-manager", () => ({
	getClaudeProfileManager: () => profiles,
}));
const announceBackendPause = vi.hoisted(() => vi.fn());
vi.mock("../../backend-pause-notify", () => ({ announceBackendPause }));
const startCiSuite = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../ci-pipeline-service", () => ({
	ciPipelineService: { startCiSuite },
}));
const worktree = vi.hoisted(() => ({ path: null as string | null }));
vi.mock("../../worktree-paths", () => ({
	findTaskWorktree: () => worktree.path,
}));
const plans = vi.hoisted(() => ({
	persistPlanLastEventSync: vi.fn(),
	persistPlanPhaseSync: vi.fn(),
	persistPlanStatusAndReasonSync: vi.fn(),
}));
vi.mock("../task/plan-file-utils", async (importOriginal) => ({
	...(await importOriginal<typeof import("../task/plan-file-utils")>()),
	...plans,
}));
const sandboxEvent = vi.hoisted(() => vi.fn(() => false));
vi.mock("../task-sandbox-handlers", () => ({ handleSandboxTaskEvent: sandboxEvent }));
const parseMcpAppViewEvent = vi.hoisted(() => vi.fn());
vi.mock("../task/mcp-app-handlers", () => ({ parseMcpAppViewEvent }));
const variants = vi.hoisted(() => ({ bestOfN: new Set<string>(), bench: new Set<string>() }));
vi.mock("../task/best-of-n-handlers", () => ({
	isBestOfNVariant: (id: string) => variants.bestOfN.has(id),
}));
vi.mock("../bench-handlers", () => ({
	isBenchBuild: (id: string) => variants.bench.has(id),
}));
const lookup = vi.hoisted(() => ({
	find: vi.fn(),
}));
vi.mock("../task/shared", () => ({
	findTaskAndProject: (...args: unknown[]) => lookup.find(...args),
}));
const announceSplit = vi.hoisted(() => vi.fn());
vi.mock("../task/split-events", () => ({ announceSplit }));
const permissions = vi.hoisted(() => ({
	clearTaskPermissions: vi.fn(),
	handlePermissionTaskEvent: vi.fn(() => false),
}));
vi.mock("../task-permission-handlers", () => permissions);
const registerProviderFailover = vi.hoisted(() => vi.fn());
vi.mock("../../provider-failover/provider-failover", () => ({
	registerProviderFailover,
}));

import { IPC_CHANNELS } from "../../../shared/constants";
import type { AgentManager } from "../../agent";
import { registerAgenteventsHandlers } from "../agent-events-handlers";

const root = mkdtempSync(path.join(tmpdir(), "agent-events-"));
const projectDir = path.join(root, "repo");
const worktreeDir = path.join(root, "worktree");
const specDir = (base: string) => path.join(base, ".workpilot", "specs", "001-a");
const planFile = (base: string) => path.join(specDir(base), "implementation_plan.json");

const project = {
	id: "proj-1",
	name: "P",
	path: projectDir,
	autoBuildPath: ".workpilot",
} as unknown as Project;
const task = {
	id: "t1",
	specId: "001-a",
	projectId: "proj-1",
	title: "Add login",
} as unknown as Task;

let agents: EventEmitter;
const fileWatcher = () => watcher.current as EventEmitter & { unwatch: ReturnType<typeof vi.fn> };

function writePlan(base: string, content: unknown) {
	mkdirSync(specDir(base), { recursive: true });
	writeFileSync(planFile(base), typeof content === "string" ? content : JSON.stringify(content), "utf-8");
}

beforeEach(() => {
	rmSync(projectDir, { recursive: true, force: true });
	rmSync(worktreeDir, { recursive: true, force: true });
	sent.length = 0;
	vi.clearAllMocks();
	state.getCurrentState.mockReturnValue(undefined);
	state.handleTaskEvent.mockReturnValue(true);
	state.getLastSequence.mockReturnValue(undefined);
	sandboxEvent.mockReturnValue(false);
	permissions.handlePermissionTaskEvent.mockReturnValue(false);
	watcher.plan = null;
	watcher.throws = 0;
	worktree.path = null;
	variants.bestOfN.clear();
	variants.bench.clear();
	lookup.find.mockImplementation(() => ({ task, project }));
	fileWatcher().removeAllListeners();
	(titles.current as EventEmitter).removeAllListeners();
	agents = new EventEmitter();
	registerAgenteventsHandlers(agents as unknown as AgentManager, () => null);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("registration", () => {
	it("configures the state machine and the provider failover", () => {
		expect(state.configure).toHaveBeenCalled();
		expect(registerProviderFailover).toHaveBeenCalledWith(agents);
	});
});

describe("logs and errors", () => {
	it("forwards a log with the event's project, or the task's own", () => {
		agents.emit("log", "t1", "line", "proj-9");
		agents.emit("log", "t1", "line2");
		lookup.find.mockReturnValueOnce({});
		agents.emit("log", "t1", "line3");
		expect(sent).toEqual([
			[IPC_CHANNELS.TASK_LOG, "t1", "line", "proj-9"],
			[IPC_CHANNELS.TASK_LOG, "t1", "line2", "proj-1"],
			[IPC_CHANNELS.TASK_LOG, "t1", "line3", undefined],
		]);
	});

	it("forwards an error the same way", () => {
		agents.emit("error", "t1", "boom", "proj-9");
		agents.emit("error", "t1", "boom2");
		lookup.find.mockReturnValueOnce({});
		agents.emit("error", "t1", "boom3");
		expect(sent).toEqual([
			[IPC_CHANNELS.TASK_ERROR, "t1", "boom", "proj-9"],
			[IPC_CHANNELS.TASK_ERROR, "t1", "boom2", "proj-1"],
			[IPC_CHANNELS.TASK_ERROR, "t1", "boom3", undefined],
		]);
	});

	it("forwards file watcher errors with the task's project", () => {
		fileWatcher().emit("error", "t1", "watch failed");
		lookup.find.mockReturnValueOnce({});
		fileWatcher().emit("error", "t1", "again");
		expect(sent).toEqual([
			[IPC_CHANNELS.TASK_ERROR, "t1", "watch failed", "proj-1"],
			[IPC_CHANNELS.TASK_ERROR, "t1", "again", undefined],
		]);
	});
});

describe("rate limits and auth failures", () => {
	it("forwards limits from builds and from the title generator", () => {
		agents.emit("sdk-rate-limit", { taskId: "t1", source: "task" });
		agents.emit("sdk-rate-limit", { source: "other" });
		(titles.current as EventEmitter).emit("sdk-rate-limit", { source: "title" });
		expect(sent.map((s) => s[0])).toEqual([
			IPC_CHANNELS.CLAUDE_SDK_RATE_LIMIT,
			IPC_CHANNELS.CLAUDE_SDK_RATE_LIMIT,
			IPC_CHANNELS.CLAUDE_SDK_RATE_LIMIT,
		]);
	});

	it("names the failing profile, or the active one, with a default message", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		agents.emit("auth-failure", "t1", {
			profileId: "p1",
			failureType: "expired",
			message: "Token expired",
			originalError: "401",
		});
		agents.emit("auth-failure", "t2", {});
		profiles.getActiveProfile.mockReturnValueOnce(undefined);
		agents.emit("auth-failure", "t3", {});
		warn.mockRestore();
		const infos = sent.map((s) => s[1]) as Array<Record<string, unknown>>;
		expect(infos[0]).toMatchObject({
			profileId: "p1",
			profileName: "Work",
			failureType: "expired",
			message: "Token expired",
			originalError: "401",
			taskId: "t1",
		});
		expect(infos[1]).toMatchObject({
			profileId: "active",
			profileName: "Main",
			failureType: "unknown",
			message: "Authentication failed. Please re-authenticate.",
			taskId: "t2",
		});
		expect(infos[2]).toMatchObject({ profileId: "unknown", profileName: undefined });
		expect(sent[0][0]).toBe(IPC_CHANNELS.CLAUDE_AUTH_FAILURE);
	});
});

describe("exit", () => {
	it("ignores best-of-N variants and bench builds after clearing their questions", () => {
		variants.bestOfN.add("v1");
		variants.bench.add("b1");
		agents.emit("exit", "v1", 0, "task-execution");
		agents.emit("exit", "b1", 0, "task-execution");
		expect(permissions.clearTaskPermissions).toHaveBeenCalledTimes(2);
		expect(state.handleProcessExited).not.toHaveBeenCalled();
		expect(fileWatcher().unwatch).not.toHaveBeenCalled();
	});

	it("moves the card, starts the CI suite on success, and sends the final plan", () => {
		watcher.plan = { phases: [] };
		agents.emit("exit", "t1", 0, "task-execution", "proj-1");
		expect(state.handleProcessExited).toHaveBeenCalledWith("t1", 0, task, project);
		expect(startCiSuite).toHaveBeenCalledWith(project, task);
		expect(sent).toEqual([[IPC_CHANNELS.TASK_PROGRESS, "t1", { phases: [] }, "proj-1"]]);
		expect(fileWatcher().unwatch).toHaveBeenCalledWith("t1");
	});

	it("starts no CI suite on a failure or for a task it cannot find", () => {
		agents.emit("exit", "t1", 1, "task-execution");
		lookup.find.mockReturnValueOnce({});
		agents.emit("exit", "t9", 0, "task-execution", "proj-7");
		expect(state.handleProcessExited).toHaveBeenCalledTimes(2);
		expect(startCiSuite).not.toHaveBeenCalled();
	});

	it("keeps a rate-limited task in its column once", () => {
		agents.emit("sdk-rate-limit", { taskId: "t1" });
		agents.emit("exit", "t1", 1, "task-execution");
		expect(state.handleProcessExited).not.toHaveBeenCalled();
		agents.emit("exit", "t1", 1, "task-execution");
		expect(state.handleProcessExited).toHaveBeenCalledTimes(1);
	});

	it("reads a pause from the plan file, then from the pause store, then from metadata", () => {
		writePlan(projectDir, { paused: { enabled: true } });
		agents.emit("exit", "t1", 0, "task-execution");
		writePlan(projectDir, { paused: { enabled: false } });
		writeFileSync(path.join(specDir(projectDir), "pause_state.json"), '{"enabled":true}', "utf-8");
		agents.emit("exit", "t1", 0, "task-execution");
		rmSync(projectDir, { recursive: true, force: true });
		lookup.find.mockReturnValueOnce({
			task: { ...task, metadata: { paused: { enabled: true } } },
			project,
		});
		agents.emit("exit", "t1", 0, "task-execution");
		expect(state.handleProcessExited).not.toHaveBeenCalled();
		expect(announceBackendPause).toHaveBeenCalledTimes(3);
		expect(announceBackendPause).toHaveBeenCalledWith("proj-1", specDir(projectDir), "Add login");
	});

	it("does not take an unreadable plan or pause store for a pause", () => {
		watcher.throws = 1;
		writePlan(projectDir, "{broken");
		writeFileSync(path.join(specDir(projectDir), "pause_state.json"), "{broken", "utf-8");
		agents.emit("exit", "t1", 1, "task-execution");
		expect(state.handleProcessExited).toHaveBeenCalled();
	});

	it("keeps a paused task it cannot find without announcing anything", () => {
		watcher.plan = { paused: { enabled: true } };
		lookup.find.mockReturnValueOnce({});
		agents.emit("exit", "t1", 0, "spec-creation");
		expect(state.handleProcessExited).not.toHaveBeenCalled();
		expect(announceBackendPause).not.toHaveBeenCalled();
		expect(fileWatcher().unwatch).toHaveBeenCalledWith("t1");
	});

	it("reports the end of a spec creation", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		agents.emit("exit", "t1", 0, "spec-creation");
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("Spec creation completed"));
		warn.mockRestore();
	});
});

describe("task events", () => {
	it("ignores bench builds", () => {
		variants.bench.add("b1");
		agents.emit("task-event", "b1", { type: "PLANNING_STARTED" });
		expect(state.handleTaskEvent).not.toHaveBeenCalled();
	});

	it("forwards context telemetry untouched", () => {
		const event = { type: "CONTEXT_USAGE", percent: 40 };
		agents.emit("task-event", "t1", event, "proj-1");
		expect(sent).toEqual([[IPC_CHANNELS.TASK_CONTEXT_USAGE, "t1", event, "proj-1"]]);
		expect(state.handleTaskEvent).not.toHaveBeenCalled();
	});

	it("leaves sandbox and permission events to their handlers", () => {
		sandboxEvent.mockReturnValueOnce(true);
		agents.emit("task-event", "t1", { type: "SANDBOX_STATUS" });
		permissions.handlePermissionTaskEvent.mockReturnValueOnce(true);
		agents.emit("task-event", "t1", { type: "PERMISSION_REQUEST" });
		expect(state.handleTaskEvent).not.toHaveBeenCalled();
	});

	it("forwards an MCP App view only when it parses", () => {
		parseMcpAppViewEvent.mockReturnValueOnce({ id: "v" }).mockReturnValueOnce(null);
		agents.emit("task-event", "t1", { type: "MCP_APP_VIEW" }, "proj-1");
		agents.emit("task-event", "t1", { type: "MCP_APP_VIEW" }, "proj-1");
		expect(sent).toEqual([[IPC_CHANNELS.TASK_MCP_APP_VIEW, "t1", { id: "v" }, "proj-1"]]);
		expect(state.handleTaskEvent).not.toHaveBeenCalled();
	});

	it("starts the sequence from the plan, then persists the accepted event to both plans", () => {
		writePlan(projectDir, { lastEvent: { sequence: 7 } });
		writePlan(worktreeDir, {});
		worktree.path = worktreeDir;
		const event = { type: "PLANNING_STARTED", sequence: 8 };
		agents.emit("task-event", "t1", event, "proj-1");
		expect(state.setLastSequence).toHaveBeenCalledWith("t1", 7);
		expect(state.handleTaskEvent).toHaveBeenCalledWith("t1", event, task, project);
		expect(plans.persistPlanLastEventSync.mock.calls).toEqual([
			[planFile(projectDir), event],
			[planFile(worktreeDir), event],
		]);
	});

	it("skips a worktree without its plan and an event the machine refuses", () => {
		worktree.path = worktreeDir;
		agents.emit("task-event", "t1", { type: "CODING_STARTED" });
		expect(plans.persistPlanLastEventSync).toHaveBeenCalledTimes(1);
		state.handleTaskEvent.mockReturnValueOnce(false);
		agents.emit("task-event", "t1", { type: "CODING_STARTED" });
		expect(plans.persistPlanLastEventSync).toHaveBeenCalledTimes(1);
	});

	it("keeps a known sequence and ignores a plan without a usable one", () => {
		state.getLastSequence.mockReturnValueOnce(3);
		agents.emit("task-event", "t1", { type: "CODING_STARTED" });
		writePlan(projectDir, { lastEvent: { sequence: -1 } });
		agents.emit("task-event", "t1", { type: "CODING_STARTED" });
		writePlan(projectDir, "{broken");
		agents.emit("task-event", "t1", { type: "CODING_STARTED" });
		expect(state.setLastSequence).not.toHaveBeenCalled();
	});

	it("drops events for a task it cannot find", () => {
		lookup.find.mockReturnValue({});
		agents.emit("task-event", "t1", { type: "CODING_STARTED" });
		expect(state.handleTaskEvent).not.toHaveBeenCalled();
	});

	it("logs a coding failure and announces a split", () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		agents.emit("task-event", "t1", { type: "CODING_FAILED" }, "proj-1");
		expect(error).toHaveBeenCalledWith(
			expect.stringContaining("CODING_FAILED"),
			expect.objectContaining({ taskId: "t1", projectId: "proj-1" }),
		);
		error.mockRestore();
		const split = { type: "TASK_SPLIT", parts: [] };
		agents.emit("task-event", "t1", split);
		expect(announceSplit).toHaveBeenCalledWith(expect.any(Function), task, project, split);
	});
});

describe("execution progress", () => {
	it("persists the phase to the plans that exist and forwards it", () => {
		writePlan(projectDir, {});
		agents.emit("execution-progress", "t1", { phase: "planning" }, "proj-1");
		expect(plans.persistPlanPhaseSync).toHaveBeenCalledTimes(1);
		plans.persistPlanPhaseSync.mockClear();
		sent.length = 0;
		writePlan(worktreeDir, {});
		worktree.path = worktreeDir;
		const progress = { phase: "coding" };
		agents.emit("execution-progress", "t1", progress, "proj-1");
		expect(plans.persistPlanPhaseSync.mock.calls).toEqual([
			[planFile(projectDir), "coding", "proj-1"],
			[planFile(worktreeDir), "coding", "proj-1"],
		]);
		expect(sent).toEqual([[IPC_CHANNELS.TASK_EXECUTION_PROGRESS, "t1", progress, "proj-1"]]);
	});

	it("never creates a missing plan file", () => {
		worktree.path = worktreeDir;
		agents.emit("execution-progress", "t1", { phase: "coding" });
		expect(plans.persistPlanPhaseSync).not.toHaveBeenCalled();
		lookup.find.mockReturnValueOnce({});
		agents.emit("execution-progress", "t1", { phase: "coding" }, "proj-2");
		agents.emit("execution-progress", "t1", {});
		expect(sent.map((s) => s[3])).toEqual(["proj-1", "proj-2", "proj-1"]);
	});

	it("stays silent once the state machine has settled, and for bench builds", () => {
		writePlan(projectDir, {});
		state.getCurrentState.mockReturnValue("plan_review");
		agents.emit("execution-progress", "t1", { phase: "failed" });
		variants.bench.add("b1");
		agents.emit("execution-progress", "b1", { phase: "coding" });
		expect(plans.persistPlanPhaseSync).not.toHaveBeenCalled();
		expect(sent).toEqual([]);
	});
});

describe("plan progress from the file watcher", () => {
	const valid = {
		phases: [{ subtasks: [{ description: "Write the form" }] }],
	};

	it("forwards only a plan with phases and described subtasks", () => {
		fileWatcher().emit("progress", "t1", valid);
		for (const plan of [
			{ phases: [] },
			{},
			{ phases: [null] },
			{ phases: [{ subtasks: [] }] },
			{ phases: [{ subtasks: [null] }] },
			{ phases: [{ subtasks: ["text"] }] },
			{ phases: [{ subtasks: [{ description: 3 }] }] },
			{ phases: [{ subtasks: [{ description: "  " }] }] },
		]) {
			fileWatcher().emit("progress", "t1", plan);
		}
		lookup.find.mockReturnValueOnce({});
		fileWatcher().emit("progress", "t1", valid);
		expect(sent).toEqual([
			[IPC_CHANNELS.TASK_PROGRESS, "t1", valid, "proj-1"],
			[IPC_CHANNELS.TASK_PROGRESS, "t1", valid, undefined],
		]);
	});

	it("re-stamps the machine's status on both plans when the backend dropped it", () => {
		state.getCurrentState.mockReturnValue("plan_review");
		fileWatcher().emit("progress", "t1", valid);
		writePlan(worktreeDir, {});
		worktree.path = worktreeDir;
		fileWatcher().emit("progress", "t1", valid);
		expect(plans.persistPlanStatusAndReasonSync.mock.calls).toEqual([
			[planFile(projectDir), "human_review", "plan_review", "proj-1", "plan_review", "planning"],
			[planFile(projectDir), "human_review", "plan_review", "proj-1", "plan_review", "planning"],
			[planFile(worktreeDir), "human_review", "plan_review", "proj-1", "plan_review", "planning"],
		]);
	});

	it("re-stamps nothing when the plan kept its state, is invalid, or the worktree has no plan", () => {
		state.getCurrentState.mockReturnValue("some_state");
		fileWatcher().emit("progress", "t1", { ...valid, xstateState: "coding" });
		fileWatcher().emit("progress", "t1", { phases: [] });
		expect(plans.persistPlanStatusAndReasonSync).not.toHaveBeenCalled();
		worktree.path = worktreeDir;
		fileWatcher().emit("progress", "t1", valid);
		expect(plans.persistPlanStatusAndReasonSync).toHaveBeenCalledTimes(1);
		expect(plans.persistPlanStatusAndReasonSync.mock.calls[0][5]).toBe("idle");
		state.getCurrentState.mockReturnValue(undefined);
		fileWatcher().emit("progress", "t1", valid);
		expect(plans.persistPlanStatusAndReasonSync).toHaveBeenCalledTimes(1);
	});
});
