/**
 * Setting a project up for WorkPilot with real git in temp folders: the git
 * status read before a build, the first commit and remote made for a user who
 * has none, the `.gitignore` entries, and the project `.env` kept out of git.
 *
 * Git reads a global config of the test's own (`GIT_CONFIG_GLOBAL`), so the
 * machine's identity and defaults never leak in.
 */
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Initializer = typeof import("../project-initializer");
let init: Initializer;

let root: string;
let project: string;
let globalConfig: string;

const git = (args: string[], cwd = project) =>
	execFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] }).trim();

function config(lines: string[]): void {
	writeFileSync(globalConfig, `${lines.join("\n")}\n`);
}

const IDENTITY = ["[user]", "\tname = Test", "\temail = test@example.com"];
const DEFAULTS = ["[init]", "\tdefaultBranch = main", "[user]", "\tuseConfigOnly = true"];

function repoWithCommit(): void {
	git(["init"]);
	writeFileSync(path.join(project, "README.md"), "# test\n");
	git(["add", "-A"]);
	git(["commit", "-m", "first"]);
}

beforeAll(async () => {
	// The module reads DEBUG once, when it loads: its debug lines are printed here.
	vi.stubEnv("DEBUG", "true");
	vi.resetModules();
	init = await import("../project-initializer");
	vi.unstubAllEnvs();
});

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "wp-init-git-")));
	project = path.join(root, "project");
	mkdirSync(project);
	globalConfig = path.join(root, "gitconfig");
	config([...DEFAULTS, ...IDENTITY]);
	vi.stubEnv("GIT_CONFIG_GLOBAL", globalConfig);
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	for (const name of ["GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "EMAIL"]) {
		vi.stubEnv(name, undefined);
	}
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe("the git status before a build", () => {
	it("tells a folder, a repository without commits and a repository with one apart", async () => {
		const notRepo = {
			isGitRepo: false,
			hasCommits: false,
			currentBranch: null,
			error: 'Not a git repository. Please run "git init" to initialize git.',
		};
		expect(init.checkGitStatus(project)).toEqual(notRepo);
		expect(await init.checkGitStatusAsync(project)).toEqual(notRepo);

		git(["init"]);
		const empty = {
			isGitRepo: true,
			hasCommits: false,
			currentBranch: null,
			error: "Git repository has no commits. Please make an initial commit first.",
		};
		expect(init.checkGitStatus(project)).toEqual(empty);
		expect(await init.checkGitStatusAsync(project)).toEqual(empty);

		writeFileSync(path.join(project, "a.txt"), "a");
		git(["add", "-A"]);
		git(["commit", "-m", "first"]);
		const ready = { isGitRepo: true, hasCommits: true, currentBranch: "main" };
		expect(init.checkGitStatus(project)).toEqual(ready);
		expect(await init.checkGitStatusAsync(project)).toEqual(ready);
	});
});

describe("setting git up for the user", () => {
	it("creates the repository and its first commit, saving the identity the user typed", () => {
		config(DEFAULTS);
		writeFileSync(path.join(project, "app.py"), "print('hi')\n");
		const result = init.initializeGit(project, undefined, { name: "Ada", email: "ada@example.com" });
		expect(result).toEqual({ success: true });
		expect(git(["log", "--format=%an <%ae> %s"])).toBe("Ada <ada@example.com> Initial commit");
		expect(git(["status", "--porcelain"])).toBe("");
		expect(readFileSync(globalConfig, "utf-8")).toContain("ada@example.com");
	});

	it("stops with a blocker when git does not know who commits", () => {
		config(DEFAULTS);
		writeFileSync(path.join(project, "app.py"), "");
		expect(init.initializeGit(project)).toEqual({
			success: false,
			blocker: "git-identity-missing",
			error: "Git does not know your name and email yet, so it cannot create the first commit.",
		});
	});

	it("commits nothing in a clean repository that already has commits", () => {
		repoWithCommit();
		config(DEFAULTS);
		expect(init.initializeGit(project)).toEqual({ success: true });
		expect(git(["rev-list", "--count", "HEAD"])).toBe("1");
	});

	it("commits what changed in a repository that has commits", () => {
		repoWithCommit();
		writeFileSync(path.join(project, "new.txt"), "x");
		expect(init.initializeGit(project)).toEqual({ success: true });
		expect(git(["log", "-1", "--format=%s"])).toBe("Initial commit");
	});

	it("adds the remote, updates a different one, and tracks main when the remote has it", () => {
		repoWithCommit();
		expect(init.initializeGit(project, { url: "https://example.com/a.git" })).toEqual({ success: true });
		expect(git(["remote", "get-url", "origin"])).toBe("https://example.com/a.git");

		init.initializeGit(project, { url: "https://example.com/a.git" });
		expect(git(["remote"])).toBe("origin");

		git(["update-ref", "refs/remotes/upstream/main", "HEAD"]);
		git(["remote", "add", "upstream", "https://example.com/old.git"]);
		expect(init.initializeGit(project, { url: "https://example.com/b.git", name: "upstream" })).toEqual({ success: true });
		expect(git(["remote", "get-url", "upstream"])).toBe("https://example.com/b.git");
		expect(git(["config", "branch.main.remote"])).toBe("upstream");
	});

	it("still succeeds when the remote cannot be added", () => {
		repoWithCommit();
		expect(init.initializeGit(project, { url: "https://example.com/a.git", name: "bad name" })).toEqual({ success: true });
		expect(git(["remote"])).toBe("");
	});

	it("reports the git error when the folder is gone", () => {
		const result = init.initializeGit(path.join(root, "gone"));
		expect(result.success).toBe(false);
		expect(result.error).toEqual(expect.any(String));
	});
});

describe("the .gitignore of an initialized project", () => {
	it("gets only the missing entries, after a newline the file lacked", () => {
		repoWithCommit();
		writeFileSync(path.join(project, ".gitignore"), "node_modules\n.workpilot\nbuild_output.txt/");
		expect(init.initializeProject(project)).toEqual({ success: true });
		expect(readFileSync(path.join(project, ".gitignore"), "utf-8")).toBe(
			"node_modules\n.workpilot\nbuild_output.txt/\n\n# WorkPilot AI local files\n.claude_settings.json\n.workpilot-security.json\n.workpilot-status\n",
		);
		for (const dir of ["specs", "ideation", "insights", "roadmap"]) {
			expect(existsSync(path.join(project, ".workpilot", dir, ".gitkeep"))).toBe(true);
		}
	});

	it("is left alone when it already has every entry", () => {
		repoWithCommit();
		const content = ".workpilot/\n.claude_settings.json\n.workpilot-security.json\n.workpilot-status\nbuild_output.txt\n";
		writeFileSync(path.join(project, ".gitignore"), content);
		expect(init.initializeProject(project)).toEqual({ success: true });
		expect(readFileSync(path.join(project, ".gitignore"), "utf-8")).toBe(content);
	});

	it("makes the initialization fail when it cannot be read", () => {
		repoWithCommit();
		mkdirSync(path.join(project, ".gitignore"));
		const result = init.initializeProject(project);
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/EISDIR|illegal operation/i);
	});
});

