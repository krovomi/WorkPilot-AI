// @vitest-environment node
/**
 * What the scheduler wires to the app: each trigger read from its own source
 * (the project's GitHub, its CI, the clock, its incidents), a card started as
 * a spec creation, a card counted open until it is done or archived, PR
 * reviews through the GitHub page; and the timer that runs every project's
 * rules, which logs a pass that failed instead of stopping.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AutomationRule, Project } from "../../../shared/types";

const world = vi.hoisted(() => ({
	github: null as null | { token: string; repo: string },
	githubFetch: vi.fn(),
	tasks: [] as unknown[],
	projects: [] as unknown[],
	rules: [] as unknown[],
	sources: [] as Array<{ kind: string; source: unknown }>,
	reviews: { has: vi.fn(), start: vi.fn() },
	reviewWindows: [] as unknown[],
	run: vi.fn(),
	warn: vi.fn(),
	pipeline: { name: "github-actions" },
	settings: {} as Record<string, unknown>,
	control: null as null | { start: ReturnType<typeof vi.fn> },
}));

vi.mock("../../settings-utils", () => ({ readSettingsFile: () => world.settings }));
vi.mock("../../ipc-handlers/task/execution-handlers", () => ({ getTaskControl: () => world.control }));

vi.mock("../../project-store", () => ({
	projectStore: {
		getProjects: () => world.projects,
		getTasks: () => world.tasks,
		invalidateTasksCache: vi.fn(),
	},
}));
vi.mock("../../ci-pipeline-service", () => ({ readMergedProjectEnv: () => ({ CI: "1" }) }));
vi.mock("../../ci-pipeline-providers", () => ({ resolvePipelineProvider: async () => world.pipeline }));
vi.mock("../../ipc-handlers/github/utils", () => ({
	getGitHubConfig: () => world.github,
	githubFetch: world.githubFetch,
	normalizeRepoReference: (r: string) => r.replace("https://github.com/", ""),
}));
vi.mock("../../ipc-handlers/gitlab/utils", () => ({
	getGitLabConfig: async () => null,
	gitlabFetch: vi.fn(),
	normalizeProjectReference: (r: string) => r,
	encodeProjectPath: (r: string) => r,
}));
vi.mock("../../app-logger", () => ({ appLog: { warn: world.warn } }));
vi.mock("../store", () => ({ readRules: () => world.rules }));
vi.mock("../run", () => ({ runProjectAutomations: world.run }));
vi.mock("../pr-review", () => ({
	livePRReviews: (getMainWindow: () => unknown) => {
		world.reviewWindows.push(getMainWindow());
		return world.reviews;
	},
}));
vi.mock("../sources", async () => {
	const actual = await vi.importActual<typeof import("../sources")>("../sources");
	const record = (kind: string) => (_rule: unknown, source: unknown) => {
		world.sources.push({ kind, source });
		return [];
	};
	return {
		...actual,
		issueLabeledEvents: record("issue_labeled"),
		prOpenedEvents: record("pr_opened"),
		ciFailedEvents: (_rule: unknown, _project: unknown, adapter: unknown) => record("ci_failed")(_rule, adapter),
		scheduleEvents: (_rule: unknown, now: Date) => record("schedule")(_rule, now instanceof Date),
	};
});
vi.mock("../sources-incidents", () => ({
	prodIncidentEvents: (_rule: unknown, _project: unknown, seen: string[]) => {
		world.sources.push({ kind: "prod_incident", source: seen });
		return [];
	},
}));

import { AutomationScheduler, liveDeps, PASS_INTERVAL_MS } from "../scheduler";
import { SourceError } from "../sources";

const project = { id: "p1", name: "Shop", path: "/p", autoBuildPath: ".workpilot", settings: {} } as unknown as Project;
const ledger = (keys: string[] = []) => ({ seen: Object.fromEntries(keys.map((k) => [k, { at: "x" }])) }) as never;
const rule = (trigger: Record<string, unknown>) => ({ id: "r1", name: "Rule", enabled: true, trigger }) as unknown as AutomationRule;
const FIRST_PASS_MS = 30 * 1000;

beforeEach(() => {
	world.github = { token: "test-gh-0000", repo: "https://github.com/o/shop" };
	world.githubFetch.mockReset().mockResolvedValue([]);
	world.tasks = [];
	world.projects = [];
	world.rules = [];
	world.sources = [];
	world.reviews.has.mockReset();
	world.reviews.start.mockReset();
	world.reviewWindows = [];
	world.run.mockReset();
	world.warn.mockReset();
	world.settings = {};
	world.control = null;
});

afterEach(() => {
	vi.useRealTimers();
});

describe("liveDeps", () => {
	it("reads each trigger from its own source", async () => {
		const deps = liveDeps({ startSpecCreation: vi.fn() } as never);
		expect(world.reviewWindows).toEqual([null]);

		await deps.readSource(project, rule({ type: "issue_labeled", label: "bug" }), ledger());
		await deps.readSource(project, rule({ type: "pr_opened" }), ledger());
		await deps.readSource(project, rule({ type: "ci_failed" }), ledger());
		await deps.readSource(project, rule({ type: "schedule" }), ledger());
		await deps.readSource(project, rule({ type: "prod_incident" }), ledger(["incident:1"]));

		expect(world.sources.map((s) => s.kind)).toEqual(["issue_labeled", "pr_opened", "ci_failed", "schedule", "prod_incident"]);
		const github = world.sources[0].source as { repo: string; fetch: (e: string) => Promise<unknown> };
		expect(github.repo).toBe("o/shop");
		await github.fetch("/repos/o/shop/issues");
		expect(world.githubFetch).toHaveBeenCalledWith("test-gh-0000", "/repos/o/shop/issues");
		expect((world.sources[1].source as { repo: string }).repo).toBe("o/shop");
		expect(world.sources[2].source).toBe(world.pipeline);
		expect(world.sources[3].source).toBe(true);
		expect(world.sources[4].source).toEqual(["incident:1"]);
	});

	it("names GitHub when a PR rule runs on a project without it", async () => {
		world.github = null;
		const deps = liveDeps({ startSpecCreation: vi.fn() } as never);
		const failure = deps.readSource(project, rule({ type: "pr_opened" }), ledger());
		await expect(failure).rejects.toBeInstanceOf(SourceError);
		await expect(failure).rejects.toThrow("GitHub is not connected for this project");
	});

	it("starts a card as a spec creation, and counts a card open until it is done or archived", async () => {
		const startSpecCreation = vi.fn();
		const deps = liveDeps({ startSpecCreation } as never, () => null);
		const card = { specId: "005-fix", description: "Fix it", specDir: "/p/.workpilot/specs/005-fix", metadata: { sourceType: "automation" } };
		await deps.startCard(project, card as never);
		expect(startSpecCreation).toHaveBeenCalledWith("005-fix", "/p", "Fix it", card.specDir, card.metadata);

		world.tasks = [
			{ id: "t1", specId: "001-open", status: "in_progress", metadata: {} },
			{ id: "t2", specId: "002-done", status: "done" },
			{ id: "003-archived", specId: "x", status: "backlog", metadata: { archivedAt: "2026-12-01" } },
		];
		expect(deps.isCardOpen(project, "001-open")).toBe(true);
		expect(deps.isCardOpen(project, "t1")).toBe(true);
		expect(deps.isCardOpen(project, "002-done")).toBe(false);
		expect(deps.isCardOpen(project, "003-archived")).toBe(false);
		expect(deps.isCardOpen(project, "404")).toBe(false);
	});

	it("asks the GitHub PR page about reviews, and starts them there", async () => {
		const deps = liveDeps({ startSpecCreation: vi.fn() } as never);
		world.reviews.has.mockResolvedValue(true);
		await expect(deps.hasPRReview(project, 12)).resolves.toBe(true);
		await deps.startPRReview(project, 13);
		expect(world.reviews.has).toHaveBeenCalledWith(project, 12);
		expect(world.reviews.start).toHaveBeenCalledWith(project, 13);
	});
});

describe("AutomationScheduler on its timer", () => {
	it("runs the projects with an enabled rule half a minute after start, then every pass, until stopped", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
		world.projects = [project];
		world.rules = [{ enabled: true, trigger: { type: "issue_labeled" } }];
		world.run.mockResolvedValue({ created: 0, reviews: 0, errors: 0 });
		const scheduler = new AutomationScheduler(liveDeps({ startSpecCreation: vi.fn() } as never), () => null);

		scheduler.start();
		scheduler.start();
		await vi.advanceTimersByTimeAsync(FIRST_PASS_MS);
		expect(world.run).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(PASS_INTERVAL_MS - FIRST_PASS_MS);
		expect(world.run).toHaveBeenCalledTimes(2);

		scheduler.stop();
		scheduler.stop();
		await vi.advanceTimersByTimeAsync(PASS_INTERVAL_MS * 2);
		expect(world.run).toHaveBeenCalledTimes(2);
	});

	it("stops before the first pass without running one", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
		world.projects = [project];
		world.rules = [{ enabled: true, trigger: { type: "issue_labeled" } }];
		const scheduler = new AutomationScheduler(liveDeps({ startSpecCreation: vi.fn() } as never), () => null);
		scheduler.start();
		scheduler.stop();
		await vi.advanceTimersByTimeAsync(PASS_INTERVAL_MS);
		expect(world.run).not.toHaveBeenCalled();
	});

	it("logs a pass that failed and counts it as one error", async () => {
		const error = new Error("ledger unreadable");
		world.run.mockRejectedValue(error);
		const scheduler = new AutomationScheduler(liveDeps({ startSpecCreation: vi.fn() } as never), () => null);
		await expect(scheduler.run(project)).resolves.toEqual({ created: 0, reviews: 0, errors: 1 });
		expect(world.warn).toHaveBeenCalledWith("[Automations] pass failed for Shop:", error);
	});
});

describe("liveDeps and the chains", () => {
	it("reads a chain's card from the board", () => {
		const deps = liveDeps({ startSpecCreation: vi.fn() } as never);
		world.tasks = [
			{ id: "t1", specId: "001-lint", status: "done", metadata: {} },
			{ id: "t2", specId: "002-test", status: "backlog", metadata: {} },
		];
		expect(deps.cardState(project, "001-lint")).toBe("done");
		expect(deps.cardState(project, "t2")).toBe("waiting");
		expect(deps.cardState(project, "003-gone")).toBe("missing");
	});

	it("starts a waiting card as the board's Start does, and says when it cannot", async () => {
		const deps = liveDeps({ startSpecCreation: vi.fn() } as never);
		await expect(deps.startWaitingCard(project, "002-test")).rejects.toThrow(/could not start/);
		world.control = { start: vi.fn().mockResolvedValue(false) };
		await expect(deps.startWaitingCard(project, "002-test")).rejects.toThrow(/could not start/);
		world.control.start.mockResolvedValue(true);
		await deps.startWaitingCard(project, "002-test");
		expect(world.control.start).toHaveBeenLastCalledWith("002-test");
	});
});

describe("the clock's pass", () => {
	const issueRule = { enabled: true, trigger: { type: "issue_labeled" } };
	const scheduleRule = { enabled: true, trigger: { type: "schedule" } };

	it("reads the scheduled rules every few seconds, the interval read again each time", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval", "Date"] });
		world.projects = [project];
		world.rules = [issueRule, scheduleRule];
		world.run.mockResolvedValue({ created: 0, reviews: 0, errors: 0 });
		let interval = 5;
		const scheduler = new AutomationScheduler(
			liveDeps({ startSpecCreation: vi.fn() } as never),
			() => null,
			() => interval,
		);
		expect(scheduler.status()).toEqual({ running: false, checkSeconds: 5 });

		scheduler.start();
		interval = 10;
		expect(scheduler.status()).toMatchObject({ running: true, nextCheckAt: expect.any(String) });
		await vi.advanceTimersByTimeAsync(5000);
		expect(world.run).toHaveBeenCalledTimes(1);
		expect(world.run).toHaveBeenLastCalledWith(project, expect.anything(), "schedule");
		expect(scheduler.status().lastCheckAt).toEqual(expect.any(String));
		await vi.advanceTimersByTimeAsync(9000);
		expect(world.run).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1000);
		expect(world.run).toHaveBeenCalledTimes(2);

		scheduler.stop();
		expect(scheduler.status()).toEqual({ running: false, checkSeconds: 10, lastCheckAt: expect.any(String) });
		await vi.advanceTimersByTimeAsync(PASS_INTERVAL_MS);
		expect(world.run).toHaveBeenCalledTimes(2);
	});

	it("leaves a project without scheduled rules to the five-minute pass", async () => {
		world.projects = [project];
		world.rules = [issueRule];
		world.run.mockResolvedValue({ created: 0, reviews: 0, errors: 0 });
		const scheduler = new AutomationScheduler(liveDeps({ startSpecCreation: vi.fn() } as never), () => null);
		await scheduler.runAll("schedule");
		expect(world.run).not.toHaveBeenCalled();
		await scheduler.runAll();
		expect(world.run).toHaveBeenCalledTimes(1);
	});

	it("takes its interval from the settings", () => {
		world.settings = { schedulerCheckSeconds: 45 };
		const scheduler = new AutomationScheduler(liveDeps({ startSpecCreation: vi.fn() } as never), () => null);
		expect(scheduler.status().checkSeconds).toBe(45);
		world.settings = { schedulerCheckSeconds: 7 };
		expect(scheduler.status().checkSeconds).toBe(30);
	});

	it("joins a full pass, and runs a full pass after a clock pass rather than beside it", async () => {
		const order: string[] = [];
		let release: () => void = () => undefined;
		world.run.mockImplementation(
			(_project: unknown, _deps: unknown, scope: string) =>
				new Promise((resolve) => {
					order.push(`start ${scope}`);
					const done = () => {
						order.push(`end ${scope}`);
						resolve({ created: 0, reviews: 0, errors: 0 });
					};
					if (scope === "schedule") release = done;
					else done();
				}),
		);
		const scheduler = new AutomationScheduler(liveDeps({ startSpecCreation: vi.fn() } as never), () => null);
		const clock = scheduler.run(project, "schedule");
		const again = scheduler.run(project, "schedule");
		const full = scheduler.run(project);
		const joined = scheduler.run(project, "schedule");
		expect(again).toBe(clock);
		expect(joined).toBe(full);
		await Promise.resolve();
		expect(order).toEqual(["start schedule"]);
		release();
		await full;
		expect(order).toEqual(["start schedule", "end schedule", "start all", "end all"]);
	});
});
