// @vitest-environment node
/**
 * AgentProcessManager driven through real runs: a fake child process is
 * spawned, its output is written on stdout/stderr, and it exits. The state and
 * the phase parser are the real ones; only the system around them (processes,
 * disk, profiles, providers) is simulated.
 */
import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => {
	const norm = (p: string) => p.replaceAll("\\", "/");
	return {
		norm,
		existing: new Set<string>(),
		existsThrows: null as string | null,
		windows: false,
		tools: {} as Record<string, { found: boolean; path?: string; source?: string } | Error>,
		validation: { valid: true, sanitizedPath: undefined as string | undefined, reason: "" },
		python: "python3",
		spawned: [] as Array<{
			command: string;
			args: string[];
			env: Record<string, string | undefined>;
			child: unknown;
		}>,
		spawnError: null as Error | null,
		settings: {
			enabled: false,
			autoSwitchOnRateLimit: false,
			autoSwitchOnAuthFailure: false,
			proactiveSwapEnabled: false,
		},
		activeProfile: null as null | { id: string; name: string; configDir?: string },
		bestProfiles: [] as Array<null | { id: string; name: string; isAuthenticated?: boolean }>,
		setActiveProfile: [] as string[],
		lock: {
			acquire: [] as boolean[],
			locked: new Set<string>(),
			released: [] as string[],
		},
		token: null as null | (() => Promise<unknown>),
		providerEnv: {} as Record<string, string>,
		activeCredential: null as null | { provider: string },
		failover: { provider: null as string | null, otherProvider: false },
		rateLimit: { isRateLimited: false } as Record<string, unknown>,
		authFailure: { isAuthFailure: false } as Record<string, unknown>,
		projects: [] as Array<Record<string, unknown>>,
		forgeEnv: {} as Record<string, string>,
		backendEnv: {} as Record<string, string>,
		pythonReady: true,
	};
});

vi.mock("electron", () => ({
	app: {
		isPackaged: false,
		getAppPath: () => "/fake/app",
		getPath: () => "/tmp",
	},
}));

vi.mock("node:fs", () => {
	const existsSync = (p: string) => {
		const n = h.norm(p);
		if (h.existsThrows && n === h.existsThrows) throw new Error("disk unreadable");
		return h.existing.has(n);
	};
	const mod = { existsSync };
	return { ...mod, default: mod };
});

vi.mock("node:child_process", async () => {
	const { EventEmitter: Emitter } = await vi.importActual<typeof import("node:events")>("node:events");
	class FakeChild extends Emitter {
		stdout = new Emitter();
		stderr = new Emitter();
		kill = vi.fn();
	}
	const spawn = (
		command: string,
		args: string[],
		options: { env: Record<string, string | undefined> },
	) => {
		if (h.spawnError) throw h.spawnError;
		const child = new FakeChild();
		h.spawned.push({ command, args, env: options.env, child });
		return child;
	};
	const mod = { spawn };
	return { ...mod, default: mod };
});

