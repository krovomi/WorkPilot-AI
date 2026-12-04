// @vitest-environment node
/**
 * Removing a task's worktree on a real repository: the folder deleted again
 * after a lock, a removal that never succeeds, git's references pruned, the
 * branch deleted, and the task's pull request closed with `gh`. Every
 * failure after the folder is gone is a warning, not a failure. `gh` is a
 * stand-in; the folder removal can be made to fail.
 */
import { execFileSync as realExecFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	gh: [] as string[][],
	ghFails: false,
	/** The next folder removals that fail, with what they throw. */
	rmFailures: [] as unknown[],
}));

vi.mock("../../cli-tool-manager", () => ({ getToolPath: (tool: string) => tool }));
vi.mock("node:child_process", async () => {
	const actual = await vi.importActual<typeof import("node:child_process")>("node:child_process");
	return {
		...actual,
		execFileSync: (file: string, args: string[], options: object) => {
			if (file !== "gh") return actual.execFileSync(file, args, options);
			world.gh.push(args);
			if (world.ghFails) throw new Error("no such pull request");
			return "";
		},
	};
});
vi.mock("node:fs/promises", async () => {
	const actual = await vi.importActual<typeof import("node:fs/promises")>("node:fs/promises");
	return {
		...actual,
		rm: async (...args: Parameters<typeof actual.rm>) => {
			if (world.rmFailures.length > 0) throw world.rmFailures.shift();
			return actual.rm(...args);
		},
	};
});

import { cleanupWorktree } from "../worktree-cleanup";

let project: string;

const git = (cwd: string, ...args: string[]) =>
	realExecFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "ignore"] }).trim();
const worktreeOf = (specId: string) => path.join(project, ".workpilot", "worktrees", "tasks", specId);

function repository(): void {
	git(project, "init", "-q", "-b", "main");
	writeFileSync(path.join(project, "README.md"), "hello");
	git(project, "add", "README.md");
	git(project, "commit", "-q", "-m", "first");
}

function worktree(specId: string): string {
	const dir = worktreeOf(specId);
	git(project, "worktree", "add", "-q", "-b", `workpilot/${specId}`, dir);
	return dir;
}

beforeEach(() => {
	project = mkdtempSync(path.join(tmpdir(), "wt-cleanup-"));
	vi.stubEnv("GIT_AUTHOR_NAME", "Test");
	vi.stubEnv("GIT_AUTHOR_EMAIL", "test@example.invalid");
	vi.stubEnv("GIT_COMMITTER_NAME", "Test");
	vi.stubEnv("GIT_COMMITTER_EMAIL", "test@example.invalid");
	world.gh = [];
	world.ghFails = false;
	world.rmFailures = [];
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllEnvs();
	rmSync(project, { recursive: true, force: true });
});

describe("cleanupWorktree", () => {
	it("deletes the folder again after a lock, deletes the branch and closes the pull request", async () => {
		repository();
		const dir = worktree("001-done");
		world.rmFailures = [new Error("EBUSY: resource busy")];

		const result = await cleanupWorktree({
			worktreePath: dir,
			projectPath: project,
			specId: "001-done",
			prUrl: "https://github.com/o/r/pull/42",
			retryDelay: 1,
		});

		expect(result).toEqual({
			success: true,
			branch: "workpilot/001-done",
			autoCommitted: false,
			prClosed: true,
			closedPrNumber: 42,
			warnings: [],
		});
		expect(existsSync(dir)).toBe(false);
		expect(git(project, "branch", "--list", "workpilot/001-done")).toBe("");
		expect(world.gh).toEqual([
			["pr", "close", "42", "--delete-branch", "--comment", "Tâche supprimée depuis WorkPilot — PR fermée automatiquement."],
		]);
		expect(console.warn).toHaveBeenCalledWith(
			"[WORKTREE_CLEANUP] Directory deletion attempt 1/3 failed, retrying in 1ms: EBUSY: resource busy",
		);
	});

	it("fails, keeping its warnings, when the folder never goes", async () => {
		repository();
		const dir = worktree("002-locked");
		world.rmFailures = ["locked", "locked"];

		const result = await cleanupWorktree({
			worktreePath: dir,
			projectPath: project,
			specId: "002-locked",
			maxRetries: 2,
			retryDelay: 1,
		});

		expect(result).toEqual({
			success: false,
			branch: "workpilot/002-locked",
			autoCommitted: false,
			warnings: ["Directory deletion failed: locked"],
		});
		expect(existsSync(dir)).toBe(true);
	});

	it("falls back on the naming convention for a folder already gone, and warns on what it could not clean", async () => {
		mkdirSync(path.join(project, ".workpilot", "worktrees", "tasks"), { recursive: true });
		world.ghFails = true;

		const result = await cleanupWorktree({
			worktreePath: worktreeOf("003-gone"),
			projectPath: project,
			specId: "003-gone",
			prUrl: "https://github.com/o/r/pull/7",
		});

		expect(result.success).toBe(true);
		expect(result.branch).toBe("auto-claude/003-gone");
		expect(result.prClosed).toBe(false);
		expect(result.warnings).toEqual([
			expect.stringMatching(/^Worktree prune failed: /),
			expect.stringMatching(/^Branch deletion failed: /),
			"PR close failed (#7): no such pull request",
		]);
		expect(console.warn).toHaveBeenCalledWith("[WORKTREE_CLEANUP] Worktree directory already deleted");
	});

	it("closes no pull request from a link that names none", async () => {
		repository();
		const result = await cleanupWorktree({
			worktreePath: worktreeOf("004-nolink"),
			projectPath: project,
			specId: "004-nolink",
			deleteBranch: false,
			prUrl: "https://github.com/o/r/issues/7",
		});
		expect(result.warnings).toEqual(["Invalid PR URL: https://github.com/o/r/issues/7"]);
		expect(world.gh).toEqual([]);
	});
});
