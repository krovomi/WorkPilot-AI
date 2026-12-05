// @vitest-environment node
/**
 * Roadmap and ideation of a local project: the queue starts the Python runner
 * of the backend folder, follows its output (progress, logs, each ideation
 * type, the progress file of the roadmap) and loads the result on exit. The
 * runner is a fake child process; the backend and project folders are real.
 */
import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { IdeationConfig } from "../../../shared/types";
import { getPathDelimiter } from "../../platform";

type FakeChild = EventEmitter & { stdout: EventEmitter; stderr: EventEmitter; kill: () => boolean };

const h = vi.hoisted(() => ({
	spawned: [] as {
		command: string;
		args: string[];
		options: { cwd: string; env: Record<string, string> };
		child: FakeChild;
	}[],
	activeProfile: undefined as { name: string; configDir?: string } | undefined,
	tokenResult: { wasRefreshed: false } as Record<string, unknown> | Error,
	clearKeychainCache: (_dir?: string): undefined => undefined,
	ensureValidToken: (..._args: unknown[]) => undefined as unknown,
	serverProject: undefined as unknown,
	relayed: [] as unknown[][],
}));

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const { EventEmitter: Emitter } = await import("node:events");
	const spawn = (command: string, args: string[], options: never) => {
		const child = new Emitter() as FakeChild;
		child.stdout = new Emitter();
		child.stderr = new Emitter();
		child.kill = () => true;
		h.spawned.push({ command, args, options, child });
		return child;
	};
	return { ...actual, spawn, default: { ...actual, spawn } };
});
vi.mock("../../claude-profile-manager", () => ({
	getClaudeProfileManager: () => ({ getActiveProfile: () => h.activeProfile }),
}));
vi.mock("../../claude-profile/token-refresh", () => ({
	ensureValidToken: vi.fn(async (...args: unknown[]) => {
		h.ensureValidToken(...args);
		if (h.tokenResult instanceof Error) throw h.tokenResult;
		return h.tokenResult;
	}),
}));
vi.mock("../../claude-profile/credential-utils", () => ({
	clearKeychainCache: vi.fn((dir?: string) => h.clearKeychainCache(dir)),
}));
vi.mock("../../python-env-manager", () => ({
	pythonEnvManager: { getPythonEnv: () => ({ PYTHONPATH: "/bundled/site-packages" }) },
}));
vi.mock("../../rate-limit-detector", () => ({
	detectRateLimit: (output: string) =>
		output.includes("usage limit reached")
			? { isRateLimited: true, resetTime: "5pm" }
			: { isRateLimited: false },
	createSDKRateLimitInfo: (source: string, detection: object, extra: object) => ({
		source,
		...detection,
		...extra,
	}),
	getBestAvailableProfileEnv: () => ({ env: { CLAUDE_CODE_OAUTH_TOKEN: "sk-test-0000" } }),
}));
vi.mock("../../services/profile", () => ({
	getAPIProfileEnv: async () => ({ ANTHROPIC_MODEL: "from-api-profile" }),
}));
vi.mock("../../services/page-llm-config", () => ({
	getPageProviderEnv: (page: string) => ({ WORKPILOT_PAGE: page }),
}));
vi.mock("../../server-projects", () => ({
	getServerProject: (id: string) => (id === "srv" ? h.serverProject : undefined),
}));
vi.mock("../../server-features", () => ({
	relayServerJob: (...args: unknown[]) => {
		h.relayed.push(args);
		const { child } = h.spawned.at(-1) ?? {};
		return child;
	},
	pullFeature: vi.fn(),
}));

import { AgentEvents } from "../agent-events";
import { AgentQueueManager } from "../agent-queue";
import { AgentState } from "../agent-state";

let root: string;
let backend: string;
let project: string;
let state: AgentState;
let emitter: EventEmitter;
let events: unknown[][];
let processManager: {
	getAutoBuildSourcePath: () => string | null;
	ensurePythonEnvReady: () => Promise<{ ready: boolean; error?: string }>;
	killProcess: (id: string) => boolean;
	getCombinedEnv: () => Record<string, string>;
	getPythonPath: () => string;
};
let queue: AgentQueueManager;

