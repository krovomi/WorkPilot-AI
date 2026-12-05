// @vitest-environment node
/**
 * The merged-PR watch as the app starts it: a first look after a minute and
 * a half, then one every five minutes, on local projects only, one look at a
 * time; a merged card goes to CI/CD Triggers' "on merge" and the other green
 * cards are refreshed; a failure is logged and the watch goes on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";
import type { Project, Task } from "../../../shared/types";

const world = vi.hoisted(() => ({
	projects: [] as Project[],
	tasks: new Map<string, Task[]>(),
	projectsFail: null as unknown,
	readState: vi.fn(),
	writeMetadata: vi.fn(),
	trigger: vi.fn(),
	refresh: vi.fn(),
	purge: vi.fn(),
	sent: [] as unknown[][],
	invalidated: [] as string[],
	info: [] as string[],
	warn: [] as string[],
}));

vi.mock("../../app-logger", () => ({
	appLog: { info: (m: string) => world.info.push(m), warn: (m: string) => world.warn.push(m) },
}));
vi.mock("../../project-store", () => ({
	projectStore: {
		getProjects: () => {
			if (world.projectsFail) throw world.projectsFail;
			return world.projects;
		},
		getTasks: (id: string) => world.tasks.get(id) ?? [],
		invalidateTasksCache: (id: string) => world.invalidated.push(id),
	},
}));
vi.mock("../../task-state-manager", () => ({ taskStateManager: { handleManualStatusChange: vi.fn() } }));
vi.mock("../../ipc-handlers/task/stack-handlers", () => ({ writeMetadata: world.writeMetadata }));
vi.mock("../../ipc-handlers/task/split-merge-watch", () => ({ offlineStrict: (p: string) => p === "/offline" }));
vi.mock("../../ipc-handlers/utils", () => ({ safeSendToRenderer: (...args: unknown[]) => world.sent.push(args) }));
vi.mock("../../jira-write-back", () => ({
	defaultWriteBackDeps: vi.fn(),
	jiraPrMerged: vi.fn(async () => undefined),
	jiraPrOpened: vi.fn(async () => undefined),
}));
vi.mock("../../pr-state", () => ({ readPrState: world.readState }));
vi.mock("../../settings-utils", () => ({ readSettingsFile: () => ({}) }));
vi.mock("../../ipc-handlers/cicd-triggers-handlers", () => ({ autoTriggerForTask: world.trigger }));
vi.mock("../../ci-pipeline-service", () => ({ ciPipelineService: { refreshAfterMerge: world.refresh } }));
vi.mock("../purge", () => ({
	mergedSpecIds: (_p: Project, list: Task[]) => list.filter((t) => t.metadata?.prMergedAt).map((t) => t.specId),
	purgeWorktrees: world.purge,
}));

import { startMergedWatch, stopMergedWatch } from "../merged-watch";

const FIRST_LOOK_MS = 90_000;
const EVERY_MS = 5 * 60_000;
const getMainWindow = () => null;

function card(specId: string, metadata: Record<string, unknown> = {}): Task {
	return {
		id: specId,
		specId,
		title: specId,
		status: "pr_created",
		prUrl: `https://github.com/o/r/pull/${specId.slice(0, 3)}`,
		metadata,
	} as unknown as Task;
}

function project(id: string, extra: Partial<Project> = {}): Project {
	return { id, path: `/${id}`, settings: { mainBranch: "main" }, ...extra } as unknown as Project;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
	world.projects = [];
	world.tasks = new Map();
	world.projectsFail = null;
	world.readState.mockReset();
	world.writeMetadata.mockReset().mockImplementation((task: Task, _p: Project, patch: Record<string, unknown>) => {
		Object.assign(task.metadata as object, patch);
		return true;
	});
	world.trigger.mockReset();
	world.refresh.mockReset().mockResolvedValue(undefined);
	world.purge.mockReset().mockResolvedValue([]);
	world.sent = [];
	world.invalidated = [];
	world.info = [];
	world.warn = [];
});

afterEach(() => {
	stopMergedWatch();
	vi.useRealTimers();
});

describe("startMergedWatch", () => {
	it("looks at the local projects after a minute and a half, closes merged cards and hands them to CI/CD", async () => {
		const local = project("p");
		world.projects = [local, project("r", { remote: { repoUrl: "https://example.invalid/r", defaultBranch: "main", role: "member" } }), project("n", { path: "" }), project("offline")];
		const toBase = card("001-to-base", { baseBranch: "develop" });
		const toMain = card("002-to-main");
		world.tasks.set("p", [toBase, toMain]);
		world.readState.mockResolvedValue("merged");
		world.trigger.mockResolvedValueOnce({ runId: "run-1" }).mockResolvedValueOnce(null);
		world.refresh.mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("forge busy"));
		world.purge.mockResolvedValue([
			{ specId: "001-to-base", purged: true, bytes: 100 },
			{ specId: "002-to-main", purged: false, bytes: 0, error: "dirty" },
		]);

		startMergedWatch(getMainWindow);
		startMergedWatch(getMainWindow);
		await vi.advanceTimersByTimeAsync(FIRST_LOOK_MS - 1);
		expect(world.readState).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);

		expect(world.readState).toHaveBeenCalledTimes(2);
		expect(world.readState).toHaveBeenCalledWith(toBase.prUrl, local);
		expect(world.trigger).toHaveBeenCalledWith(local, "merge", {
			prUrl: toBase.prUrl,
			branch: "develop",
			taskId: "001-to-base",
			specId: "001-to-base",
		});
		expect(world.trigger).toHaveBeenCalledWith(local, "merge", expect.objectContaining({ branch: "main", specId: "002-to-main" }));
		expect(world.writeMetadata).toHaveBeenCalledWith(toBase, local, { cicdRun: { runId: "run-1" } });
		expect(world.writeMetadata).not.toHaveBeenCalledWith(toMain, local, expect.objectContaining({ cicdRun: expect.anything() }));
		expect(world.refresh).toHaveBeenCalledWith(local, "001-to-base");
		expect(world.warn).toEqual(["[MERGED] 002-to-main: green cards not refreshed: Error: forge busy"]);
		expect(world.purge).toHaveBeenCalledWith(local, [toBase, toMain], ["001-to-base", "002-to-main"]);
		expect(world.info).toContain("[MERGED] 002-to-main: worktree kept, it has changes that are not committed");
		expect(world.invalidated).toEqual(["p", "p"]);
		expect(world.sent).toEqual([[getMainWindow, IPC_CHANNELS.TASK_SPLIT_EVENT, "", "p", 0]]);

		await vi.advanceTimersByTimeAsync(EVERY_MS);
		expect(world.purge).toHaveBeenCalledTimes(2);
	});

	it("takes the project's main branch, or none, as the merged-into branch", async () => {
		const bare = project("b", { settings: {} as Project["settings"] });
		world.projects = [bare];
		world.tasks.set("b", [card("003-bare")]);
		world.readState.mockResolvedValue("merged");
		world.trigger.mockResolvedValue(null);
		startMergedWatch(getMainWindow);
		await vi.advanceTimersByTimeAsync(FIRST_LOOK_MS);
		expect(world.trigger).toHaveBeenCalledWith(bare, "merge", expect.objectContaining({ branch: undefined }));
	});

	it("never starts a look while the last one is still going", async () => {
		world.projects = [project("p")];
		world.tasks.set("p", [card("001-slow")]);
		let answer: (state: string) => void = () => undefined;
		world.readState.mockImplementation(() => new Promise((resolve) => (answer = resolve)));

		startMergedWatch(getMainWindow);
		await vi.advanceTimersByTimeAsync(FIRST_LOOK_MS);
		await vi.advanceTimersByTimeAsync(EVERY_MS);
		expect(world.readState).toHaveBeenCalledTimes(1);

		answer("open");
		await vi.advanceTimersByTimeAsync(EVERY_MS);
		expect(world.readState).toHaveBeenCalledTimes(2);
		answer("open");
	});

	it("logs a look that failed and keeps watching", async () => {
		world.projectsFail = new Error("store not ready");
		startMergedWatch(getMainWindow);
		await vi.advanceTimersByTimeAsync(FIRST_LOOK_MS);
		expect(world.warn).toEqual(["[MERGED] Following the cards' PRs failed: store not ready"]);

		world.projectsFail = "gone";
		await vi.advanceTimersByTimeAsync(EVERY_MS);
		expect(world.warn.at(-1)).toBe("[MERGED] Following the cards' PRs failed: gone");

		stopMergedWatch();
		world.projectsFail = null;
		await vi.advanceTimersByTimeAsync(EVERY_MS);
		expect(world.warn).toHaveLength(2);
	});
});
