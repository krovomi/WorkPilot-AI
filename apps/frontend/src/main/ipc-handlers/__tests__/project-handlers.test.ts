/**
 * The project, board-state and git IPC handlers, run against real git
 * repositories in a temporary folder.
 *
 * Replaced seams: the project store (an in-memory one), the project
 * initializer (its own tests: project-initializer tests), the folder-picker
 * policy, the server's project list, the Python services the environment
 * bootstrap configures, and `git` resolved to the one on PATH. Repositories,
 * branches, remotes (a bare clone source on disk) and `.auto-claude` folders
 * are real.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
type StoredProject = { id: string; name: string; path: string; autoBuildPath: string };

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	projects: [] as StoredProject[],
	storeFails: false,
	resetIds: [] as string[],
	serverProjects: [] as unknown[],
	addable: true,
	userChosen: true,
	sourcePath: null as string | null,
	pythonStatus: { ready: false, pythonPath: null as string | null },
	initResult: { success: true } as Record<string, unknown>,
	initFails: false,
	initialized: true,
	localSource: false,
	calls: [] as Array<[string, ...unknown[]]>,
}));

function record(name: string) {
	return (...args: unknown[]) => {
		state.calls.push([name, ...args]);
	};
}

function storeCall<T>(fn: () => T): T {
	if (state.storeFails) throw new Error("store unreadable");
	return fn();
}

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: Handler) => {
			state.handlers.set(channel, handler);
		},
	},
}));

vi.mock("../../project-store", () => {
	const find = (id: string) => state.projects.find((p) => p.id === id);
	return {
		projectStore: {
			addProject: (projectPath: string) =>
				storeCall(() => {
					const project = {
						id: `p${state.projects.length + 1}`,
						name: path.basename(projectPath),
						path: projectPath,
						autoBuildPath: "",
					};
					state.projects.push(project);
					return project;
				}),
			removeProject: (id: string) => {
				const before = state.projects.length;
				state.projects = state.projects.filter((p) => p.id !== id);
				return state.projects.length < before;
			},
			getProjects: () => storeCall(() => [...state.projects]),
			getProject: (id: string) => storeCall(() => find(id)),
			validateProjects: () => state.resetIds,
			updateProjectSettings: (id: string, settings: unknown) => {
				record("updateSettings")(id, settings);
				return find(id);
			},
			renameProject: (id: string, name: string) => {
				const project = find(id);
				if (project) project.name = name;
				return project;
			},
			repathProject: (id: string, newPath: string) => {
				const project = find(id);
				if (project) project.path = newPath;
				return project;
			},
			updateAutoBuildPath: (id: string, value: string) => record("autoBuildPath")(id, value),
			getTabState: () => ({ openProjectIds: ["p1"], activeProjectId: "p1", tabOrder: ["p1"] }),
			saveTabState: (tabState: unknown) => record("saveTabState")(tabState),
			getKanbanPreferences: (id: string) =>
				storeCall(() => ({ backlog: { width: 320, isCollapsed: false, isLocked: false, id } })),
			saveKanbanPreferences: (id: string, prefs: unknown) =>
				storeCall(() => record("savePrefs")(id, prefs)),
			getKanbanBoardState: (id: string) => storeCall(() => ({ columnOrder: ["backlog", id] })),
			saveKanbanBoardState: (id: string, board: unknown) =>
				storeCall(() => record("saveBoard")(id, board)),
		},
	};
});

vi.mock("../../project-initializer", () => ({
	initializeProject: (projectPath: string) => {
		if (state.initFails) throw new Error("disk full");
		record("initializeProject")(projectPath);
		return state.initResult;
	},
	initializeGit: (...args: unknown[]) => {
		if (state.initFails) throw new Error("git missing");
		record("initializeGit")(...args);
		return { success: true };
	},
	isInitialized: (projectPath: string) => {
		if (state.initFails) throw new Error("unreadable");
		return state.initialized && projectPath.length > 0;
	},
	hasLocalSource: (projectPath: string) => {
		if (state.initFails) throw new Error("unreadable");
		return state.localSource && projectPath.length > 0;
	},
	checkGitStatusAsync: async (projectPath: string) => {
		if (state.initFails) throw new Error("git status failed");
		return { isGitRepo: true, hasCommits: true, path: projectPath };
	},
	ensureProjectEnvFilesIgnored: async (projects: unknown[]) =>
		record("ensureIgnored")(projects.length),
}));

vi.mock("../../security/renderer-path", () => ({
	isAddableProject: () => state.addable,
	resolveUserChosen: (value: string) => (state.userChosen && value ? value : null),
}));
vi.mock("../../server-projects", () => ({
	listServerProjects: async () => state.serverProjects,
}));
vi.mock("../../project-env-file", () => ({
	migrateProjectEnvSecrets: (projects: unknown[]) => record("migrateEnv")(projects.length),
}));
vi.mock("../../forge/project-forge-binding", () => ({
	forgetGitRemotes: (projectPath: string) => record("forgetRemotes")(projectPath),
}));
vi.mock("../../cli-tool-manager", () => ({ getToolPath: () => "git" }));
vi.mock("../../updater/path-resolver", () => ({
	getEffectiveSourcePath: () => state.sourcePath,
}));
vi.mock("../../app-emulator-service", () => ({
	appEmulatorService: { configure: record("appEmulator") },
}));
vi.mock("../../changelog-service", () => ({
	changelogService: { configure: record("changelog") },
}));
vi.mock("../../insights-service", () => ({
	insightsService: { configure: record("insights") },
}));
vi.mock("../../title-generator", () => ({
	titleGenerator: { configure: record("titleGenerator") },
}));
vi.mock("../../test-generation-service", () => ({
	testGenerationService: { configure: record("testGeneration") },
}));
vi.mock("../../python-feature-services", () => ({
	configurePythonFeatureServices: record("pythonFeatures"),
}));

import { IPC_CHANNELS } from "../../../shared/constants";
import { registerProjectHandlers } from "../project-handlers";

let root: string;

const pythonEnvManager = {
	initialize: async (source: string) => {
		record("pythonInit")(source);
		return { ...state.pythonStatus };
	},
	getStatus: async () => ({ ready: true, pythonPath: "/venv/bin/python" }),
};
const agentManager = { configure: record("agentManager") };

function call(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`No handler for ${channel}`);
	return handler({}, ...args) as Promise<Record<string, unknown>>;
}

function calls(name: string): unknown[][] {
	return state.calls.filter(([n]) => n === name).map(([, ...args]) => args);
}

function dir(...parts: string[]): string {
	const target = path.join(root, ...parts);
	mkdirSync(target, { recursive: true });
	return target;
}

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf-8", stdio: "pipe" }).trim();
}

/** A repository on `main` with one commit. */
function repo(name: string): string {
	const target = dir(name);
	git(target, "init", "-q", "-b", "main");
	writeFileSync(path.join(target, "README.md"), "hello\n");
	git(target, "add", "README.md");
	git(target, "commit", "-q", "-m", "first");
	return target;
}