const ideationDir = () => path.join(project, ".workpilot", "ideation");
const roadmapDir = () => path.join(project, ".workpilot", "roadmap");
const progressFile = () => path.join(roadmapDir(), "generation_progress.json");

function named(name: string): unknown[][] {
	return events.filter((e) => e[0] === name).map((e) => e.slice(1));
}

function lastChild(): FakeChild {
	const last = h.spawned.at(-1);
	if (!last) throw new Error("nothing spawned");
	return last.child;
}

function say(text: string, stream: "stdout" | "stderr" = "stdout"): void {
	lastChild()[stream].emit("data", Buffer.from(text, "utf-8"));
}

/** Lets the async file reads started by an output line or an exit finish. */
async function settle(): Promise<void> {
	for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 5));
}

function writeJson(dir: string, name: string, value: unknown): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, name), typeof value === "string" ? value : JSON.stringify(value));
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "agent-queue-"));
	backend = path.join(root, "backend");
	project = path.join(root, "project");
	mkdirSync(path.join(backend, "runners"), { recursive: true });
	mkdirSync(project, { recursive: true });
	for (const runner of ["roadmap_runner.py", "ideation_runner.py"]) {
		writeFileSync(path.join(backend, "runners", runner), "", "utf-8");
	}
	h.spawned = [];
	h.activeProfile = { name: "Work", configDir: "/profiles/work" };
	h.tokenResult = { wasRefreshed: false };
	h.clearKeychainCache = vi.fn();
	h.ensureValidToken = vi.fn();
	state = new AgentState();
	emitter = new EventEmitter();
	events = [];
	const emit = emitter.emit.bind(emitter);
	emitter.emit = (name: string | symbol, ...args: unknown[]) => {
		events.push([name, ...args]);
		return emit(name, ...args);
	};
	processManager = {
		getAutoBuildSourcePath: () => backend,
		ensurePythonEnvReady: async () => ({ ready: true }),
		// Like the real manager: mark the spawn as killed, then forget it.
		killProcess: (id: string) => {
			const running = state.getProcess(id);
			if (!running) return false;
			state.markSpawnAsKilled(running.spawnId);
			state.deleteProcess(id);
			return true;
		},
		getCombinedEnv: () => ({ FROM_DOTENV: "1" }),
		getPythonPath: () => "python3",
	};
	queue = new AgentQueueManager(state, new AgentEvents(), processManager as never, emitter);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
	vi.restoreAllMocks();
});

describe("the runners' environment", () => {
	it("leaves out the credentials the main process carries, keeps the runner's own", async () => {
		vi.stubEnv("OPENAI_API_KEY", "sk-test-0001"); // pragma: allowlist secret
		vi.stubEnv("GITHUB_TOKEN", "sk-test-0002"); // pragma: allowlist secret
		try {
			await queue.startRoadmapGeneration("p1", project, false, false, false);
			await queue.startIdeationGeneration("p2", project, {
				enabledTypes: [],
				includeRoadmapContext: true,
				includeKanbanContext: true,
			} as never);
			for (const run of h.spawned) {
				expect(run.options.env.OPENAI_API_KEY).toBeUndefined();
				expect(run.options.env.GITHUB_TOKEN).toBeUndefined();
				// The profile's token is the runner's own: it stays.
				expect(run.options.env.CLAUDE_CODE_OAUTH_TOKEN).toBe("sk-test-0000"); // pragma: allowlist secret
				expect(run.options.env.PATH).toBeTruthy();
			}
			expect(h.spawned).toHaveLength(2);
		} finally {
			vi.unstubAllEnvs();
		}
	});
});

