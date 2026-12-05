// @vitest-environment node
/**
 * AgentManager: what it checks before a run, the command and environment it
 * hands to the process manager, and how a task is restarted after a profile
 * swap. The process manager and the queue are replaced by recorders; the
 * state, the swap pins and the env helpers are the real ones.
 */
import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	norm: (p: string) => p.replaceAll("\\", "/"),
	existing: new Set<string>(),
	initError: null as Error | null,
	validAuth: true,
	activeProfile: null as null | { id: string; name: string },
	setActiveProfile: [] as string[],
	registered: [] as Array<{ id: string; type: string; profileId: string; restart: (p: string) => unknown; metadata: unknown }>,
	unregistered: [] as string[],
	unregisterThrows: false,
	settings: {} as Record<string, unknown> | undefined,
	ollama: [] as string[],
	ollamaResult: { success: true } as { success: boolean; error?: string } | Error,
	metadata: undefined as Record<string, unknown> | undefined,
	plan: { providers: ["claude"], startProvider: "claude", usesClaude: true } as {
		providers: string[];
		startProvider: string;
		usesClaude: boolean;
		accounts?: Record<string, string>;
	},
	pins: undefined as Record<string, string> | undefined,
	projects: [] as Array<Record<string, unknown>>,
	python: { ready: true } as { ready: boolean; error?: string },
	autoBuild: "/backend" as string | null,
	combinedEnv: {} as Record<string, string>,
	spawns: [] as Array<{
		taskId: string;
		cwd: string;
		args: string[];
		env: Record<string, string>;
		type: string;
		projectId?: string;
		plan?: unknown;
	}>,
	envProjectPaths: [] as string[],
	killed: [] as string[],
	queue: [] as Array<[string, ...unknown[]]>,
	pm: null as unknown,
}));

vi.mock("node:fs", () => {
	const mod = { existsSync: (p: string) => h.existing.has(h.norm(p)) };
	return { ...mod, default: mod };
});

vi.mock("../../claude-profile-manager", () => {
	const manager = {
		hasValidAuth: () => h.validAuth,
		getActiveProfile: () => h.activeProfile,
		setActiveProfile: (id: string) => {
			h.setActiveProfile.push(id);
			h.activeProfile = { id, name: id };
		},
	};
	return {
		getClaudeProfileManager: () => manager,
		initializeClaudeProfileManager: () =>
			h.initError ? Promise.reject(h.initError) : Promise.resolve(manager),
	};
});

vi.mock("../../claude-profile/operation-registry", () => ({
	getOperationRegistry: () => ({
		registerOperation: (
			id: string,
			type: string,
			profileId: string,
			_name: string,
			restart: (p: string) => unknown,
			options: { metadata: unknown },
		) => h.registered.push({ id, type, profileId, restart, metadata: options.metadata }),
		unregisterOperation: (id: string) => {
			if (h.unregisterThrows) throw new Error("registry gone");
			h.unregistered.push(id);
		},
	}),
}));

vi.mock("../../services/ollama-portable", () => ({
	ensureOllamaReady: (url: string) => {
		h.ollama.push(url);
		return h.ollamaResult instanceof Error
			? Promise.reject(h.ollamaResult)
			: Promise.resolve(h.ollamaResult);
	},
}));
vi.mock("../../project-store", () => ({ projectStore: { getProjects: () => h.projects } }));
vi.mock("../../settings-utils", () => ({ readSettingsFile: () => h.settings }));

vi.mock("../task-provider-env", () => ({
	readTaskMetadataFor: () => h.metadata,
	taskEngineFromMetadata: (_metadata: unknown, _x: unknown, projectProvider?: string) => ({ projectProvider }),
	planTaskProviders: () => ({ ...h.plan, providers: [...h.plan.providers] }),
	taskAccountPins: () => h.pins,
}));

vi.mock("../agent-process", () => ({
	AgentProcessManager: class {
		configure = vi.fn();
		ensurePythonEnvReady = () => Promise.resolve(h.python);
		getAutoBuildSourcePath = () => h.autoBuild;
		getCombinedEnv = (projectPath: string) => {
			h.envProjectPaths.push(projectPath);
			return { ...h.combinedEnv };
		};
		spawnProcess = (
			taskId: string,
			cwd: string,
			args: string[],
			env: Record<string, string>,
			type: string,
			projectId?: string,
			plan?: unknown,
		) => {
			h.spawns.push({ taskId, cwd, args, env, type, projectId, plan });
			return Promise.resolve();
		};
		killProcess = (taskId: string) => {
			h.killed.push(taskId);
			return true;
		};
		killAllProcesses = () => {
			h.killed.push("*");
			return Promise.resolve();
		};
	},
}));