/**
 * A clone of a bare repository holding `main` and `feature/login`, with only
 * `main` checked out locally and `origin/HEAD` set.
 */
function clone(name: string): string {
	const source = repo(`${name}-source`);
	git(source, "branch", "feature/login");
	const bare = path.join(root, `${name}.git`);
	git(root, "clone", "-q", "--bare", source, bare);
	git(root, "clone", "-q", bare, name);
	return path.join(root, name);
}

function addProject(projectPath: string): StoredProject {
	const project = {
		id: `p${state.projects.length + 1}`,
		name: path.basename(projectPath),
		path: projectPath,
		autoBuildPath: "",
	};
	state.projects.push(project);
	return project;
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "project-handlers-"));
	vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(root, "gitconfig"));
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	// No URL rewriting from the environment: remotes stay as written
	vi.stubEnv("GIT_CONFIG_COUNT", "0");
	// git's messages in English, whatever the machine's language
	vi.stubEnv("LC_ALL", "C");
	vi.stubEnv("LANGUAGE", "C");
	vi.stubEnv("GIT_AUTHOR_NAME", "Test");
	vi.stubEnv("GIT_AUTHOR_EMAIL", "test@example.test");
	vi.stubEnv("GIT_COMMITTER_NAME", "Test");
	vi.stubEnv("GIT_COMMITTER_EMAIL", "test@example.test");
	Object.assign(state, {
		projects: [],
		storeFails: false,
		resetIds: [],
		serverProjects: [],
		addable: true,
		userChosen: true,
		sourcePath: null,
		pythonStatus: { ready: false, pythonPath: null },
		initResult: { success: true },
		initFails: false,
		initialized: true,
		localSource: false,
		calls: [],
	});
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	state.handlers.clear();
	registerProjectHandlers(pythonEnvManager as never, agentManager as never);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