describe("roadmap", () => {
	it("starts the runner with the chosen options and the runner environment", async () => {
		await queue.startRoadmapGeneration("p1", project, true, true, true, {
			model: "opus",
			thinkingLevel: "high",
		} as never);
		const [run] = h.spawned;
		expect(run.command).toBe("python3");
		expect(run.args).toEqual([
			path.join(backend, "runners", "roadmap_runner.py"),
			"--project",
			project,
			"--refresh",
			"--competitor-analysis",
			"--refresh-competitor-analysis",
			"--model",
			"opus",
			"--thinking-level",
			"high",
		]);
		expect(run.options.cwd).toBe(backend);
		expect(run.options.env).toMatchObject({
			FROM_DOTENV: "1",
			ANTHROPIC_MODEL: "from-api-profile",
			WORKPILOT_PAGE: "roadmap",
			PYTHONPATH: ["/bundled/site-packages", backend].join(getPathDelimiter()),
			PYTHONUNBUFFERED: "1",
			PYTHONUTF8: "1",
		});
		// The token is refreshed first, so the runner starts with a fresh one.
		expect(h.ensureValidToken).toHaveBeenCalledWith("/profiles/work", undefined, {
			forceRefresh: true,
		});
		expect(queue.isRoadmapRunning("p1")).toBe(true);
		expect(JSON.parse(readFileSync(progressFile(), "utf-8"))).toMatchObject({
			phase: "analyzing",
			progress: 10,
			message: "Starting roadmap generation...",
			is_running: true,
		});
	});

	it("reports progress and logs, then loads the roadmap and clears the progress file", async () => {
		await queue.startRoadmapGeneration("p1", project);
		expect(h.spawned[0].args).toEqual([
			path.join(backend, "runners", "roadmap_runner.py"),
			"--project",
			project,
		]);
		say("\u001b[1mPROJECT ANALYSIS\u001b[0m\n\nsecond line\n");
		say("warning: slow\n", "stderr");
		expect(named("roadmap-log")).toEqual([
			["p1", "\u001b[1mPROJECT ANALYSIS\u001b[0m"],
			["p1", "second line"],
			["p1", "warning: slow"],
		]);
		expect(named("roadmap-progress")[0]).toEqual([
			"p1",
			{ phase: "analyzing", progress: 10, message: "PROJECT ANALYSIS" },
		]);
		expect(JSON.parse(readFileSync(progressFile(), "utf-8")).message).toBe("warning: slow");

		writeJson(roadmapDir(), "roadmap.json", { id: "r1", vision: "Ship", features: [] });
		lastChild().emit("exit", 0);
		await settle();
		expect(named("roadmap-progress").at(-1)?.[1]).toMatchObject({ phase: "complete" });
		const [[projectId, roadmap]] = named("roadmap-complete");
		expect(projectId).toBe("p1");
		expect(roadmap).toMatchObject({ id: "r1", projectId: "p1", vision: "Ship" });
		expect(existsSync(progressFile())).toBe(false);
		expect(queue.isRoadmapRunning("p1")).toBe(false);
	});

	it("reports a missing or broken roadmap file after a clean exit", async () => {
		await queue.startRoadmapGeneration("p1", project);
		lastChild().emit("exit", 0);
		expect(named("roadmap-error")).toEqual([["p1", "Roadmap completed but file not found."]]);

		await queue.startRoadmapGeneration("p1", project);
		writeJson(roadmapDir(), "roadmap.json", "{broken");
		lastChild().emit("exit", 0);
		await settle();
		expect(named("roadmap-error")[1][1]).toMatch(/^Failed to load roadmap: /);
	});

	it("reports a failed run, with the rate limit when the output names one", async () => {
		await queue.startRoadmapGeneration("p1", project);
		say("Claude usage limit reached\n", "stderr");
		lastChild().emit("exit", 1);
		expect(named("sdk-rate-limit")).toEqual([
			[{ source: "roadmap", isRateLimited: true, resetTime: "5pm", projectId: "p1" }],
		]);
		expect(named("roadmap-error")).toEqual([["p1", "Roadmap generation failed with exit code 1"]]);
		expect(existsSync(progressFile())).toBe(false);

		await queue.startRoadmapGeneration("p1", project);
		lastChild().emit("error", new Error("spawn python3 ENOENT"));
		expect(named("roadmap-error").at(-1)).toEqual(["p1", "spawn python3 ENOENT"]);
		expect(queue.isRoadmapRunning("p1")).toBe(false);
	});

	it("stops a run and ignores its exit, and restarting replaces the old run", async () => {
		expect(queue.stopRoadmap("p1")).toBe(false);
		await queue.startRoadmapGeneration("p1", project);
		const first = lastChild();
		await queue.startRoadmapGeneration("p1", project);
		first.emit("exit", null);
		expect(named("roadmap-error")).toEqual([]);
		expect(queue.isRoadmapRunning("p1")).toBe(true);

		expect(queue.stopRoadmap("p1")).toBe(true);
		expect(named("roadmap-stopped")).toEqual([["p1"]]);
		lastChild().emit("exit", null);
		expect(named("roadmap-error")).toEqual([]);
		expect(existsSync(progressFile())).toBe(false);
	});

	it("refuses to start without a backend folder, a runner or a ready Python", async () => {
		rmSync(path.join(backend, "runners", "roadmap_runner.py"));
		await queue.startRoadmapGeneration("p1", project);
		processManager.getAutoBuildSourcePath = () => null;
		await queue.startRoadmapGeneration("p1", project);
		processManager.getAutoBuildSourcePath = () => backend;
		writeFileSync(path.join(backend, "runners", "roadmap_runner.py"), "");
		processManager.ensurePythonEnvReady = async () => ({ ready: false });
		await queue.startRoadmapGeneration("p1", project);
		processManager.ensurePythonEnvReady = async () => ({ ready: false, error: "pip failed" });
		await queue.startRoadmapGeneration("p1", project);

		expect(named("roadmap-error").map((e) => e[1])).toEqual([
			`Roadmap runner not found at: ${path.join(backend, "runners", "roadmap_runner.py")}`,
			"Auto-build source path not found. Please configure it in App Settings.",
			"Python environment not ready: initialization failed",
			"Python environment not ready: pip failed",
		]);
		expect(h.spawned).toEqual([]);
	});

	it("keeps going when the progress file cannot be written or removed", async () => {
		// A file where the roadmap folder should be.
		mkdirSync(path.join(project, ".workpilot"), { recursive: true });
		writeFileSync(roadmapDir(), "in the way");
		await queue.startRoadmapGeneration("p1", project);
		say("PROJECT ANALYSIS\n");
		lastChild().emit("exit", 2);
		expect(named("roadmap-error")).toEqual([["p1", "Roadmap generation failed with exit code 2"]]);

		rmSync(roadmapDir());
		await queue.startRoadmapGeneration("p1", project);
		// A folder where the progress file should be: it cannot be unlinked.
		rmSync(progressFile());
		mkdirSync(progressFile());
		lastChild().emit("exit", 3);
		expect(named("roadmap-error").at(-1)).toEqual(["p1", "Roadmap generation failed with exit code 3"]);
	});
});