vi.mock("../../app-logger", () => ({
	appLog: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
vi.mock("../../jev/environment", () => ({
	buildJevEnvironment: (env: Record<string, string>) => env,
}));
vi.mock("../agent-safety-env", () => ({ agentSafetyEnv: () => ({}) }));
vi.mock("../code-mode-env", () => ({ codeModeEnv: () => ({}) }));
vi.mock("../../ai-accounts/account-attribution", () => ({ processAccountsEnv: () => ({}) }));
vi.mock("../../ai-accounts/pinned-account-env", () => ({ servedAccountPins: () => undefined }));
vi.mock("../task-provider-env", () => ({ buildTaskProviderEnv: () => ({}) }));
vi.mock("../pinned-claude-profile", () => ({
	pinnedClaudeProfile: () => undefined,
	pinnedClaudeProfileEnv: () => undefined,
}));
vi.mock("../hook-bridge", () => ({ forwardTaskEventToHooks: vi.fn() }));
vi.mock("../../suite-placement/ci-route", () => ({ ciRouteAvailable: () => false }));

vi.mock("../../claude-profile/credential-utils", () => ({ clearKeychainCache: vi.fn() }));
vi.mock("../../claude-profile/token-refresh", () => ({
	ensureValidToken: vi.fn(() => (h.token ? h.token() : Promise.resolve({}))),
	markAgentRunning: vi.fn(),
	markAgentStopped: vi.fn(),
}));
vi.mock("../../claude-profile/profile-selection-lock", () => ({
	getProfileSelectionLock: () => ({
		tryAcquire: (id: string) => {
			const answer = h.lock.acquire.shift();
			return answer ?? !h.lock.locked.has(id);
		},
		isLocked: (id: string) => h.lock.locked.has(id),
		release: (id: string) => h.lock.released.push(id),
	}),
}));
vi.mock("../../claude-profile-manager", () => ({
	getClaudeProfileManager: () => ({
		getAutoSwitchSettings: () => h.settings,
		getActiveProfile: () => h.activeProfile,
		getBestAvailableProfile: () => (h.bestProfiles.length > 1 ? h.bestProfiles.shift() : h.bestProfiles[0]) ?? null,
		setActiveProfile: (id: string) => h.setActiveProfile.push(id),
	}),
}));
vi.mock("../../cli-tool-manager", () => ({
	getToolInfo: (tool: string) => {
		const info = h.tools[tool];
		if (info instanceof Error) throw info;
		return info ?? { found: false };
	},
}));
vi.mock("../../env-utils", () => ({ getAugmentedEnv: () => ({ PATH: "/usr/bin" }) }));
vi.mock("../../platform", () => ({
	isWindows: () => h.windows,
	killProcessGracefully: vi.fn(),
}));
vi.mock("../../forge/forge-credentials", () => ({ readProjectForgeEnv: () => h.forgeEnv }));
// The Jira account lent to the agents' Jira MCP server (jira-mcp-env.ts has its own tests).
vi.mock("../../forge/jira-mcp-env", () => ({
	withJiraMcpAccount: (vars: Record<string, string>) =>
		vars.JIRA_ACCOUNT_ID ? { ...vars, JIRA_API_TOKEN: "lent-jira-0000" } : vars,
}));
vi.mock("../../project-store", () => ({ projectStore: { getProjects: () => h.projects } }));
vi.mock("../../provider-failover/task-phase-provider", () => ({
	FAILOVER_REQUEST_EVENT: "provider-failover-request",
	taskPhaseProvider: () => h.failover.provider,
	chainHasOtherProvider: () => h.failover.otherProvider,
}));
vi.mock("../../python-detector", () => ({
	parsePythonCommand: (cmd: string) => [cmd, []],
	validatePythonPath: () => h.validation,
}));
vi.mock("../../python-env-manager", () => ({
	pythonEnvManager: {
		isEnvReady: () => h.pythonReady,
		initialize: vi.fn(),
		getPythonEnv: () => ({ PYTHONPATH: "/bundled/site-packages" }),
	},
	getConfiguredPythonPath: () => h.python,
}));
vi.mock("../../rate-limit-detector", () => ({
	getBestAvailableProfileEnv: () => ({ env: {}, profileId: "default" }),
	detectRateLimit: () => h.rateLimit,
	detectBillingFailure: () => ({ isBillingFailure: false }),
	detectAuthFailure: () => h.authFailure,
	createSDKRateLimitInfo: (source: string, detection: Record<string, unknown>, extra: object) => ({
		source,
		profileId: detection.profileId,
		...extra,
	}),
}));
vi.mock("../../services/credential-manager", () => ({
	credentialManager: {
		getEnvironmentVariables: () => h.providerEnv,
		getActiveCredential: () => h.activeCredential,
	},
}));
vi.mock("../../services/profile", () => ({ getAPIProfileEnv: () => Promise.resolve({}) }));
vi.mock("../../source-env", () => ({ loadBackendEnv: () => h.backendEnv }));

import { clearKeychainCache } from "../../claude-profile/credential-utils";
import { ensureValidToken, markAgentRunning, markAgentStopped } from "../../claude-profile/token-refresh";
import { killProcessGracefully } from "../../platform";
import { AgentEvents } from "../agent-events";
import { AgentProcessManager } from "../agent-process";
import { AgentState } from "../agent-state";
import { forwardTaskEventToHooks } from "../hook-bridge";

type FakeChild = EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };

let state: AgentState;
let emitter: EventEmitter;
let manager: AgentProcessManager;
let emitted: Array<[string, ...unknown[]]>;

const ENV_KEYS = ["CLAUDE_CODE_GIT_BASH_PATH", "CLAUDE_CLI_PATH", "GITHUB_CLI_PATH", "GITLAB_CLI_PATH", "DEBUG"];
const savedEnv: Record<string, string | undefined> = {};

function track(...names: string[]) {
	for (const name of names) {
		emitter.on(name, (...args: unknown[]) => emitted.push([name, ...args]));
	}
}

function events(name: string): unknown[][] {
	return emitted.filter(([n]) => n === name).map(([, ...args]) => args);
}

function lastChild(): FakeChild {
	return h.spawned[h.spawned.length - 1].child as FakeChild;
}

/** Spawn a run, write `output` on stdout and end it with `code`. */
async function run(output: string, code: number | null = 1, processType?: "spec-creation") {
	await manager.spawnProcess("t1", "/proj", ["run.py"], {}, processType ?? "task-execution", "p1");
	const child = lastChild();
	if (output) child.stdout.emit("data", Buffer.from(`${output}\n`));
	child.emit("exit", code);
	return child;
}

beforeEach(() => {
	for (const key of ENV_KEYS) {
		savedEnv[key] = process.env[key];
		delete process.env[key];
	}
	h.existing.clear();
	h.existsThrows = null;
	h.windows = false;
	h.tools = {};
	h.validation = { valid: true, sanitizedPath: undefined, reason: "" };
	h.spawned.length = 0;
	h.spawnError = null;
	h.settings = {
		enabled: false,
		autoSwitchOnRateLimit: false,
		autoSwitchOnAuthFailure: false,
		proactiveSwapEnabled: false,
	};
	h.activeProfile = null;
	h.bestProfiles = [];
	h.setActiveProfile = [];
	h.lock = { acquire: [], locked: new Set(), released: [] };
	h.token = null;
	h.providerEnv = {};
	h.activeCredential = null;
	h.failover = { provider: null, otherProvider: false };
	h.rateLimit = { isRateLimited: false };
	h.authFailure = { isAuthFailure: false };
	h.projects = [];
	h.forgeEnv = {};
	h.backendEnv = {};
	vi.clearAllMocks();

	state = new AgentState();
	emitter = new EventEmitter();
	manager = new AgentProcessManager(state, new AgentEvents(), emitter);
	emitted = [];
	track(
		"sdk-rate-limit",
		"auto-swap-restart-task",
		"auth-failure",
		"exit",
		"execution-progress",
		"error",
		"log",
		"task-event",
		"provider-failover-request",
	);
});

afterEach(() => {
	for (const key of ENV_KEYS) {
		if (savedEnv[key] === undefined) delete process.env[key];
		else process.env[key] = savedEnv[key];
	}
});

describe("configure", () => {
	it("keeps the sanitized Python path a valid one gives", () => {
		h.validation = { valid: true, sanitizedPath: "/usr/bin/python3.12", reason: "" };
		manager.configure("python3.12 ");
		expect(manager.getPythonPath()).toBe("/usr/bin/python3.12");
	});

	it("falls back to the configured Python when the given path is refused", () => {
		h.validation = { valid: false, sanitizedPath: undefined, reason: "not a python" };
		h.python = "/venv/bin/python";
		manager.configure("/tmp/evil");
		expect(manager.getPythonPath()).toBe("/venv/bin/python");
	});
});

describe("backend source detection", () => {
	it("finds the backend next to the app when the configured folder is not one", () => {
		const backend = h.norm(path.resolve("/fake/app", "..", "backend"));
		h.existing.add(backend);
		h.existing.add(h.norm(path.join(backend, "runners", "spec_runner.py")));
		manager.configure(undefined, "/nowhere");
		expect(h.norm(manager.getAutoBuildSourcePath() ?? "")).toBe(backend);
	});

	it("answers null when no candidate holds runners/spec_runner.py", () => {
		expect(manager.getAutoBuildSourcePath()).toBeNull();
		expect(manager.loadAutoBuildEnv()).toEqual({});
	});
});

describe("getCombinedEnv", () => {
	it("merges the backend .env, the project .env and the project settings, settings last", () => {
		h.existing.add("/backend");
		h.existing.add(h.norm(path.join("/backend", "runners", "spec_runner.py")));
		manager.configure(undefined, "/backend");
		h.backendEnv = { FROM_BACKEND: "1", USE_CLAUDE_MD: "true" };
		h.forgeEnv = { GITHUB_TOKEN: "ghp-test-0000", LINEAR_API_KEY: "" };
		h.projects = [
			{
				id: "p1",
				path: "/proj",
				autoBuildPath: ".workpilot",
				settings: { useClaudeMd: false, tddMode: true, verifyLoop: false },
			},
		];

		const env = manager.getCombinedEnv("/proj");

		expect(env.FROM_BACKEND).toBe("1");
		expect(env.GITHUB_TOKEN).toBe("ghp-test-0000");
		expect(env).not.toHaveProperty("LINEAR_API_KEY");
		expect(env.USE_CLAUDE_MD).toBe("false");
		expect(env.TDD_MODE).toBe("true");
		expect(env.VERIFY_ENABLED).toBe("false");
	});

	it("lends the project's Jira account to its agents' Jira MCP server", () => {
		manager.configure(undefined, "/backend");
		h.forgeEnv = { JIRA_ACCOUNT_ID: "j1" };
		h.projects = [{ id: "p1", path: "/proj", autoBuildPath: ".workpilot", settings: {} }];
		expect(manager.getCombinedEnv("/proj").JIRA_API_TOKEN).toBe("lent-jira-0000");
	});
});

describe("Git Bash path for the Claude CLI on Windows", () => {
	beforeEach(() => {
		h.windows = true;
	});

	it.each([
		["Git/cmd", "/G/Git/cmd/git.exe", "/G/Git/bin/bash.exe"],
		["Git/mingw64/bin", "/G/Git/mingw64/bin/git.exe", "/G/Git/bin/bash.exe"],
		["Git/bin", "/G/Git/bin/git.exe", "/G/Git/bin/bash.exe"],
		["another folder", "/G/Git/libexec/git.exe", "/G/Git/bin/bash.exe"],
		["one level up", "/G/Tools/Git/cmd/git.exe", "/G/Tools/bin/bash.exe"],
	])("derives bash.exe from git in %s", async (_label, gitPath, bash) => {
		h.tools.git = { found: true, path: gitPath };
		h.existing.add(bash);
		await manager.spawnProcess("t1", "/proj", []);
		expect(h.norm(h.spawned[0].env.CLAUDE_CODE_GIT_BASH_PATH ?? "")).toBe(bash);
	});

	it("sets no path when bash.exe is nowhere near git", async () => {
		h.tools.git = { found: true, path: "/G/Git/cmd/git.exe" };
		await manager.spawnProcess("t1", "/proj", []);
		expect(h.spawned[0].env).not.toHaveProperty("CLAUDE_CODE_GIT_BASH_PATH");
	});

	it("sets no path when the disk cannot be read", async () => {
		h.tools.git = { found: true, path: "/G/Git/cmd/git.exe" };
		h.existsThrows = "/G/Git/bin/bash.exe";
		await manager.spawnProcess("t1", "/proj", []);
		expect(h.spawned[0].env).not.toHaveProperty("CLAUDE_CODE_GIT_BASH_PATH");
	});

	it("still spawns when git detection throws", async () => {
		h.tools.git = new Error("where.exe failed");
		await manager.spawnProcess("t1", "/proj", []);
		expect(h.spawned).toHaveLength(1);
		expect(h.spawned[0].env).not.toHaveProperty("CLAUDE_CODE_GIT_BASH_PATH");
	});
});

describe("a run that hits a rate limit", () => {
	beforeEach(() => {
		h.rateLimit = { isRateLimited: true, profileId: "work" };
	});

	it("asks the person when auto-switch is off", async () => {
		await run("You've hit your limit");
		expect(events("sdk-rate-limit")).toEqual([[{ source: "task", profileId: "work", taskId: "t1" }]]);
		expect(events("exit")).toEqual([["t1", 1, "task-execution", "p1"]]);
		expect(events("execution-progress").some(([, p]) => (p as { phase: string }).phase === "failed")).toBe(false);
	});

	it("names the roadmap as the source for a spec run", async () => {
		await run("You've hit your limit", 1, "spec-creation");
		expect(events("sdk-rate-limit")[0][0]).toMatchObject({ source: "roadmap" });
	});

	describe("with auto-switch on", () => {
		beforeEach(() => {
			h.settings = { ...h.settings, enabled: true, autoSwitchOnRateLimit: true };
		});

		it("lets the backend pause when no other profile is left", async () => {
			await run("limit");
			expect(h.setActiveProfile).toEqual([]);
			expect(events("sdk-rate-limit")).toHaveLength(1);
			expect(events("auto-swap-restart-task")).toEqual([]);
		});

		it("gives up when the best profile is taken and the next one is locked", async () => {
			h.bestProfiles = [{ id: "home", name: "Home" }, { id: "spare", name: "Spare" }];
			h.lock.acquire = [false];
			h.lock.locked.add("spare");
			await run("limit");
			expect(h.setActiveProfile).toEqual([]);
			expect(events("sdk-rate-limit")[0][0]).not.toHaveProperty("wasAutoSwapped");
		});

		it("gives up when the next-best profile cannot be acquired either", async () => {
			h.bestProfiles = [{ id: "home", name: "Home" }, { id: "spare", name: "Spare" }];
			h.lock.acquire = [false, false];
			await run("limit");
			expect(h.setActiveProfile).toEqual([]);
		});

		it("moves the run to the next-best profile and restarts it", async () => {
			h.bestProfiles = [{ id: "home", name: "Home" }, { id: "spare", name: "Spare" }];
			h.lock.acquire = [false, true];
			await run("limit");
			expect(h.setActiveProfile).toEqual(["spare"]);
			expect(h.lock.released).toEqual(["spare"]);
			expect(events("sdk-rate-limit")[0][0]).toMatchObject({
				wasAutoSwapped: true,
				swappedToProfile: { id: "spare", name: "Spare" },
				swapReason: "reactive",
			});
			expect(events("auto-swap-restart-task")).toEqual([["t1", "spare"]]);
		});
	});
});

describe("a run that fails its sign-in", () => {
	const authFailure = {
		isAuthFailure: true,
		profileId: "work",
		failureType: "expired",
		message: "Sign in again",
		originalError: "401",
	};

	it("does not call a long run's failure a sign-in problem", async () => {
		h.authFailure = authFailure;
		const marker = (phase: string) => `__EXEC_PHASE__:${JSON.stringify({ phase })}`;
		await run([marker("planning"), marker("coding"), marker("coding"), "401 invalid"].join("\n"));
		expect(events("auth-failure")).toEqual([]);
		const failed = events("execution-progress").find(([, p]) => (p as { phase: string }).phase === "failed");
		expect(failed?.[1]).toMatchObject({ message: "Process exited with code 1", completedPhases: ["planning"] });
	});

	it("reports a plain failure when no sign-in problem shows", async () => {
		await run("Traceback: boom");
		expect(events("auth-failure")).toEqual([]);
		expect(events("execution-progress").at(-1)?.[1]).toMatchObject({ phase: "failed" });
	});

	it("asks the person to sign in when auto-switch on auth failures is off", async () => {
		h.authFailure = authFailure;
		await run("401");
		expect(events("auth-failure")).toEqual([
			["t1", { profileId: "work", failureType: "expired", message: "Sign in again", originalError: "401" }],
		]);
	});

	describe("with auto-switch on auth failures", () => {
		beforeEach(() => {
			h.authFailure = authFailure;
			h.settings = { ...h.settings, enabled: true, autoSwitchOnAuthFailure: true };
		});

		it("asks the person when no other profile is signed in", async () => {
			h.bestProfiles = [{ id: "home", name: "Home", isAuthenticated: false }];
			await run("401");
			expect(h.setActiveProfile).toEqual([]);
			expect(events("auth-failure")[0][1]).not.toHaveProperty("wasAutoSwapped");
		});

		it("hands the task to another provider when the chain has one", async () => {
			h.failover = { provider: "claude", otherProvider: true };
			await run("401");
			expect(events("provider-failover-request")).toEqual([["t1", "auth_failure"]]);
			expect(events("auth-failure")).toEqual([]);
		});

		it("moves the run to a signed-in profile and restarts it", async () => {
			h.bestProfiles = [{ id: "home", name: "Home", isAuthenticated: true }];
			await run("401");
			expect(h.setActiveProfile).toEqual(["home"]);
			expect(events("auth-failure")[0][1]).toMatchObject({
				wasAutoSwapped: true,
				swappedToProfile: { id: "home", name: "Home" },
			});
			expect(events("auto-swap-restart-task")).toEqual([["t1", "home"]]);
		});
	});
});

describe("the token refresh before a run", () => {
	beforeEach(() => {
		h.activeProfile = { id: "work", name: "Work", configDir: "/home/u/.claude-work" };
	});

	it("clears the cached credentials once the token was refreshed, and marks it in use for the run", async () => {
		h.token = () => Promise.resolve({ wasRefreshed: true, token: "sk-ant-oat01-test-0000" });
		const child = await run("", 0);
		expect(clearKeychainCache).toHaveBeenCalledWith("/home/u/.claude-work");
		expect(markAgentRunning).toHaveBeenCalledWith("/home/u/.claude-work");
		expect(markAgentStopped).toHaveBeenCalledWith("/home/u/.claude-work");
		expect(child).toBeDefined();
	});

	it("asks for the sign-in at once when the refresh token is revoked, and still runs", async () => {
		h.token = () => Promise.resolve({ errorCode: "invalid_grant", error: "revoked" });
		await manager.spawnProcess("t1", "/proj", []);
		expect(events("auth-failure")).toEqual([
			["t1", expect.objectContaining({ profileId: "work", failureType: "expired", originalError: "revoked" })],
		]);
		expect(h.spawned).toHaveLength(1);
	});

	it.each([
		["a refresh warning", () => Promise.resolve({ error: "network down" })],
		["a refresh that throws", () => Promise.reject(new Error("offline"))],
		["a refresh that throws a non-error", () => Promise.reject("offline")],
	])("runs on the existing token after %s", async (_label, token) => {
		h.token = token;
		await manager.spawnProcess("t1", "/proj", []);
		expect(h.spawned).toHaveLength(1);
		expect(events("auth-failure")).toEqual([]);
	});

	it("skips the refresh when another provider than Claude runs the task", async () => {
		h.providerEnv = { SELECTED_LLM_PROVIDER: "OpenAI" };
		await manager.spawnProcess("t1", "/proj", []);
		expect(ensureValidToken).not.toHaveBeenCalled();
	});
});

describe("spawn failures", () => {
	it("forgets the task and reports the error when the interpreter cannot start", async () => {
		h.spawnError = new Error("ENOENT python3");
		await expect(manager.spawnProcess("t1", "/proj", [], {}, "task-execution", "p1")).rejects.toThrow("ENOENT");
		expect(state.getProcess("t1")).toBeUndefined();
		expect(events("error")).toEqual([["t1", "ENOENT python3", "p1"]]);
	});

	it("reports a non-error thrown by spawn as text", async () => {
		h.spawnError = "spawn refused" as unknown as Error;
		await expect(manager.spawnProcess("t1", "/proj", [])).rejects.toBe("spawn refused");
		expect(events("error")).toEqual([["t1", "spawn refused", undefined]]);
	});
});

describe("the run's output", () => {
	it("turns markers into progress, task events and logs, even with debug logs on", async () => {
		process.env.DEBUG = "true";
		await manager.spawnProcess("t1", "/proj", [], {}, "task-execution", "p1");
		const child = lastChild();
		const coding = `__EXEC_PHASE__:${JSON.stringify({ phase: "coding", message: "Coding", subtask: "s-1" })}`;
		// A marker split across two chunks is read once the line is whole.
		child.stdout.emit("data", Buffer.from(coding.slice(0, 20)));
		child.stdout.emit("data", Buffer.from(`${coding.slice(20)}\n`));
		child.stdout.emit("data", Buffer.from(`${coding}\n`));
		child.stdout.emit("data", Buffer.from(`__TASK_EVENT__:${JSON.stringify({ type: "QA_PASSED", taskId: "t1" })}\n`));
		child.stdout.emit("data", Buffer.from(`__EXEC_PHASE__:${JSON.stringify({ phase: "complete" })}\n`));
		child.emit("exit", 0);

		const progress = events("execution-progress").map(([, p]) => p as Record<string, unknown>);
		expect(progress.map((p) => p.phase)).toEqual(["planning", "coding", "coding", "complete"]);
		expect(progress[1]).toMatchObject({ phaseProgress: 10, currentSubtask: "s-1", message: "Coding", completedPhases: ["planning"] });
		expect(progress[2]).toMatchObject({ phaseProgress: 15 });
		expect(progress[3]).toMatchObject({ completedPhases: ["planning", "coding"] });
		expect(events("task-event")).toEqual([["t1", { type: "QA_PASSED", taskId: "t1" }, "p1"]]);
		expect(forwardTaskEventToHooks).toHaveBeenCalledWith({ type: "QA_PASSED", taskId: "t1" }, "p1");
		expect(events("exit")).toEqual([["t1", 0, "task-execution", "p1"]]);
	});

	it("drops the Claude CLI hook_0 stream-closed dump from the logs", async () => {
		await manager.spawnProcess("t1", "/proj", []);
		const child = lastChild();
		const dump = ["Error in hook callback hook_0:", "  at x", "error: Stream closed", "  at y"];
		child.stderr.emit("data", Buffer.from(`${dump.join("\n")}\n`));
		for (let i = 0; i < 4; i++) child.stderr.emit("data", Buffer.from(`frame ${i}\n`));
		child.stdout.emit("data", Buffer.from("real line\n"));
		expect(events("log").map(([, line]) => line)).toEqual(["real line\n"]);
	});

	it("flushes an unterminated tail of stdout and stderr when the run ends", async () => {
		await manager.spawnProcess("t1", "/proj", []);
		const child = lastChild();
		child.stdout.emit("data", Buffer.from("\u001b[1mlast out"));
		child.stderr.emit("data", Buffer.from("last err"));
		child.emit("exit", 0);
		expect(events("log").map(([, line]) => line)).toEqual(["last out\n", "last err\n"]);
		expect(events("execution-progress").at(-1)?.[1]).toMatchObject({
			phase: "failed",
			message: "Le processus backend s'est arrêté avant la fin du pipeline",
		});
	});
});

describe("killAllProcesses", () => {
	it("drops a run still in its setup and waits for a spawned one to exit", async () => {
		let release: (value: unknown) => void = () => undefined;
		h.activeProfile = { id: "work", name: "Work", configDir: "/home/u/.claude-work" };
		h.token = () => new Promise((resolve) => (release = resolve));
		const pending = manager.spawnProcess("setup", "/proj", []);

		h.activeProfile = null;
		await manager.spawnProcess("running", "/proj", []);
		const child = lastChild();
		vi.mocked(killProcessGracefully).mockImplementationOnce(() => {
			queueMicrotask(() => child.emit("exit", null));
			return undefined as never;
		});

		await manager.killAllProcesses();
		expect(state.getRunningTaskIds()).toEqual([]);
		expect(killProcessGracefully).toHaveBeenCalledTimes(1);

		release({});
		await pending;
		// The run killed during its setup is ended as soon as its process exists.
		expect(killProcessGracefully).toHaveBeenCalledTimes(2);
	});
});
