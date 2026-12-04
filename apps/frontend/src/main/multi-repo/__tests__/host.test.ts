// @vitest-environment node
/**
 * What a multi-repo run uses of the app, wired by `host.ts`: the runner
 * process (a fake child), the projects (a fake store over real folders), the
 * Kanban tasks, a real git worktree for the branch, and the renderer.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";
import type { Project, Task } from "../../../shared/types";

const world = vi.hoisted(() => ({
	packaged: false,
	appPath: "",
	python: "python3" as string | null,
	children: [] as Array<{ exe: string; args: string[]; options: { cwd: string; env: Record<string, string> } }>,
	spawnError: null as Error | null,
	child: null as unknown,
	projects: [] as Project[],
	tasks: new Map<string, Task[]>(),
	added: [] as string[],
	init: { success: true } as { success: boolean; blocker?: string },
	initialized: [] as string[],
	autoBuild: [] as Array<[string, string]>,
	created: [] as Array<{ project: string; input: Record<string, unknown> }>,
	createError: null as Error | null,
	control: null as null | { start: (id: string) => Promise<boolean>; stop: (id: string) => void; isRunning: (id: string) => boolean },
	worktrees: new Map<string, string>(),
	sent: [] as Array<{ channel: string; payload: unknown }>,
	statusListener: null as null | ((taskId: string, status: string, reviewReason: string | undefined, projectId: string | undefined) => void),
	warnings: [] as unknown[][],
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return world.packaged;
		},
		getAppPath: () => world.appPath,
	},
}));
vi.mock("../../app-logger", () => ({
	appLog: { warn: (...args: unknown[]) => world.warnings.push(args), debug: vi.fn(), info: vi.fn(), error: vi.fn() },
}));
vi.mock("../../cli-tool-manager", () => ({ getToolPath: () => "git" }));
vi.mock("../../ipc-handlers/task/execution-handlers", () => ({ getTaskControl: () => world.control }));
vi.mock("../../ipc-handlers/task/create-local-task", () => ({
	createLocalTask: (project: Project, input: Record<string, unknown>) => {
		if (world.createError) throw world.createError;
		world.created.push({ project: project.id, input });
		return { id: `task-${world.created.length}` };
	},
}));
vi.mock("../../ipc-handlers/utils", () => ({
	safeSendToRenderer: (_window: unknown, channel: string, payload: unknown) => world.sent.push({ channel, payload }),
}));
vi.mock("../../project-initializer", () => ({
	initializeProject: (dir: string) => {
		world.initialized.push(dir);
		return world.init;
	},
}));
vi.mock("../../project-store", () => ({
	projectStore: {
		getProjects: () => world.projects,
		getProject: (id: string) => world.projects.find((p) => p.id === id),
		addProject: (dir: string) => {
			world.added.push(dir);
			const project = { id: `p${world.projects.length + 1}`, name: path.basename(dir), path: dir, settings: {} } as Project;
			world.projects.push(project);
			return project;
		},
		updateAutoBuildPath: (id: string, dir: string) => {
			world.autoBuild.push([id, dir]);
			const project = world.projects.find((p) => p.id === id);
			if (project) project.autoBuildPath = dir;
		},
		invalidateTasksCache: vi.fn(),
		getTasks: (projectId: string) => world.tasks.get(projectId) ?? [],
	},
}));
vi.mock("../../python-detector", () => ({ parsePythonCommand: (cmd: string) => [cmd, ["-u"]] }));
vi.mock("../../utils/ensure-python", () => ({ readyPythonPath: async () => world.python }));
vi.mock("../../task-state-manager", () => ({
	taskStateManager: {
		addStatusListener: (listener: NonNullable<typeof world.statusListener>) => {
			world.statusListener = listener;
			return () => {
				world.statusListener = null;
			};
		},
	},
}));
vi.mock("../../utils/python-runner-env", () => ({
	pythonRunnerEnv: async (backend: string) => ({ RUNNER_BACKEND: backend }),
}));
vi.mock("../../worktree-paths", () => ({
	findTaskWorktree: (projectPath: string, specId: string) => world.worktrees.get(`${projectPath}#${specId}`) ?? null,
}));
vi.mock("node:child_process", async () => {
	const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
	const { EventEmitter } = await vi.importActual<typeof import("node:events")>("node:events");
	return {
		...actual,
		spawn: (exe: string, args: string[], options: { cwd: string; env: Record<string, string> }) => {
			if (world.spawnError) throw world.spawnError;
			world.children.push({ exe, args, options });
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				killed: false,
				kill() {
					child.killed = true;
					child.emit("close", null);
				},
			});
			world.child = child;
			return child;
		},
	};
});

import { createMultiRepoHost, ensureRepoProject } from "../host";

type FakeChild = {
	stdout: NodeJS.EventEmitter;
	stderr: NodeJS.EventEmitter;
	emit(event: string, ...args: unknown[]): boolean;
	killed: boolean;
};

let root: string;
const child = () => world.child as FakeChild;
const host = () => createMultiRepoHost("orch-1", "host-project", () => null);

function git(cwd: string, ...args: string[]): void {
	execFileSync("git", args, { cwd, stdio: "pipe" });
}

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "multi-repo-host-")));
	world.packaged = false;
	world.appPath = path.join(root, "app", "frontend");
	world.python = "python3";
	world.children = [];
	world.spawnError = null;
	world.child = null;
	world.projects = [];
	world.tasks = new Map();
	world.added = [];
	world.init = { success: true };
	world.initialized = [];
	world.autoBuild = [];
	world.created = [];
	world.createError = null;
	world.control = null;
	world.worktrees = new Map();
	world.sent = [];
	world.statusListener = null;
	world.warnings = [];
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

describe("runStep", () => {
	it("runs the multi-repo runner of the source tree's backend and reads its events", async () => {
		const step = host().runStep(["plan", "--dir", "/o"], new AbortController().signal);
		await vi.waitFor(() => expect(world.children).toHaveLength(1));
		const backend = path.resolve(root, "app", "backend");
		expect(world.children[0]).toEqual({
			exe: "python3",
			args: ["-u", path.join(backend, "runners", "multi_repo_runner.py"), "plan", "--dir", "/o"],
			options: { cwd: backend, env: { RUNNER_BACKEND: backend } },
		});
		child().stdout.emit("data", Buffer.from('noise\n[MULTI_REPO] {"event": "planned", "re'));
		child().stdout.emit("data", Buffer.from('pos": 2}\n'));
		child().stderr.emit("data", Buffer.from("  thinking  \n"));
		child().emit("close", 0);
		expect(await step).toEqual({ ok: true, events: [{ event: "planned", repos: 2 }] });
	});

	it("uses the packaged backend next to the app's resources", async () => {
		world.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: path.join(root, "resources"), configurable: true });
		const step = host().runStep([], new AbortController().signal);
		await vi.waitFor(() => expect(world.children).toHaveLength(1));
		expect(world.children[0].options.cwd).toBe(path.join(root, "resources", "backend"));
		child().emit("close", 3);
		expect(await step).toEqual({ ok: false, events: [] });
	});

	it("fails without Python, without starting anything", async () => {
		world.python = null;
		expect(await host().runStep([], new AbortController().signal)).toEqual({ ok: false, events: [] });
		expect(world.children).toEqual([]);
	});

	it("starts nothing for a step already stopped", async () => {
		const controller = new AbortController();
		controller.abort();
		expect(await host().runStep([], controller.signal)).toEqual({ ok: false, events: [] });
		expect(world.children).toEqual([]);
	});

	it("kills the runner when the step is stopped", async () => {
		const controller = new AbortController();
		const step = host().runStep([], controller.signal);
		await vi.waitFor(() => expect(world.children).toHaveLength(1));
		controller.abort();
		expect(await step).toEqual({ ok: false, events: [] });
		expect(child().killed).toBe(true);
	});

	it("fails on a process error, and on a runner that cannot be started", async () => {
		const step = host().runStep([], new AbortController().signal);
		await vi.waitFor(() => expect(world.children).toHaveLength(1));
		child().emit("error", new Error("ENOENT"));
		expect(await step).toEqual({ ok: false, events: [] });

		world.spawnError = new Error("EACCES");
		expect(await host().runStep([], new AbortController().signal)).toEqual({ ok: false, events: [] });
		expect(world.warnings).toEqual([["[MultiRepo] Runner did not start:", world.spawnError]]);
	});
});

describe("ensureRepoProject", () => {
	it("finds the registered project of a repo through a symbolic link", () => {
		const repo = path.join(root, "api");
		mkdirSync(repo);
		const link = path.join(root, "api-link");
		symlinkSync(repo, link, "junction");
		world.projects = [
			{ id: "remote", path: repo, remote: true } as unknown as Project,
			{ id: "p-api", path: repo, autoBuildPath: ".workpilot" } as Project,
		];
		expect(ensureRepoProject(link)?.id).toBe("p-api");
		expect(world.added).toEqual([]);
		expect(world.initialized).toEqual([]);
	});

	it("adds and initializes a repo it does not know", () => {
		const repo = path.join(root, "web");
		mkdirSync(repo);
		expect(ensureRepoProject(repo)).toMatchObject({ id: "p1", path: repo, autoBuildPath: ".workpilot" });
		expect(world.added).toEqual([repo]);
		expect(world.initialized).toEqual([repo]);
		expect(world.autoBuild).toEqual([["p1", ".workpilot"]]);
	});

	it("takes a repo already initialized, and refuses one that cannot be", () => {
		world.init = { success: false, blocker: "already-initialized" };
		expect(ensureRepoProject(path.join(root, "a"))?.id).toBe("p1");

		world.init = { success: false, blocker: "not-a-git-repo" };
		expect(ensureRepoProject(path.join(root, "b"))).toBeNull();
		expect(world.autoBuild).toEqual([["p1", ".workpilot"]]);
	});

	it("answers no project when the store returns a server project for the path", async () => {
		const repo = path.join(root, "remote-only");
		const { projectStore } = await import("../../project-store");
		const add = vi.spyOn(projectStore, "addProject").mockReturnValueOnce({ id: "s", path: repo, remote: true } as unknown as Project);
		expect(ensureRepoProject(repo)).toBeNull();
		add.mockRestore();
	});

	it("is wired as the host's project lookup", () => {
		const repo = path.join(root, "svc");
		expect(host().ensureProject(repo)).toEqual({ id: "p1" });
		world.init = { success: false };
		expect(host().ensureProject(path.join(root, "bad"))).toBeNull();
	});
});

describe("tasks", () => {
	beforeEach(() => {
		world.projects = [
			{ id: "p-api", path: path.join(root, "api"), settings: { mainBranch: "trunk" } } as unknown as Project,
			{ id: "p-srv", path: root, remote: true } as unknown as Project,
		];
	});

	it("creates a Kanban task with the orchestration's engine, or the project's", async () => {
		const h = host();
		const phase = { provider: "claude", model: "opus", effort: "high" };
		const engine = { spec: phase, planning: phase, coding: phase, qa: phase } as never;
		expect(await h.createTask("p-api", "Add login", "Do it", engine)).toBe("task-1");
		expect(await h.createTask("p-api", "Plain", "Text", null)).toBe("task-2");
		expect(world.created[0].input).toMatchObject({
			title: "Add login",
			aiDescription: "Do it",
			displayDescription: "Do it",
			descriptionIsHtml: false,
			metadata: expect.objectContaining({ provider: "claude" }),
		});
		expect(world.created[1].input).not.toHaveProperty("metadata");
	});

	it("creates no task in an unknown or server project, nor when creation fails", async () => {
		const h = host();
		expect(await h.createTask("nope", "t", "d", null)).toBeNull();
		expect(await h.createTask("p-srv", "t", "d", null)).toBeNull();
		world.createError = new Error("disk full");
		expect(await h.createTask("p-api", "t", "d", null)).toBeNull();
		expect(world.warnings).toEqual([["[MultiRepo] Task creation failed:", world.createError]]);
	});

	it("starts and stops tasks through the board's task control", async () => {
		const h = host();
		expect(await h.startTask("t1")).toBe(false);
		h.stopTask("t1");

		const stopped: string[] = [];
		world.control = {
			start: async (id) => id === "t1",
			stop: (id) => stopped.push(id),
			isRunning: (id) => id === "t1",
		};
		expect(await h.startTask("t1")).toBe(true);
		h.stopTask("t1");
		h.stopTask("t2");
		expect(stopped).toEqual(["t1"]);
	});

	it("reads a task's status as the board shows it", () => {
		world.tasks.set("p-api", [{ id: "t1", status: "human_review", reviewReason: "completed", specId: "001" } as Task]);
		const h = host();
		expect(h.taskSnapshot("p-api", "t1")).toEqual({ status: "human_review", reviewReason: "completed" });
		expect(h.taskSnapshot("p-api", "gone")).toBeNull();
	});

	it("reads a task's worktree, branch, base branch and pull request", () => {
		const worktree = path.join(root, "wt");
		mkdirSync(worktree);
		vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(root, "gitconfig"));
		vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
		git(worktree, "init", "-q", "-b", "feature/login");
		git(worktree, "-c", "user.name=Test", "-c", "user.email=test@example.test", "commit", "-q", "--allow-empty", "-m", "first");
		world.worktrees.set(`${path.join(root, "api")}#001`, worktree);
		world.tasks.set("p-api", [
			{ id: "t1", specId: "001", metadata: { baseBranch: "develop", prUrl: "https://example.test/pr/1" } } as unknown as Task,
			{ id: "t2", specId: "002", prUrl: "https://example.test/pr/2" } as unknown as Task,
		]);
		const h = host();

		expect(h.taskWorkspace("p-api", "t1")).toEqual({
			worktreePath: worktree,
			branchName: "feature/login",
			baseBranch: "develop",
			prUrl: "https://example.test/pr/1",
		});
		expect(h.taskWorkspace("p-api", "t2")).toEqual({
			worktreePath: "",
			branchName: "",
			baseBranch: "trunk",
			prUrl: "https://example.test/pr/2",
		});
		expect(h.taskWorkspace("nope", "t9")).toEqual({ worktreePath: "", branchName: "", baseBranch: "", prUrl: "" });
	});

	it("reads no branch from a worktree that is not a git repository", () => {
		const worktree = path.join(root, "not-git");
		mkdirSync(worktree);
		vi.stubEnv("GIT_CEILING_DIRECTORIES", root);
		world.worktrees.set(`${path.join(root, "api")}#001`, worktree);
		world.tasks.set("p-api", [{ id: "t1", specId: "001" } as unknown as Task]);
		expect(host().taskWorkspace("p-api", "t1")).toMatchObject({ worktreePath: worktree, branchName: "" });
	});

	it("passes on live status changes until unsubscribed", () => {
		const seen: unknown[] = [];
		const unsubscribe = host().onTaskStatus((...args) => seen.push(args));
		world.statusListener?.("t1", "in_progress", undefined, "p-api");
		unsubscribe();
		expect(world.statusListener).toBeNull();
		expect(seen).toEqual([["t1", "p-api", { status: "in_progress", reviewReason: undefined }]]);
	});

	it("tells the renderer what the orchestration now is", async () => {
		const { toOrchestration } = await import("../manifest");
		const manifest = {
			task_description: "Ship login",
			repos: [],
			dependency_graph: { repos: [], dependencies: [] },
			execution_order: [],
			status: "executing",
			status_message: "",
			status_repo: "",
			created_at: "2026-12-04T10:00:00Z",
			updated_at: "2026-12-04T10:00:00Z",
			breaking_changes: [],
		} as never;
		host().publish(manifest, true);
		expect(world.sent).toEqual([{ channel: IPC_CHANNELS.MULTI_REPO_UPDATED, payload: toOrchestration("orch-1", "host-project", manifest, true) }]);
	});
});