vi.mock("../agent-queue", () => ({
	AgentQueueManager: class {
		constructor() {
			const record =
				(name: string, answer?: unknown) =>
				(...args: unknown[]) => {
					h.queue.push([name, ...args]);
					return answer;
				};
			Object.assign(this, {
				startRoadmapGeneration: record("startRoadmapGeneration"),
				startIdeationGeneration: record("startIdeationGeneration"),
				stopIdeation: record("stopIdeation", true),
				isIdeationRunning: record("isIdeationRunning", false),
				stopRoadmap: record("stopRoadmap", true),
				isRoadmapRunning: record("isRoadmapRunning", true),
				followServerRoadmap: record("followServerRoadmap", Promise.resolve()),
				followServerIdeation: record("followServerIdeation", Promise.resolve()),
			});
		}
	},
}));

import { AgentManager } from "../agent-manager";

const SPEC_RUNNER = h.norm(path.join("/backend", "runners", "spec_runner.py"));
const RUN_PY = h.norm(path.join("/backend", "run.py"));

let manager: AgentManager;
let errors: unknown[][];

function normArgs(args: string[]) {
	return args.map((a) => h.norm(a));
}

beforeEach(() => {
	h.existing = new Set([SPEC_RUNNER, RUN_PY]);
	h.initError = null;
	h.validAuth = true;
	h.activeProfile = null;
	h.setActiveProfile = [];
	h.registered = [];
	h.unregistered = [];
	h.unregisterThrows = false;
	h.settings = {};
	h.ollama = [];
	h.ollamaResult = { success: true };
	h.metadata = undefined;
	h.plan = { providers: ["claude"], startProvider: "claude", usesClaude: true };
	h.pins = undefined;
	h.projects = [];
	h.python = { ready: true };
	h.autoBuild = "/backend";
	h.combinedEnv = { BASE: "1" };
	h.spawns = [];
	h.envProjectPaths = [];
	h.killed = [];
	h.queue = [];
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	manager = new AgentManager();
	errors = [];
	manager.on("error", (...args: unknown[]) => errors.push(args));
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("checks before a run", () => {
	const starts = {
		spec: (m: AgentManager) => m.startSpecCreation("t1", "/proj", "Add login"),
		task: (m: AgentManager) => m.startTaskExecution("t1", "/proj", "001-login"),
	};

	it.each(Object.entries(starts))("%s: refuses when the profile manager cannot load", async (_k, start) => {
		h.initError = new Error("EACCES");
		await start(manager);
		expect(errors).toEqual([
			["t1", "Failed to initialize profile manager. Please check file permissions and disk space."],
		]);
		expect(h.spawns).toEqual([]);
	});

	it.each(Object.entries(starts))("%s: refuses a Claude run without a signed-in profile", async (_k, start) => {
		h.validAuth = false;
		await start(manager);
		expect(errors[0][1]).toMatch(/^Claude authentication required/);
	});

	it.each(Object.entries(starts))("%s: lets another provider run without a Claude sign-in", async (_k, start) => {
		h.validAuth = false;
		h.settings = { selectedProvider: "Mistral" };
		await start(manager);
		expect(errors).toEqual([]);
		expect(h.spawns).toHaveLength(1);
	});

	it.each(Object.entries(starts))("%s: follows the task's own providers when it has metadata", async (_k, start) => {
		h.validAuth = false;
		h.metadata = { provider: "openai" };
		h.plan = { providers: ["openai"], startProvider: "openai", usesClaude: false };
		await start(manager);
		expect(errors).toEqual([]);
		expect(h.spawns[0].plan).toMatchObject({ providers: ["openai"], usesClaude: false });
	});

	const allStarts = {
		...starts,
		qa: (m: AgentManager) => m.startQAProcess("t1", "/proj", "001-login"),
	};

	it.each(Object.entries(allStarts))("%s: refuses when Python is not ready", async (_k, start) => {
		h.python = { ready: false, error: "venv broken" };
		await start(manager);
		expect(errors).toEqual([["t1", "Python environment not ready: venv broken"]]);
	});

	it.each(Object.entries(allStarts))("%s: says initialization failed when Python gives no reason", async (_k, start) => {
		h.python = { ready: false };
		await start(manager);
		expect(errors).toEqual([["t1", "Python environment not ready: initialization failed"]]);
	});

	it.each(Object.entries(allStarts))("%s: refuses without a backend folder", async (_k, start) => {
		h.autoBuild = null;
		await start(manager);
		expect(errors).toEqual([["t1", "Auto-build source path not found. Please configure it in App Settings."]]);
	});

	it.each(Object.entries(allStarts))("%s: refuses when the backend script is missing", async (_k, start) => {
		h.existing.clear();
		await start(manager);
		expect(errors[0][1]).toMatch(/(Spec runner|Run script) not found at: /);
		expect(h.spawns).toEqual([]);
	});
});

describe("startSpecCreation", () => {
	it("runs the spec runner with the task, the card's choices and the project's environment", async () => {
		h.activeProfile = { id: "work", name: "Work" };
		await manager.startSpecCreation(
			"t1",
			"/proj",
			"Add login",
			"/proj/.workpilot/specs/001",
			{ tddMode: true, verifyLoop: false, captures: "always", mobileTargets: ["ios"], useWorktree: false },
			"develop",
			"p1",
		);
		const spawn = h.spawns[0];
		expect(h.norm(spawn.cwd)).toBe("/backend");
		expect(normArgs(spawn.args)).toEqual([
			SPEC_RUNNER,
			"--task",
			"Add login",
			"--project-dir",
			"/proj",
			"--spec-dir",
			"/proj/.workpilot/specs/001",
			"--base-branch",
			"develop",
			"--auto-approve",
			"--direct",
		]);
		expect(spawn.env).toEqual({
			BASE: "1",
			TDD_MODE: "true",
			WORKPILOT_MOBILE_TARGETS: "ios",
			WORKPILOT_VERIFY_LOOP: "false",
			WORKPILOT_CAPTURES: "always",
		});
		expect(spawn).toMatchObject({ type: "task-execution", projectId: "p1" });
		expect(h.registered[0]).toMatchObject({ id: "t1", type: "spec-creation", profileId: "work" });
		expect(manager.getTaskProfileAssignment("t1")).toMatchObject({ profileId: "work", reason: "proactive" });
	});

	it("waits for a review before coding when the card asks for one", async () => {
		await manager.startSpecCreation("t1", "/proj", "Add login", undefined, { requireReviewBeforeCoding: true });
		expect(h.spawns[0].args).not.toContain("--auto-approve");
		expect(h.spawns[0].args).not.toContain("--spec-dir");
		// No active profile: nothing to register for a proactive swap.
		expect(h.registered).toEqual([]);
	});
});

describe("startTaskExecution", () => {
	it("runs run.py with the run options, the swarm settings and the resume session", async () => {
		h.settings = { swarm: { enabled: true, maxParallelAgents: 3, maxRetriesPerSubtask: 1, failFast: true } };
		await manager.startTaskExecution(
			"t1",
			"/worktree",
			"001-login",
			{
				envProjectPath: "/proj",
				useWorktree: false,
				baseBranch: "develop",
				enableStreaming: true,
				streamingSessionId: "s-1",
				resumeSessionId: "r-1",
				tddMode: false,
				captures: "never",
			},
			"p1",
		);
		const spawn = h.spawns[0];
		expect(h.envProjectPaths).toEqual(["/proj"]);
		expect(normArgs(spawn.args)).toEqual([
			RUN_PY,
			"--spec",
			"001-login",
			"--project-dir",
			"/worktree",
			"--auto-continue",
			"--force",
			"--direct",
			"--base-branch",
			"develop",
			"--enable-streaming",
			"--streaming-session-id",
			"s-1",
		]);
		expect(spawn.env).toMatchObject({
			BASE: "1",
			WORKPILOT_CAPTURES: "never",
			WORKPILOT_SWARM_MAX_PARALLEL: "3",
			WORKPILOT_SWARM_FAIL_FAST: "1",
			AUTO_CLAUDE_RESUME_SESSION_ID: "r-1",
		});
	});

	it("adds the project's cross-review provider and the card's pins to the plan", async () => {
		h.metadata = { provider: "claude" };
		h.pins = { claude: "home" };
		h.projects = [{ path: "/proj", settings: { provider: "claude", crossReview: { provider: " openai " } } }];
		await manager.startTaskExecution("t1", "/proj", "001-login");
		expect(h.spawns[0].plan).toMatchObject({ providers: ["claude", "openai"], accounts: { claude: "home" } });
	});

	it("keeps the plan's providers when the cross review already runs on one of them", async () => {
		h.metadata = { provider: "claude" };
		h.projects = [{ path: "/proj", settings: { crossReview: { provider: "claude" } } }];
		await manager.startTaskExecution("t1", "/proj", "001-login");
		expect((h.spawns[0].plan as { providers: string[] }).providers).toEqual(["claude"]);
	});
});

describe("startQAProcess", () => {
	it("runs run.py in QA mode", async () => {
		await manager.startQAProcess("t1", "/proj", "001-login", "p1");
		expect(normArgs(h.spawns[0].args)).toEqual([RUN_PY, "--spec", "001-login", "--project-dir", "/proj", "--qa"]);
		expect(h.spawns[0]).toMatchObject({ type: "qa-process", projectId: "p1" });
	});
});

describe("the local Ollama server", () => {
	it("is started at the configured address when the default provider is Ollama", async () => {
		h.settings = { selectedProvider: "ollama", globalOllamaApiUrl: " http://gpu:11434 " };
		await manager.startTaskExecution("t1", "/proj", "001-login");
		expect(h.ollama).toEqual(["http://gpu:11434"]);
	});

	it("is started on its default address for a card whose provider is Ollama", async () => {
		await manager.startSpecCreation("t1", "/proj", "Add login", undefined, { provider: "Ollama" } as never);
		expect(h.ollama).toEqual(["http://localhost:11434"]);
	});

	it("is started when one phase of the task runs on it", async () => {
		h.metadata = {};
		h.plan = { providers: ["claude", "Ollama"], startProvider: "claude", usesClaude: true };
		await manager.startQAProcess("t1", "/proj", "001-login");
		expect(h.ollama).toHaveLength(1);
	});

	it.each([
		["refuses to start", { success: false, error: "no binary" }],
		["throws", new Error("crash")],
	])("does not block the run when it %s", async (_label, result) => {
		h.settings = { selectedProvider: "ollama" };
		h.ollamaResult = result;
		await manager.startQAProcess("t1", "/proj", "001-login");
		expect(h.spawns).toHaveLength(1);
		expect(console.warn).toHaveBeenCalled();
	});

	it("is left alone for another provider", async () => {
		h.settings = undefined;
		await manager.startQAProcess("t1", "/proj", "001-login");
		expect(h.ollama).toEqual([]);
	});
});

describe("restartTask", () => {
	it("refuses a task it never started", () => {
		expect(manager.restartTask("ghost")).toBe(false);
	});

	it("restarts a build on the new profile, at most twice", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		h.activeProfile = { id: "work", name: "Work" };
		h.pins = { claude: "work" };
		h.metadata = {};
		await manager.startTaskExecution("t1", "/proj", "001-login", { baseBranch: "main" }, "p1");

		expect(manager.restartTask("t1", "home")).toBe(true);
		expect(h.setActiveProfile).toEqual(["home"]);
		expect(h.killed).toEqual(["t1"]);
		await vi.advanceTimersByTimeAsync(500);
		expect(h.spawns).toHaveLength(2);
		expect(h.spawns[1].args).toContain("main");
		// The task pinned on "work" now runs on the profile it was moved to.
		expect(h.spawns[1].plan).toMatchObject({ accounts: { claude: "home" } });

		// Same profile again: nothing to switch.
		expect(manager.restartTask("t1", "home")).toBe(true);
		expect(h.setActiveProfile).toEqual(["home"]);
		await vi.advanceTimersByTimeAsync(500);

		expect(manager.restartTask("t1")).toBe(false);
		expect(h.spawns).toHaveLength(3);
	});

	it("restarts a spec creation with its description", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		await manager.startSpecCreation("t1", "/proj", "Add login", undefined, undefined, "develop", "p1");
		manager.restartTask("t1");
		await vi.advanceTimersByTimeAsync(500);
		expect(h.spawns[1].args).toContain("Add login");
		expect(h.spawns[1].args).toContain("develop");
	});

	it("does not restart a spec creation that lost its description", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		await manager.startSpecCreation("t1", "/proj", "", undefined);
		manager.restartTask("t1");
		await vi.advanceTimersByTimeAsync(500);
		expect(h.spawns).toHaveLength(1);
		expect(console.error).toHaveBeenCalledWith(
			"[AgentManager] Cannot restart spec creation: taskDescription is missing",
		);
	});

	it("restarts when the registry asks for a proactive swap", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		h.activeProfile = { id: "work", name: "Work" };
		await manager.startTaskExecution("t1", "/proj", "001-login");
		h.registered[0].restart("home");
		expect(h.setActiveProfile).toEqual(["home"]);
		await vi.advanceTimersByTimeAsync(500);
		expect(h.spawns).toHaveLength(2);
	});

	it("restarts on an auto-swap event from the process manager", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		await manager.startTaskExecution("t1", "/proj", "001-login");
		manager.emit("auto-swap-restart-task", "t1", "home");
		await vi.advanceTimersByTimeAsync(500);
		expect(h.spawns).toHaveLength(2);
	});
});