describe("ideation", () => {
	const config: IdeationConfig = {
		enabledTypes: ["code_quality", "security"],
		includeRoadmapContext: false,
		includeKanbanContext: false,
		maxIdeasPerType: 4,
		append: true,
		model: "sonnet",
		thinkingLevel: "medium",
	} as IdeationConfig;

	it("starts the runner with the chosen types and options", async () => {
		await queue.startIdeationGeneration("p1", project, config, true);
		expect(h.spawned[0].args).toEqual([
			path.join(backend, "runners", "ideation_runner.py"),
			"--project",
			project,
			"--types",
			"code_quality,security",
			"--no-roadmap",
			"--no-kanban",
			"--max-ideas",
			"4",
			"--refresh",
			"--append",
			"--model",
			"sonnet",
			"--thinking-level",
			"medium",
		]);
		expect(h.spawned[0].options.env.WORKPILOT_PAGE).toBe("ideation");
		expect(queue.isIdeationRunning("p1")).toBe(true);

		const plain = { enabledTypes: [], includeRoadmapContext: true, includeKanbanContext: true };
		await queue.startIdeationGeneration("p2", project, plain as never);
		expect(h.spawned[1].args).toEqual([
			path.join(backend, "runners", "ideation_runner.py"),
			"--project",
			project,
		]);
	});

	it("loads each finished type's ideas, and an empty list for a missing or broken file", async () => {
		await queue.startIdeationGeneration("p1", project, config);
		writeJson(ideationDir(), "code_quality_ideas.json", {
			code_quality: [{ id: "cq-1", type: "code_quality", title: "Split", status: "draft" }],
		});
		say("GENERATING IDEAS (PARALLEL)\n");
		say("IDEATION_TYPE_COMPLETE:code_quality:1\n");
		await settle();
		const [[projectId, type, ideas]] = named("ideation-type-complete");
		expect([projectId, type]).toEqual(["p1", "code_quality"]);
		expect(ideas).toMatchObject([{ id: "cq-1", title: "Split" }]);
		// One of two types done: halfway from 30 % to 90 %.
		expect(named("ideation-progress").at(-1)?.[1]).toEqual({
			phase: "generating",
			progress: 60,
			message: "IDEATION_TYPE_COMPLETE:code_quality:1",
			completedTypes: ["code_quality"],
		});

		say("IDEATION_TYPE_COMPLETE:security:0\n");
		writeJson(ideationDir(), "performance_ideas.json", "{broken");
		say("IDEATION_TYPE_COMPLETE:performance:2\n");
		await settle();
		expect(named("ideation-type-complete").slice(1)).toEqual([
			["p1", "security", []],
			["p1", "performance", []],
		]);

		say("IDEATION_TYPE_FAILED:ui_ux\n");
		expect(named("ideation-type-failed")).toEqual([["p1", "ui_ux"]]);
		say("oops\n", "stderr");
		expect(named("ideation-log").at(-1)).toEqual(["p1", "oops"]);
	});

	it("loads the whole session on a clean exit, or says why it cannot", async () => {
		await queue.startIdeationGeneration("p1", project, config);
		writeJson(ideationDir(), "ideation.json", {
			id: "s1",
			config: { enabled_types: ["code_quality"] },
			ideas: [],
		});
		lastChild().emit("exit", 0);
		await settle();
		expect(named("ideation-complete")[0]).toMatchObject(["p1", { id: "s1", projectId: "p1" }]);

		await queue.startIdeationGeneration("p1", project, config);
		writeJson(ideationDir(), "ideation.json", "{broken");
		lastChild().emit("exit", 0);
		await settle();
		rmSync(path.join(ideationDir(), "ideation.json"));
		await queue.startIdeationGeneration("p1", project, config);
		lastChild().emit("exit", 0);
		expect(named("ideation-error").map((e) => e[1])).toEqual([
			expect.stringMatching(/^Failed to load ideation session: /),
			"Ideation completed but session file not found. Ideas may have been saved to individual type files.",
		]);
	});

	it("reports a failed run, a rate limit and a process error", async () => {
		await queue.startIdeationGeneration("p1", project, config);
		say("Claude usage limit reached\n");
		lastChild().emit("exit", 2);
		expect(named("sdk-rate-limit")[0][0]).toMatchObject({ source: "ideation", projectId: "p1" });
		expect(named("ideation-error")).toEqual([["p1", "Ideation generation failed with exit code 2"]]);

		await queue.startIdeationGeneration("p1", project, config);
		lastChild().emit("exit", 3);
		expect(named("sdk-rate-limit")).toHaveLength(1);

		await queue.startIdeationGeneration("p1", project, config);
		lastChild().emit("error", new Error("spawn failed"));
		expect(named("ideation-error").at(-1)).toEqual(["p1", "spawn failed"]);
	});

	it("stops a run and reports it stopped, ignoring its exit", async () => {
		expect(queue.stopIdeation("p1")).toBe(false);
		await queue.startIdeationGeneration("p1", project, config);
		expect(queue.stopIdeation("p1")).toBe(true);
		lastChild().emit("exit", null);
		expect(named("ideation-stopped")).toEqual([["p1"], ["p1"]]);
		expect(named("ideation-error")).toEqual([]);
		expect(queue.isIdeationRunning("p1")).toBe(false);
	});

	it("refuses to start without a backend folder, a runner or a ready Python", async () => {
		rmSync(path.join(backend, "runners", "ideation_runner.py"));
		await queue.startIdeationGeneration("p1", project, config);
		processManager.getAutoBuildSourcePath = () => null;
		await queue.startIdeationGeneration("p1", project, config);
		processManager.getAutoBuildSourcePath = () => backend;
		writeFileSync(path.join(backend, "runners", "ideation_runner.py"), "");
		processManager.ensurePythonEnvReady = async () => ({ ready: false, error: "no venv" });
		await queue.startIdeationGeneration("p1", project, config);
		expect(named("ideation-error").map((e) => e[1])).toEqual([
			`Ideation runner not found at: ${path.join(backend, "runners", "ideation_runner.py")}`,
			"Auto-build source path not found. Please configure it in App Settings.",
			"Python environment not ready: no venv",
		]);
		expect(h.spawned).toEqual([]);
	});

	it("loses the session when the run was forgotten before it exited", async () => {
		await queue.startIdeationGeneration("p1", project, config);
		state.deleteProcess("p1");
		lastChild().emit("exit", 0);
		expect(named("ideation-error")).toEqual([
			["p1", "Ideation completed but project path unavailable"],
		]);
	});
});