describe("PROJECT_ADD", () => {
	const add = (value: unknown) => call(IPC_CHANNELS.PROJECT_ADD, value);

	it("refuses a missing folder and one not chosen in the folder picker", async () => {
		expect(await add(42)).toEqual({ success: false, error: "Directory does not exist" });
		expect(await add(path.join(root, "gone"))).toEqual({
			success: false,
			error: "Directory does not exist",
		});
		state.addable = false;
		expect(await add(dir("app"))).toEqual({
			success: false,
			error: "Choose the project folder in the folder picker",
		});
		expect(state.projects).toEqual([]);
	});

	it("adds a repository root, moving a legacy .auto-claude folder", async () => {
		const target = repo("app");
		dir("app", ".auto-claude", "specs");
		const result = await add(target);
		expect(result).toEqual({ success: true, data: state.projects[0] });
		expect(existsSync(path.join(target, ".workpilot", "specs"))).toBe(true);
		expect(existsSync(path.join(target, ".auto-claude"))).toBe(false);
		expect(calls("migrateEnv")).toEqual([[1]]);
		expect(calls("ensureIgnored")).toEqual([[1]]);
	});

	it("keeps both folders when .workpilot already exists", async () => {
		const target = dir("app");
		dir("app", ".auto-claude");
		dir("app", ".workpilot");
		await add(target);
		expect(existsSync(path.join(target, ".auto-claude"))).toBe(true);
	});

	it("warns when the folder sits inside a repository", async () => {
		const top = repo("mono");
		const nested = dir("mono", "meca");
		const result = await add(nested);
		expect(result.success).toBe(true);
		expect(result.warning).toContain(`sub-folder of a Git repository at "${top}"`);
		expect(result.warning).toContain(`point at "${top}" instead`);
	});

	it("reports a store that refused the project", async () => {
		state.storeFails = true;
		expect(await add(dir("app"))).toEqual({ success: false, error: "store unreadable" });
	});
});