describe("context cleanup after a run exits", () => {
	beforeEach(() => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
	});

	it("forgets a task that succeeded", async () => {
		await manager.startTaskExecution("t1", "/proj", "001-login");
		manager.emit("exit", "t1", 0);
		await vi.advanceTimersByTimeAsync(1000);
		expect(h.unregistered).toEqual(["t1"]);
		expect(manager.restartTask("t1")).toBe(false);
	});

	it("keeps a failed task for a restart until it ran out of swaps", async () => {
		await manager.startTaskExecution("t1", "/proj", "001-login");
		manager.emit("exit", "t1", 1);
		await vi.advanceTimersByTimeAsync(1000);
		expect(h.unregistered).toEqual([]);

		manager.restartTask("t1");
		await vi.advanceTimersByTimeAsync(500);
		manager.restartTask("t1");
		await vi.advanceTimersByTimeAsync(500);
		manager.emit("exit", "t1", 1);
		await vi.advanceTimersByTimeAsync(1000);
		expect(h.unregistered).toEqual(["t1"]);
	});

	it("ignores an exit from before a restart", async () => {
		await manager.startTaskExecution("t1", "/proj", "001-login");
		manager.emit("exit", "t1", 0);
		manager.restartTask("t1");
		await vi.advanceTimersByTimeAsync(500);
		await vi.advanceTimersByTimeAsync(500);
		expect(h.unregistered).toEqual([]);
		expect(manager.restartTask("t1")).toBe(true);
	});

	it("does nothing for a task it does not know", async () => {
		manager.emit("exit", "ghost", 0);
		await vi.advanceTimersByTimeAsync(1000);
		expect(h.unregistered).toEqual([]);
	});
});

