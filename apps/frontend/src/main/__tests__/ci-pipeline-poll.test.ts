/**
 * The « Build rouge » loop over time: the polls of every project at its own
 * interval, the provider credentials read from the project's env files, a
 * suite sent to the CI, the refresh after a merge, and the repair launched by
 * hand or refused.
 *
 * Real implementation plans in a temp folder; the CI provider, the agent and
 * the board are stand-ins.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task, TaskStatus } from "../../shared/types";

type Run = { state: string; runId: number; runNumber?: string; webUrl?: string } | null;

const h = vi.hoisted(() => ({
	projects: [] as unknown[],
	tasks: {} as Record<string, unknown[]>,
	adapters: {} as Record<string, unknown>,
	resolved: [] as string[],
	envs: [] as Record<string, string>[],
	projectEnvPaths: [] as string[],
	projectEnv: {} as Record<string, string>,
	suite: null as { state: string; sha?: string } | null,
	begin: null as { state: string } | null,
	advanced: [] as unknown[],
	followed: [] as [string, boolean][],
	refreshOutcomes: {} as Record<string, string>,
	rerunQa: vi.fn(async () => true),
	invalidated: [] as string[],
	handleUiEvent: vi.fn(),
	resetForNewRun: vi.fn(),
}));

vi.mock("../ci-pipeline-providers", () => ({
	resolvePipelineProvider: async (project: { id: string }, env: Record<string, string>) => {
		h.resolved.push(project.id);
		h.envs.push(env);
		const adapter = h.adapters[project.id];
		if (adapter instanceof Error) throw adapter;
		return adapter ?? null;
	},
}));
vi.mock("../project-store", () => ({
	projectStore: {
		getProjects: () => h.projects,
		getTasks: (projectId: string) => h.tasks[projectId] ?? [],
		invalidateTasksCache: (projectId: string) => h.invalidated.push(projectId),
	},
}));
vi.mock("../project-env-file", () => ({
	readProjectEnvFile: (file: string) => {
		h.projectEnvPaths.push(file);
		return h.projectEnv;
	},
}));
vi.mock("../learning-loop-service", () => ({ learningLoopService: { recordTaskOutcome: vi.fn() } }));
vi.mock("../task-state-manager", () => ({
	taskStateManager: { handleUiEvent: h.handleUiEvent, resetForNewRun: h.resetForNewRun },
}));
vi.mock("../ipc-handlers/task/execution-utils", () => ({
	determineStartEvent: () => ({ type: "USER_RESUMED" }),
}));
vi.mock("../suite-placement/ci-suite-flow", () => ({
	beginCiSuite: async () => h.begin,
	taskCiSuite: () => h.suite,
	advanceCiSuite: async (...args: unknown[]) => h.advanced.push(args),
}));
vi.mock("../suite-placement/ci-suite", () => ({ commitRun: async () => null }));
vi.mock("../suite-placement/ci-route", () => ({
	ciRouteAvailable: () => true,
	setCiFollowed: (id: string, followed: boolean) => h.followed.push([id, followed]),
}));
vi.mock("../suite-placement/qa-rerun", () => ({ rerunQaReview: h.rerunQa }));
vi.mock("../ipc-handlers/task/worktree-git-refs", () => ({
	getEffectiveBaseBranch: (_path: string, specId: string, main?: string) => `${main ?? "develop"}@${specId}`,
}));
vi.mock("../suite-placement/base-refresh", () => ({
	refreshGreenCards: async (
		_project: unknown,
		tasks: Task[],
		_merged: string | null,
		deps: {
			ciFollowed: () => boolean;
			rerunQa: (task: Task, owner: Project) => Promise<boolean>;
			baseOf: (owner: Project, task: Task) => string;
		},
	) => {
		const outcomes: Record<string, string> = { ...h.refreshOutcomes };
		for (const task of tasks) {
			outcomes[`${task.specId}:followed`] = String(deps.ciFollowed());
			outcomes[`${task.specId}:qa`] = String(await deps.rerunQa(task, _project as Project));
			outcomes[`${task.specId}:base`] = deps.baseOf(_project as Project, task);
		}
		return outcomes;
	},
}));

let root: string;
let send: ReturnType<typeof vi.fn>;
let startTaskExecution: ReturnType<typeof vi.fn>;

function adapter(runs: (branch: string) => Promise<Run>, errors: () => Promise<string[]> = async () => []) {
	return { id: "github", label: "GitHub Actions", fetchLatestRun: vi.fn(runs), fetchRunErrors: errors };
}

function project(id: string, extra: Partial<Project> = {}): Project {
	const p = { id, name: id, path: path.join(root, id), autoBuildPath: ".workpilot", settings: {}, ...extra } as Project;
	mkdirSync(p.path, { recursive: true });
	h.projects.push(p);
	h.tasks[id] = [];
	return p;
}

function task(p: Project, specId: string, status: TaskStatus, metadata: Record<string, unknown> = {}): Task {
	const t = { id: `${p.id}-${specId}`, specId, status, metadata } as unknown as Task;
	(h.tasks[p.id] as Task[]).push(t);
	return t;
}

function planOf(p: Project, specId: string): string {
	return path.join(p.path, ".workpilot", "specs", specId, "implementation_plan.json");
}

function writePlan(p: Project, specId: string, plan: Record<string, unknown>): void {
	const file = planOf(p, specId);
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify(plan));
}

const readPlan = (p: Project, specId: string) => JSON.parse(readFileSync(planOf(p, specId), "utf-8"));
const pipelineEvents = () => send.mock.calls.filter((c) => c[0] === "task:pipelineStatus").map((c) => c[1]);

async function loadService(started = true) {
	vi.resetModules();
	const mod = await import("../ci-pipeline-service");
	send = vi.fn();
	startTaskExecution = vi.fn(async () => undefined);
	if (started) {
		mod.ciPipelineService.start(() => ({ webContents: { send } }) as never, { startTaskExecution } as never);
	}
	return mod;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
	root = mkdtempSync(path.join(tmpdir(), "ci-poll-"));
	h.projects = [];
	h.tasks = {};
	h.adapters = {};
	h.resolved = [];
	h.envs = [];
	h.projectEnvPaths = [];
	h.projectEnv = {};
	h.suite = null;
	h.begin = null;
	h.advanced = [];
	h.followed = [];
	h.refreshOutcomes = {};
	h.rerunQa.mockClear();
	h.invalidated = [];
	h.handleUiEvent.mockClear();
	h.resetForNewRun.mockClear();
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe("the polls", () => {
	it("start shortly after launch and look at the monitored tasks of each project with a CI", async () => {
		const withCi = project("p1");
		project("p2");
		project("p3");
		const runs = adapter(async (branch) => (branch === "workpilot/002-broken" ? Promise.reject(new Error("API down")) : { state: "succeeded", runId: 7 }));
		h.adapters.p1 = runs;
		h.adapters.p3 = new Error("bad credentials");
		const reviewed = task(withCi, "001-reviewed", "human_review");
		task(withCi, "002-broken", "done");
		task(withCi, "003-running", "in_progress");

		const { ciPipelineService } = await loadService();
		ciPipelineService.start(() => ({ webContents: { send } }) as never, { startTaskExecution } as never);
		await vi.advanceTimersByTimeAsync(9_999);
		expect(h.resolved).toEqual([]);
		await vi.advanceTimersByTimeAsync(1);

		expect(h.resolved).toEqual(["p1", "p2", "p3"]);
		expect(h.followed).toEqual([["p1", true], ["p2", false], ["p3", false]]);
		expect(runs.fetchLatestRun.mock.calls.map((c) => c[0])).toEqual(["workpilot/001-reviewed", "workpilot/002-broken"]);
		expect(ciPipelineService.getStatus(reviewed.id)).toMatchObject({ state: "succeeded", buildId: 7, branch: "workpilot/001-reviewed" });
		expect(console.warn).toHaveBeenCalledWith("[CiPipeline] Provider resolution failed for p3:", expect.any(Error));
		expect(console.warn).toHaveBeenCalledWith("[CiPipeline] Failed to check task 002-broken:", expect.any(Error));
		expect(pipelineEvents()).toHaveLength(1);
		ciPipelineService.stop();
		ciPipelineService.stop();
	});

	it("honour the project's interval, reuse its provider for five minutes, and never overlap", async () => {
		const p = project("p1");
		h.projectEnv = { CICD_POLL_SECONDS: "120" };
		let release: (run: Run) => void = () => undefined;
		const runs = adapter(() => new Promise<Run>((resolve) => (release = resolve)));
		h.adapters.p1 = runs;
		const t = task(p, "001-a", "human_review");

		const { ciPipelineService } = await loadService();
		await vi.advanceTimersByTimeAsync(10_000);
		expect(runs.fetchLatestRun).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(50_000);
		expect(runs.fetchLatestRun).toHaveBeenCalledTimes(1);
		release({ state: "running", runId: 1 });
		await vi.advanceTimersByTimeAsync(0);
		expect(ciPipelineService.getStatus(t.id)?.state).toBe("running");

		runs.fetchLatestRun.mockImplementation(async () => ({ state: "running", runId: 1 }));
		await vi.advanceTimersByTimeAsync(60_000);
		expect(runs.fetchLatestRun).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(runs.fetchLatestRun).toHaveBeenCalledTimes(2);
		expect(pipelineEvents()).toHaveLength(1);
		expect(h.resolved).toEqual(["p1"]);

		await vi.advanceTimersByTimeAsync(180_000);
		expect(h.resolved).toEqual(["p1", "p1"]);
		ciPipelineService.stop();
	});

	it("fall back on one minute for an interval too short, and drop the badge of a branch without runs", async () => {
		const p = project("p1");
		h.projectEnv = { AZURE_PIPELINE_POLL_SECONDS: "5" };
		const next: Run[] = [{ state: "succeeded", runId: 3 }, null, null];
		h.adapters.p1 = adapter(async () => next.shift() ?? null);
		const t = task(p, "001-a", "pr_created");

		const { ciPipelineService } = await loadService();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(ciPipelineService.getStatus(t.id)?.state).toBe("succeeded");
		await vi.advanceTimersByTimeAsync(60_000);
		expect(ciPipelineService.getStatus(t.id)).toBeNull();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(pipelineEvents().map((s: { state: string }) => s.state)).toEqual(["succeeded", "none"]);
		ciPipelineService.stop();
	});
});

describe("the project's CI settings", () => {
	it("merge the root .env under the WorkPilot one, and survive an unreadable root file", async () => {
		const p = project("p1", { autoBuildPath: undefined } as Partial<Project>);
		writeFileSync(path.join(p.path, ".env"), "CICD_AUTO_FIX=false\nCICD_POLL_SECONDS=30\n");
		h.projectEnv = { CICD_POLL_SECONDS: "90" };
		const { readMergedProjectEnv } = await loadService(false);
		expect(readMergedProjectEnv(p)).toEqual({ CICD_AUTO_FIX: "false", CICD_POLL_SECONDS: "90" });
		expect(h.projectEnvPaths).toEqual([path.join(p.path, ".workpilot", ".env")]);

		rmSync(path.join(p.path, ".env"));
		mkdirSync(path.join(p.path, ".env"));
		expect(readMergedProjectEnv(p)).toEqual({ CICD_POLL_SECONDS: "90" });
	});
});

describe("a suite sent to the CI", () => {
	it("refreshes its provider and checks the task half a minute later", async () => {
		const p = project("p1");
		const runs = adapter(async () => ({ state: "running", runId: 4 }));
		h.adapters.p1 = runs;
		const t = task(p, "001-a", "human_review");
		const { ciPipelineService } = await loadService(false);

		h.begin = { state: "skipped" };
		await ciPipelineService.startCiSuite(p, t);
		expect(h.resolved).toEqual([]);

		h.begin = { state: "pending" };
		h.suite = { state: "pending" };
		await ciPipelineService.startCiSuite(p, t);
		expect(h.resolved).toEqual(["p1"]);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(runs.fetchLatestRun).toHaveBeenCalledWith("workpilot/001-a");
		expect(h.advanced).toHaveLength(1);
		expect(ciPipelineService.getStatus(t.id)?.state).toBe("running");
	});
});

describe("after a merge", () => {
	it("sends the other cards' QA again here when no agent can run it, and logs only what changed", async () => {
		const p = project("p1", { settings: { mainBranch: "main" } } as Partial<Project>);
		task(p, "001-a", "human_review");
		const { ciPipelineService } = await loadService(false);

		const outcomes = await ciPipelineService.refreshAfterMerge(p, "002-merged");
		expect(outcomes).toEqual({ "001-a:followed": "false", "001-a:qa": "false", "001-a:base": "main@001-a" });
		expect(h.rerunQa).not.toHaveBeenCalled();
		expect(h.invalidated).toEqual(["p1"]);
		expect(console.warn).toHaveBeenCalledWith("[BaseRefresh] p1: 001-a:followed=false, 001-a:qa=false, 001-a:base=main@001-a");
	});

	it("reruns the QA through the agent when one is running, quietly when every card is up to date", async () => {
		const p = project("p1");
		h.adapters.p1 = adapter(async () => null);
		const { ciPipelineService } = await loadService();
		ciPipelineService.stop();
		expect(await ciPipelineService.refreshAfterMerge(p, null)).toEqual({});

		task(p, "001-a", "human_review");
		const outcomes = await ciPipelineService.refreshAfterMerge(p, null);
		expect(outcomes["001-a:followed"]).toBe("true");
		expect(outcomes["001-a:qa"]).toBe("true");
		expect(outcomes["001-a:base"]).toBe("develop@001-a");
		expect(h.rerunQa).toHaveBeenCalledWith(expect.objectContaining({ specId: "001-a" }), p, expect.anything(), expect.any(Function));
		const getWindow = (h.rerunQa.mock.calls[0] as unknown[])[3] as () => unknown;
		expect(getWindow()).toEqual({ webContents: { send } });

		h.refreshOutcomes = { other: "up_to_date" };
		(h.tasks.p1 as Task[]).length = 0;
		vi.mocked(console.warn).mockClear();
		await ciPipelineService.refreshAfterMerge(p, null);
		expect(console.warn).not.toHaveBeenCalled();
	});
});

describe("a repair launched by hand", () => {
	it("is refused for an unknown task, before the agent runs, and while one is in flight", async () => {
		const p = project("p1");
		h.adapters.p1 = adapter(async () => ({ state: "failed", runId: 9, runNumber: "20261129.9" }));
		const t = task(p, "001-a", "build_failed", { baseBranch: "release", useWorktree: true, useLocalBranch: false });
		writePlan(p, "001-a", { phases: [{ phase: 1, subtasks: [] }], ciHandledFailedRun: "9" });

		let mod = await loadService(false);
		expect(await mod.ciPipelineService.fixRedBuild("nope")).toEqual({ success: false, error: "Task not found" });
		expect(await mod.ciPipelineService.fixRedBuild(t.id)).toEqual({ success: false, error: "Agent manager not initialized" });

		mod = await loadService();
		mod.ciPipelineService.stop();
		await mod.ciPipelineService.refreshTask(t.id);
		expect(await mod.ciPipelineService.fixRedBuild(t.specId)).toEqual({ success: true });
		expect(await mod.ciPipelineService.fixRedBuild(t.id)).toEqual({ success: false, error: "A repair run is already in flight" });
		expect(startTaskExecution).toHaveBeenCalledWith(
			t.id,
			p.path,
			"001-a",
			{ parallel: false, workers: 1, baseBranch: "release", useWorktree: true, useLocalBranch: false },
			"p1",
		);
		expect(h.handleUiEvent).toHaveBeenCalledWith(t.id, { type: "USER_RESUMED" }, t, p, "system");
		const plan = readPlan(p, "001-a");
		expect(plan.phases[1]).toMatchObject({ phase: 2, name: "CI build repair (20261129.9)", type: "build_fix" });
		expect(plan.phases[1].subtasks[0].id).toBe("build-fix-9");

		await vi.advanceTimersByTimeAsync(60_000);
		expect(await mod.ciPipelineService.fixRedBuild(t.id)).toEqual({ success: true });
		expect(readPlan(p, "001-a").phases).toHaveLength(2);
	});

	it("names the latest build and the project's branch when no run was seen, and needs a plan", async () => {
		const p = project("p1", { settings: { mainBranch: "trunk" } } as Partial<Project>);
		const t = task(p, "001-a", "build_failed");
		const { ciPipelineService } = await loadService();
		ciPipelineService.stop();
		expect(await ciPipelineService.fixRedBuild(t.id)).toEqual({ success: false, error: "Implementation plan not found" });

		writePlan(p, "001-a", {});
		expect(await ciPipelineService.fixRedBuild(t.id)).toEqual({ success: true });
		const [phase] = readPlan(p, "001-a").phases;
		expect(phase.name).toBe("CI build repair (latest)");
		expect(phase.subtasks[0].description).toContain("The CI pipeline build latest failed on branch workpilot/001-a.");
		expect(startTaskExecution.mock.calls[0][3].baseBranch).toBe("trunk");
	});
});

describe("a red build without its context", () => {
	it("still moves on when the errors, the failure file or the plan cannot be had", async () => {
		const p = project("p1");
		h.adapters.p1 = adapter(
			async () => ({ state: "failed", runId: 11, runNumber: "11", webUrl: "https://ci.example.com/11" }),
			async () => {
				throw new Error("logs expired");
			},
		);
		const t = task(p, "001-a", "human_review");
		const { ciPipelineService } = await loadService();
		ciPipelineService.stop();

		await ciPipelineService.refreshTask(t.id);
		expect(console.warn).toHaveBeenCalledWith("[CiPipeline] Could not write BUILD_FAILURE.md:", expect.any(Error));
		expect(console.warn).toHaveBeenCalledWith("[CiPipeline] Auto-fix could not start for 001-a: Implementation plan not found");
		expect(existsSync(planOf(p, "001-a"))).toBe(false);

		await ciPipelineService.refreshTask(t.id);
		expect(startTaskExecution).not.toHaveBeenCalled();
	});

	it("writes a failure file that points at the logs, and leaves the repair to the user when asked to", async () => {
		const p = project("p1");
		h.projectEnv = { CICD_AUTO_FIX: "false" };
		h.adapters.p1 = adapter(
			async () => ({ state: "failed", runId: 12, runNumber: "12", webUrl: "https://ci.example.com/12" }),
			async () => {
				throw new Error("logs expired");
			},
		);
		const t = task(p, "001-a", "human_review");
		writePlan(p, "001-a", { status: "human_review" });
		const { ciPipelineService } = await loadService();
		ciPipelineService.stop();

		await ciPipelineService.refreshTask(t.id);
		const failure = readFileSync(path.join(path.dirname(planOf(p, "001-a")), "BUILD_FAILURE.md"), "utf-8");
		expect(failure).toContain("- URL: https://ci.example.com/12");
		expect(failure).toContain("- No structured error issues were reported; inspect the build logs at the URL above.");
		expect(readPlan(p, "001-a")).toMatchObject({ status: "build_failed", ciHandledFailedRun: "12" });
		expect(startTaskExecution).not.toHaveBeenCalled();
	});

	it("does not restore a green task whose plan is gone", async () => {
		const p = project("p1");
		h.adapters.p1 = adapter(async () => ({ state: "succeeded", runId: 13 }));
		const t = task(p, "001-a", "build_failed");
		const { ciPipelineService } = await loadService();
		ciPipelineService.stop();
		await ciPipelineService.refreshTask(t.id);
		expect(send.mock.calls.filter((c) => c[0] === "task:statusChange")).toEqual([]);
		expect(await ciPipelineService.refreshTask("nope")).toBeNull();

		const noCi = project("p2");
		const other = task(noCi, "001-b", "human_review");
		expect(await ciPipelineService.refreshTask(other.id)).toBeNull();
	});
});