describe("project list and records", () => {
	it("lists this computer's projects, migrated, then the server's", async () => {
		const legacy = dir("legacy");
		dir("legacy", ".auto-claude");
		addProject(legacy);
		state.projects.push({ id: "nopath", name: "x", path: "", autoBuildPath: "" });
		state.resetIds = ["p1"];
		state.serverProjects = [{ id: "server-1" }];
		const result = await call(IPC_CHANNELS.PROJECT_LIST);
		expect(result).toEqual({
			success: true,
			data: [...state.projects, { id: "server-1" }],
		});
		expect(existsSync(path.join(legacy, ".workpilot"))).toBe(true);
		expect(console.warn).toHaveBeenCalledWith(
			"[IPC] PROJECT_LIST: Detected missing .workpilot folders for",
			1,
			"project(s)",
		);
	});

	it("removes, updates and renames by id", async () => {
		const project = addProject(dir("app"));
		expect(await call(IPC_CHANNELS.PROJECT_UPDATE_SETTINGS, project.id, { a: 1 })).toEqual({
			success: true,
		});
		expect(await call(IPC_CHANNELS.PROJECT_UPDATE_SETTINGS, "nope", {})).toEqual({
			success: false,
			error: "Project not found",
		});
		expect(await call(IPC_CHANNELS.PROJECT_RENAME, project.id, "  New name ")).toMatchObject({
			success: true,
			data: { name: "New name" },
		});
		expect(await call(IPC_CHANNELS.PROJECT_RENAME, project.id, "   ")).toEqual({
			success: false,
			error: "Name cannot be empty",
		});
		expect(await call(IPC_CHANNELS.PROJECT_RENAME, project.id, undefined)).toEqual({
			success: false,
			error: "Name cannot be empty",
		});
		expect(await call(IPC_CHANNELS.PROJECT_RENAME, "nope", "x")).toEqual({
			success: false,
			error: "Project not found",
		});
		expect(await call(IPC_CHANNELS.PROJECT_REMOVE, project.id)).toEqual({ success: true });
		expect(await call(IPC_CHANNELS.PROJECT_REMOVE, project.id)).toEqual({ success: false });
	});

	it("says which project folders still exist", async () => {
		addProject(dir("here"));
		addProject(path.join(root, "moved"));
		expect(await call(IPC_CHANNELS.PROJECT_CHECK_PATHS)).toEqual({
			success: true,
			data: { p1: true, p2: false },
		});
		state.storeFails = true;
		expect(await call(IPC_CHANNELS.PROJECT_CHECK_PATHS)).toEqual({
			success: false,
			error: "store unreadable",
		});
	});

	it("re-points a project only at a folder chosen in the picker", async () => {
		const project = addProject(path.join(root, "old"));
		const moved = dir("new");
		expect(await call(IPC_CHANNELS.PROJECT_REPATH, project.id, `  ${moved} `)).toMatchObject({
			success: true,
			data: { path: moved },
		});
		expect(await call(IPC_CHANNELS.PROJECT_REPATH, "nope", moved)).toEqual({
			success: false,
			error: "Project not found",
		});
		expect(await call(IPC_CHANNELS.PROJECT_REPATH, project.id, 7)).toEqual({
			success: false,
			error: "Choose the new location in the folder picker",
		});
		state.userChosen = false;
		expect(await call(IPC_CHANNELS.PROJECT_REPATH, project.id, moved)).toMatchObject({
			success: false,
		});
	});
});

describe("tab and board state", () => {
	it("reads and saves the tabs", async () => {
		expect(await call(IPC_CHANNELS.TAB_STATE_GET)).toEqual({
			success: true,
			data: { openProjectIds: ["p1"], activeProjectId: "p1", tabOrder: ["p1"] },
		});
		const tabs = { openProjectIds: [], activeProjectId: null, tabOrder: [] };
		expect(await call(IPC_CHANNELS.TAB_STATE_SAVE, tabs)).toEqual({ success: true });
		expect(calls("saveTabState")).toEqual([[tabs]]);
	});

	it("reads and saves a board's columns and state", async () => {
		expect(await call(IPC_CHANNELS.KANBAN_PREFS_GET, "p1")).toMatchObject({
			success: true,
			data: { backlog: { width: 320 } },
		});
		expect(await call(IPC_CHANNELS.KANBAN_PREFS_SAVE, "p1", { done: {} })).toEqual({
			success: true,
		});
		expect(await call(IPC_CHANNELS.KANBAN_STATE_GET, "p1")).toEqual({
			success: true,
			data: { columnOrder: ["backlog", "p1"] },
		});
		expect(await call(IPC_CHANNELS.KANBAN_STATE_SAVE, "p1", { sort: "due" })).toEqual({
			success: true,
		});
		expect(calls("savePrefs")).toEqual([["p1", { done: {} }]]);
		expect(calls("saveBoard")).toEqual([["p1", { sort: "due" }]]);
	});

	it.each([
		[IPC_CHANNELS.KANBAN_PREFS_GET],
		[IPC_CHANNELS.KANBAN_PREFS_SAVE],
		[IPC_CHANNELS.KANBAN_STATE_GET],
		[IPC_CHANNELS.KANBAN_STATE_SAVE],
	])("reports a store failure (%s)", async (channel) => {
		state.storeFails = true;
		expect(await call(channel, "p1", {})).toEqual({
			success: false,
			error: "store unreadable",
		});
	});
});