describe("haltTask", () => {
	it("kills the task and forgets it so no swap restarts it", async () => {
		await manager.startTaskExecution("t1", "/proj", "001-login");
		expect(manager.haltTask("t1")).toBe(true);
		expect(h.killed).toEqual(["t1"]);
		expect(h.unregistered).toEqual(["t1"]);
		expect(manager.restartTask("t1")).toBe(false);
	});

	it("still forgets the task when the registry fails", async () => {
		await manager.startTaskExecution("t1", "/proj", "001-login");
		h.unregisterThrows = true;
		manager.haltTask("t1");
		expect(manager.restartTask("t1")).toBe(false);
	});
});

describe("haltTaskAndWait", () => {
	const track = (child: unknown) =>
		(manager as unknown as { state: { addProcess: (id: string, p: unknown) => void } }).state.addProcess("t1", {
			taskId: "t1",
			process: child,
			startedAt: new Date(),
			spawnId: 1,
		});
	const child = (exitCode: number | null = null) =>
		Object.assign(new EventEmitter(), { exitCode, signalCode: null });

	it("halts the task and waits for its process to exit", async () => {
		const running = child();
		track(running);
		let done = false;
		const waiting = manager.haltTaskAndWait("t1").then(() => {
			done = true;
		});
		await Promise.resolve();
		expect(h.killed).toEqual(["t1"]);
		expect(done).toBe(false);
		running.emit("exit", 0);
		await waiting;
		expect(done).toBe(true);
	});

	it("stops waiting after the timeout", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		track(child());
		const waiting = manager.haltTaskAndWait("t1", 500);
		await vi.advanceTimersByTimeAsync(500);
		await waiting;
		expect(h.killed).toEqual(["t1"]);
	});

	it("does not wait for a process that already exited, or none", async () => {
		track(child(0));
		await manager.haltTaskAndWait("t1");
		await manager.haltTaskAndWait("t2");
		expect(h.killed).toEqual(["t1", "t2"]);
	});
});