describe("a server project's roadmap", () => {
	it("runs as a server job with the chosen options, followed like the local runner", async () => {
		h.serverProject = { id: "srv", path: project, name: "Shop" };
		// The fake job the relay hands back.
		const job = new EventEmitter() as FakeChild;
		job.stdout = new EventEmitter();
		job.stderr = new EventEmitter();
		h.spawned.push({ command: "", args: [], options: {} as never, child: job });
		await queue.startRoadmapGeneration("srv", project, true, true, false, {
			model: "opus",
			thinkingLevel: "low",
		} as never);
		expect(h.relayed).toEqual([
			[
				h.serverProject,
				"roadmap",
				{
					options: {
						refresh: true,
						competitor_analysis: true,
						refresh_competitor_analysis: false,
						model: "opus",
						thinking_level: "low",
					},
				},
			],
		]);
		// Nothing local was needed: no Python check, no runner.
		expect(h.spawned).toHaveLength(1);
		job.stdout.emit("data", Buffer.from(""));
		expect(named("roadmap-progress").at(-1)?.[1]).toMatchObject({ message: "" });
		writeJson(roadmapDir(), "roadmap.json", { id: "r-srv" });
		job.emit("exit", 0);
		await settle();
		expect(named("roadmap-complete")[0]).toMatchObject(["srv", { id: "r-srv" }]);

		await queue.startRoadmapGeneration("srv", project);
		expect(h.relayed[1][2]).toEqual({
			options: { refresh: false, competitor_analysis: false, refresh_competitor_analysis: false },
		});
	});
});