describe("Python environment", () => {
	it("skips the bootstrap without a backend source", async () => {
		const result = await call(IPC_CHANNELS.PYTHON_ENV_REINITIALIZE);
		expect(result).toMatchObject({
			success: false,
			error: "Auto-build source not found",
			data: { ready: false, venvExists: false },
		});
		expect(console.warn).toHaveBeenCalledWith(
			"[IPC] Auto-build source not found, skipping Python env init",
		);
	});

	it("points every Python service at a ready environment", async () => {
		state.sourcePath = "/opt/backend";
		state.pythonStatus = { ready: true, pythonPath: "/venv/bin/python" };
		expect(await call(IPC_CHANNELS.PYTHON_ENV_REINITIALIZE)).toMatchObject({
			success: true,
			data: { ready: true },
		});
		const both = [["/venv/bin/python", "/opt/backend"]];
		for (const service of [
			"agentManager",
			"appEmulator",
			"changelog",
			"insights",
			"titleGenerator",
			"pythonFeatures",
		]) {
			expect(calls(service)).toEqual(both);
		}
		expect(calls("testGeneration")).toEqual([["/venv/bin/python"]]);
	});

	it("leaves the services alone when the environment is not ready", async () => {
		state.sourcePath = "/opt/backend";
		state.pythonStatus = { ready: true, pythonPath: null };
		await call(IPC_CHANNELS.PYTHON_ENV_REINITIALIZE);
		expect(calls("pythonInit")).toEqual([["/opt/backend"]]);
		expect(calls("agentManager")).toEqual([]);
	});

	it("answers the manager's status", async () => {
		expect(await call(IPC_CHANNELS.PYTHON_ENV_GET_STATUS)).toEqual({
			success: true,
			data: { ready: true, pythonPath: "/venv/bin/python" },
		});
	});
});

describe("project initialization", () => {
	it.each([
		[IPC_CHANNELS.PROJECT_INITIALIZE],
		[IPC_CHANNELS.PROJECT_CHECK_VERSION],
		[IPC_CHANNELS.PROJECT_HAS_LOCAL_SOURCE],
	])("needs a known project (%s)", async (channel) => {
		expect(await call(channel, "nope")).toEqual({ success: false, error: "Project not found" });
		addProject(dir("app"));
		state.initFails = true;
		expect((await call(channel, "p1")).success).toBe(false);
	});

	it("stamps the project when initialization succeeds, not when it fails", async () => {
		const project = addProject(dir("app"));
		expect(await call(IPC_CHANNELS.PROJECT_INITIALIZE, project.id)).toEqual({
			success: true,
			data: { success: true },
			error: undefined,
		});
		state.initResult = { success: false, error: "no git" };
		expect(await call(IPC_CHANNELS.PROJECT_INITIALIZE, project.id)).toEqual({
			success: false,
			data: { success: false, error: "no git" },
			error: "no git",
		});
		expect(calls("autoBuildPath")).toEqual([[project.id, ".workpilot"]]);
	});

	it("says whether a project is initialized and holds the backend source", async () => {
		addProject(dir("app"));
		state.localSource = true;
		expect(await call(IPC_CHANNELS.PROJECT_CHECK_VERSION, "p1")).toEqual({
			success: true,
			data: { isInitialized: true, updateAvailable: false },
		});
		expect(await call(IPC_CHANNELS.PROJECT_HAS_LOCAL_SOURCE, "p1")).toEqual({
			success: true,
			data: true,
		});
	});
});

describe("git handlers on a missing folder", () => {
	it.each([
		[IPC_CHANNELS.GIT_GET_BRANCHES],
		[IPC_CHANNELS.GIT_GET_BRANCHES_WITH_INFO],
		[IPC_CHANNELS.GIT_GET_CURRENT_BRANCH],
		[IPC_CHANNELS.GIT_DETECT_MAIN_BRANCH],
		[IPC_CHANNELS.GIT_CHECK_STATUS],
		[IPC_CHANNELS.GIT_DETECT_PROVIDER],
		[IPC_CHANNELS.GIT_SET_REMOTE],
		[IPC_CHANNELS.GIT_CHECKOUT_BRANCH],
		[IPC_CHANNELS.GIT_INITIALIZE],
	])("%s says the folder does not exist", async (channel) => {
		expect(await call(channel, path.join(root, "gone"), "origin", "")).toEqual({
			success: false,
			error: "Directory does not exist",
		});
	});

	it.each([
		[IPC_CHANNELS.GIT_GET_BRANCHES],
		[IPC_CHANNELS.GIT_GET_BRANCHES_WITH_INFO],
		[IPC_CHANNELS.GIT_GET_CURRENT_BRANCH],
		[IPC_CHANNELS.GIT_DETECT_MAIN_BRANCH],
		[IPC_CHANNELS.GIT_DETECT_PROVIDER],
	])("%s reports an unexpected failure", async (channel) => {
		expect(await call(channel, Symbol("path"))).toMatchObject({ success: false });
	});
});