describe("delegation", () => {
	it("passes roadmap and ideation work to the queue", () => {
		const project = { id: "p1" } as never;
		manager.startRoadmapGeneration("p1", "/proj", true, true, false);
		manager.startIdeationGeneration("p1", "/proj", { types: [] } as never, true);
		expect(manager.stopIdeation("p1")).toBe(true);
		expect(manager.isIdeationRunning("p1")).toBe(false);
		expect(manager.stopRoadmap("p1")).toBe(true);
		expect(manager.isRoadmapRunning("p1")).toBe(true);
		manager.followServerRoadmap(project, "job-1");
		manager.followServerIdeation(project, "job-2");
		expect(h.queue.map(([name]) => name)).toEqual([
			"startRoadmapGeneration",
			"startIdeationGeneration",
			"stopIdeation",
			"isIdeationRunning",
			"stopRoadmap",
			"isRoadmapRunning",
			"followServerRoadmap",
			"followServerIdeation",
		]);
		expect(h.queue[6]).toEqual(["followServerRoadmap", project, { jobId: "job-1" }]);
	});

	it("passes kills and configuration to the process manager", async () => {
		manager.configure("/py", "/backend");
		await manager.killAll();
		expect(manager.killTask("t1")).toBe(true);
		expect(h.killed).toEqual(["*", "t1"]);
	});
});