describe("the project .env", () => {
	it("is added to .gitignore once, and only inside a repository", async () => {
		expect(await init.ensureProjectEnvIgnored(project, ".workpilot")).toBe(false);
		expect(existsSync(path.join(project, ".gitignore"))).toBe(false);

		repoWithCommit();
		expect(await init.ensureProjectEnvIgnored(project, ".workpilot//")).toBe(true);
		expect(readFileSync(path.join(project, ".gitignore"), "utf-8")).toBe("# WorkPilot AI local files\n.workpilot/.env\n");
		expect(await init.ensureProjectEnvIgnored(project, ".workpilot")).toBe(false);
	});

	it("is reported, not thrown, when .gitignore cannot be written", async () => {
		repoWithCommit();
		mkdirSync(path.join(project, ".gitignore"));
		expect(await init.ensureProjectEnvIgnored(project, ".workpilot")).toBe(false);
		expect(console.warn).toHaveBeenCalledWith(
			"[ProjectInitializer] Could not add the project .env to .gitignore:",
			expect.any(String),
		);
	});

	it("is checked at startup for each project that has one on disk", async () => {
		repoWithCommit();
		const other = path.join(root, "other");
		mkdirSync(other);
		git(["init"], other);
		mkdirSync(path.join(project, ".workpilot"));
		writeFileSync(path.join(project, ".workpilot", ".env"), "KEY=sk-test-0000\n");
		await init.ensureProjectEnvFilesIgnored([
			{ path: other },
			{ path: other, autoBuildPath: ".workpilot" },
			{ path: project, autoBuildPath: ".workpilot" },
		]);
		expect(readFileSync(path.join(project, ".gitignore"), "utf-8")).toContain(".workpilot/.env");
		expect(existsSync(path.join(other, ".gitignore"))).toBe(false);
	});
});

describe("what the project folder holds", () => {
	it("tells the backend's own sources and an initialized project", () => {
		expect(init.hasLocalSource(project)).toBe(false);
		mkdirSync(path.join(project, "apps", "backend", "runners"), { recursive: true });
		expect(init.hasLocalSource(project)).toBe(false);
		writeFileSync(path.join(project, "apps", "backend", "runners", "spec_runner.py"), "");
		expect(init.hasLocalSource(project)).toBe(true);

		expect(init.isInitialized(project)).toBe(false);
		expect(init.getAutoBuildPath(project)).toBeNull();
		mkdirSync(path.join(project, ".workpilot"));
		expect(init.isInitialized(project)).toBe(true);
		expect(init.getAutoBuildPath(project)).toBe(".workpilot");
	});
});