describe("branches", () => {
	it("lists local branches first, without a remote twin or origin/HEAD", async () => {
		const checkout = clone("app");
		git(checkout, "branch", "zeta");
		expect(await call(IPC_CHANNELS.GIT_GET_BRANCHES, checkout)).toEqual({
			success: true,
			data: ["main", "zeta", "origin/feature/login"],
		});
	});

	it("lists local and remote branches apart, marking the current one", async () => {
		const checkout = clone("app");
		git(checkout, "branch", "alpha");
		const { data } = (await call(IPC_CHANNELS.GIT_GET_BRANCHES_WITH_INFO, checkout)) as {
			data: Array<{ name: string; type: string; isCurrent: boolean }>;
		};
		expect(data.map((b) => [b.name, b.type, b.isCurrent])).toEqual([
			["alpha", "local", false],
			["main", "local", true],
			["origin/feature/login", "remote", false],
			["origin/main", "remote", false],
		]);
	});

	it("finds no branch outside a repository", async () => {
		const plain = dir("plain");
		expect(await call(IPC_CHANNELS.GIT_GET_BRANCHES, plain)).toEqual({ success: true, data: [] });
		expect(await call(IPC_CHANNELS.GIT_GET_BRANCHES_WITH_INFO, plain)).toEqual({
			success: true,
			data: [],
		});
		expect(await call(IPC_CHANNELS.GIT_GET_CURRENT_BRANCH, plain)).toEqual({
			success: true,
			data: null,
		});
		expect(await call(IPC_CHANNELS.GIT_DETECT_MAIN_BRANCH, plain)).toEqual({
			success: true,
			data: null,
		});
	});

	it("names the current branch", async () => {
		expect(await call(IPC_CHANNELS.GIT_GET_CURRENT_BRANCH, repo("app"))).toEqual({
			success: true,
			data: "main",
		});
	});

	it("detects the main branch by its usual name, then by origin/HEAD, then the first", async () => {
		const usual = repo("usual");
		git(usual, "branch", "develop");
		expect((await call(IPC_CHANNELS.GIT_DETECT_MAIN_BRANCH, usual)).data).toBe("main");

		const odd = repo("odd");
		git(odd, "branch", "-m", "main", "stable");
		git(odd, "branch", "aaa");
		git(odd, "update-ref", "refs/remotes/origin/stable", "HEAD");
		git(odd, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/stable");
		expect((await call(IPC_CHANNELS.GIT_DETECT_MAIN_BRANCH, odd)).data).toBe("stable");

		const none = repo("none");
		git(none, "branch", "-m", "main", "zzz");
		git(none, "branch", "bbb");
		expect((await call(IPC_CHANNELS.GIT_DETECT_MAIN_BRANCH, none)).data).toBe("bbb");

		git(none, "update-ref", "refs/remotes/origin/gone", "HEAD");
		git(none, "symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/gone");
		git(none, "branch", "gone");
		git(none, "branch", "-D", "gone");
		expect((await call(IPC_CHANNELS.GIT_DETECT_MAIN_BRANCH, none)).data).toBe("bbb");
	});

	it("passes the git status on", async () => {
		const target = dir("app");
		expect(await call(IPC_CHANNELS.GIT_CHECK_STATUS, target)).toEqual({
			success: true,
			data: { isGitRepo: true, hasCommits: true, path: target },
		});
		state.initFails = true;
		expect(await call(IPC_CHANNELS.GIT_CHECK_STATUS, target)).toEqual({
			success: false,
			error: "git status failed",
		});
	});
});

describe("GIT_CHECKOUT_BRANCH", () => {
	const checkout = (repoPath: string, branch: unknown) =>
		call(IPC_CHANNELS.GIT_CHECKOUT_BRANCH, repoPath, branch);

	it("refuses an empty name and one git would read as an option", async () => {
		const target = repo("app");
		expect(await checkout(target, "  ")).toEqual({
			success: false,
			error: 'Invalid branch name: "  "',
		});
		expect(await checkout(target, "-f")).toEqual({
			success: false,
			error: 'Invalid branch name: "-f"',
		});
	});

	it("passes on git's refusal of a malformed name", async () => {
		const result = await checkout(repo("app"), "a..b");
		expect(result.success).toBe(false);
		expect(String(result.error)).toContain("'a..b' is not a valid branch name");
		expect(git(path.join(root, "app"), "branch", "--show-current")).toBe("main");
	});

	it("switches to a local branch, then creates one that does not exist", async () => {
		const target = repo("app");
		git(target, "branch", "fix");
		expect(await checkout(target, "fix")).toEqual({ success: true, data: "fix" });
		expect(await checkout(target, " brand-new ")).toEqual({ success: true, data: "brand-new" });
	});

	it("checks a remote branch out as the local branch tracking it", async () => {
		const target = clone("app");
		expect(await checkout(target, "origin/feature/login")).toEqual({
			success: true,
			data: "feature/login",
		});
		expect(git(target, "rev-parse", "--abbrev-ref", "feature/login@{upstream}")).toBe(
			"origin/feature/login",
		);
		git(target, "checkout", "-q", "main");
		expect(await checkout(target, "origin/feature/login")).toEqual({
			success: true,
			data: "feature/login",
		});
	});

	it("creates a branch whose name only looks remote", async () => {
		const target = repo("app");
		expect(await checkout(target, "team/topic")).toEqual({ success: true, data: "team/topic" });
	});

	it("returns git's own words when the switch would lose changes", async () => {
		const target = repo("app");
		git(target, "checkout", "-q", "-b", "other");
		writeFileSync(path.join(target, "README.md"), "changed on other\n");
		git(target, "commit", "-q", "-am", "other");
		git(target, "checkout", "-q", "main");
		writeFileSync(path.join(target, "README.md"), "local edit\n");
		const result = await checkout(target, "other");
		expect(result.success).toBe(false);
		expect(String(result.error)).toContain("would be overwritten by checkout");
	});
});

describe("remotes", () => {
	const setRemote = (repoPath: string, name: unknown, url: unknown, previous?: unknown) =>
		call(IPC_CHANNELS.GIT_SET_REMOTE, repoPath, name, url, previous);
	const detect = (repoPath: string) => call(IPC_CHANNELS.GIT_DETECT_PROVIDER, repoPath);

	it("detects the forge of origin first, then of any other remote", async () => {
		const target = repo("app");
		expect(await detect(target)).toEqual({
			success: true,
			data: { provider: "unknown", remoteName: "origin", remoteUrl: undefined },
		});

		git(target, "remote", "add", "mirror", "https://gitlab.com/team/app.git");
		git(target, "remote", "add", "origin", "https://example.test/team/app.git");
		expect((await detect(target)).data).toEqual({
			provider: "gitlab",
			remoteName: "mirror",
			remoteUrl: "https://gitlab.com/team/app.git",
		});

		git(target, "remote", "set-url", "origin", "git@github.com:team/app.git");
		expect((await detect(target)).data).toEqual({
			provider: "github",
			remoteName: "origin",
			remoteUrl: "git@github.com:team/app.git",
		});
	});

	it("names origin, or the first remote, when no forge is known", async () => {
		const target = repo("app");
		git(target, "remote", "add", "backup", "/srv/backup.git");
		expect((await detect(target)).data).toEqual({
			provider: "unknown",
			remoteName: "backup",
			remoteUrl: "/srv/backup.git",
		});
		git(target, "remote", "add", "origin", "https://example.test/a.git");
		expect((await detect(target)).data).toEqual({
			provider: "unknown",
			remoteName: "origin",
			remoteUrl: "https://example.test/a.git",
		});
	});

	it("falls back on the origin URL when the remote listing cannot be read", async () => {
		const target = repo("app");
		// A space in the URL leaves `git remote -v` with no line it can parse
		git(target, "config", "remote.origin.url", "https://bitbucket.org/team/my app.git");
		expect((await detect(target)).data).toEqual({
			provider: "bitbucket",
			remoteName: "origin",
			remoteUrl: "https://bitbucket.org/team/my app.git",
		});
	});

	it("answers unknown outside a repository", async () => {
		expect((await detect(dir("plain"))).data).toEqual({
			provider: "unknown",
			remoteName: "origin",
			remoteUrl: undefined,
		});
	});

	it("refuses a remote name or URL git would misread", async () => {
		const target = repo("app");
		expect(await setRemote(target, "-x", "https://github.com/a/b.git")).toEqual({
			success: false,
			error: 'Invalid remote name: "-x"',
		});
		for (const url of ["--upload-pack=evil", "file:///etc", "has space", "ext::sh"]) {
			expect(await setRemote(target, "origin", url)).toEqual({
				success: false,
				error: `Invalid remote URL: "${url}"`,
			});
		}
		expect(git(target, "remote")).toBe("");
	});

	it("adds, changes, renames and removes a remote, forgetting the cached forge", async () => {
		const target = repo("app");
		expect(await setRemote(target, "  ", "https://github.com/team/app.git")).toEqual({
			success: true,
			data: {
				provider: "github",
				remoteName: "origin",
				remoteUrl: "https://github.com/team/app.git",
			},
		});
		await setRemote(target, "origin", "git@gitlab.com:team/app.git");
		expect(git(target, "remote", "get-url", "origin")).toBe("git@gitlab.com:team/app.git");

		await setRemote(target, "upstream", "ssh://git@gitlab.com/team/app.git", "origin");
		expect(git(target, "remote")).toBe("upstream");
		expect(git(target, "remote", "get-url", "upstream")).toBe(
			"ssh://git@gitlab.com/team/app.git",
		);

		await setRemote(target, "upstream", "  ");
		expect(git(target, "remote")).toBe("");
		await setRemote(target, "upstream", "");
		expect(calls("forgetRemotes")).toHaveLength(5);
		expect(calls("forgetRemotes")[0]).toEqual([target]);
	});

	it("adds a second remote instead of renaming onto a name already taken", async () => {
		const target = repo("app");
		git(target, "remote", "add", "origin", "C:\\repos\\app.git");
		git(target, "remote", "add", "fork", "/srv/fork.git");
		await setRemote(target, "fork", "/srv/new-fork.git", "origin");
		expect(git(target, "remote").split("\n")).toEqual(["fork", "origin"]);
		expect(git(target, "remote", "get-url", "fork")).toBe("/srv/new-fork.git");
		await setRemote(target, "other", "git://example.test/app.git", "-bad");
		expect(git(target, "remote").split("\n")).toEqual(["fork", "origin", "other"]);
	});

	it("passes git's own refusal on", async () => {
		const result = await setRemote(dir("plain"), "origin", "https://github.com/a/b.git");
		expect(result.success).toBe(false);
		expect(String(result.error)).toContain("not a git repository");
	});
});

describe("GIT_INITIALIZE", () => {
	it("refuses an identity it would not write to the git config", async () => {
		expect(
			await call(IPC_CHANNELS.GIT_INITIALIZE, dir("app"), undefined, {
				name: "Eve\n[core]",
				email: "eve@example.test",
			}),
		).toEqual({ success: false, error: "Invalid git name or email" });
		expect(calls("initializeGit")).toEqual([]);
	});

	it("initializes with the checked identity, or none", async () => {
		const target = dir("app");
		const remote = { url: "https://github.com/a/b.git", name: "origin" };
		expect(
			await call(IPC_CHANNELS.GIT_INITIALIZE, target, remote, {
				name: " Ada ",
				email: "ada@example.test",
			}),
		).toEqual({ success: true, data: { success: true }, error: undefined });
		await call(IPC_CHANNELS.GIT_INITIALIZE, target);
		expect(calls("initializeGit")).toEqual([
			[target, remote, { name: "Ada", email: "ada@example.test" }],
			[target, undefined, undefined],
		]);
		state.initFails = true;
		expect(await call(IPC_CHANNELS.GIT_INITIALIZE, target)).toEqual({
			success: false,
			error: "git missing",
		});
	});
});