describe("token refresh before a run", () => {
	it("clears the cached credentials after a refresh and starts anyway on any failure", async () => {
		h.tokenResult = { wasRefreshed: true };
		await queue.startRoadmapGeneration("p1", project);
		expect(h.clearKeychainCache).toHaveBeenCalledWith("/profiles/work");

		for (const result of [
			{ wasRefreshed: false, errorCode: "invalid_grant", error: "revoked" },
			{ wasRefreshed: false, errorCode: "invalid_client", error: "revoked" },
			{ wasRefreshed: false, error: "offline" },
			new Error("keychain locked"),
		]) {
			h.tokenResult = result;
			await queue.startRoadmapGeneration("p1", project);
		}
		h.activeProfile = { name: "No folder" };
		await queue.startRoadmapGeneration("p1", project);
		expect(h.ensureValidToken).toHaveBeenCalledTimes(5);
		expect(h.spawned).toHaveLength(6);
		expect(h.clearKeychainCache).toHaveBeenCalledTimes(1);
	});

	it("roadmap runs without the backend folder on PYTHONPATH when there is none", async () => {
		// getAutoBuildSourcePath is asked twice: once to find the runner, once for the folder.
		let calls = 0;
		processManager.getAutoBuildSourcePath = () => (calls++ === 0 ? backend : null);
		await queue.startRoadmapGeneration("p1", project);
		expect(h.spawned[0].options.env.PYTHONPATH).toBe("/bundled/site-packages");
		expect(h.spawned[0].options.cwd).toBe(process.cwd());
	});
});