describe("running tasks", () => {
	function track(taskId: string, stdin?: Record<string, unknown>) {
		const state = (manager as unknown as { state: { addProcess: (id: string, p: unknown) => void } }).state;
		state.addProcess(taskId, { taskId, process: stdin ? { stdin } : null, startedAt: new Date(), spawnId: 1 });
	}

	it("lists running tasks and their sessions", () => {
		track("t1");
		manager.assignProfileToTask("t1", "work", "Work", "manual");
		manager.updateTaskSession("t1", "sess-1");
		expect(manager.isRunning("t1")).toBe(true);
		expect(manager.getRunningTasks()).toEqual(["t1"]);
		expect(manager.getRunningTasksByProfile()).toEqual({ byProfile: { work: ["t1"] }, totalRunning: 1 });
		expect(manager.getTaskSessionId("t1")).toBe("sess-1");
	});

	it("writes an answer to a running task's stdin only when it can be read", () => {
		const write = vi.fn();
		track("open", { write, destroyed: false, writable: true });
		track("closed", { write, destroyed: true, writable: true });
		track("ended", { write, destroyed: false, writable: false });
		track("setup");
		expect(manager.writeToTaskStdin("open", "yes\n")).toBe(true);
		expect(manager.writeToTaskStdin("closed", "yes\n")).toBe(false);
		expect(manager.writeToTaskStdin("ended", "yes\n")).toBe(false);
		expect(manager.writeToTaskStdin("setup", "yes\n")).toBe(false);
		expect(manager.writeToTaskStdin("ghost", "yes\n")).toBe(false);
		expect(write).toHaveBeenCalledTimes(1);
	});
});

describe("taskNeedsClaudeAuth", () => {
	it("answers from the task's plan, else from the default provider", () => {
		h.settings = { selectedProvider: "anthropic" };
		expect(manager.taskNeedsClaudeAuth("/proj", "001", "coding")).toBe(true);
		h.metadata = {};
		h.plan = { providers: ["openai"], startProvider: "openai", usesClaude: false };
		expect(manager.taskNeedsClaudeAuth("/proj", "001", "coding")).toBe(false);
	});
});
