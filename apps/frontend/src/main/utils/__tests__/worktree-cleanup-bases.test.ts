/**
 * @vitest-environment node
 *
 * Which worktree folders cleanupWorktree accepts, on a real git repository:
 * one under `.workpilot/worktrees/tasks/` or the legacy `.worktrees/` (which
 * findTaskWorktree also returns), never the base folder itself nor a folder
 * elsewhere in the project.
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../cli-tool-manager", () => ({ getToolPath: (tool: string) => tool }));

import { cleanupWorktree } from "../worktree-cleanup";

let project: string;
const git = (cwd: string, ...args: string[]) =>
	execFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });

beforeEach(() => {
	project = mkdtempSync(path.join(tmpdir(), "wp-cleanup-"));
	git(project, "init", "-q", "-b", "main");
	git(project, "config", "user.email", "test@example.invalid");
	git(project, "config", "user.name", "Test");
	git(project, "config", "commit.gpgsign", "false");
	writeFileSync(path.join(project, "README.md"), "x\n", "utf-8");
	git(project, "add", "README.md");
	git(project, "commit", "-q", "-m", "init");
});

afterEach(() => {
	rmSync(project, { recursive: true, force: true });
});

const addWorktree = (relative: string, branch: string) => {
	const dir = path.join(project, relative);
	mkdirSync(path.dirname(dir), { recursive: true });
	git(project, "worktree", "add", "-q", "-b", branch, dir);
	return dir;
};

describe("cleanupWorktree accepted folders", () => {
	it("removes a worktree of the legacy .worktrees folder, and its branch", async () => {
		const dir = addWorktree(path.join(".worktrees", "001-x"), "workpilot/001-x");

		const result = await cleanupWorktree({ worktreePath: dir, projectPath: project, specId: "001-x" });

		expect(result.success).toBe(true);
		expect(existsSync(dir)).toBe(false);
		expect(git(project, "branch", "--list", "workpilot/001-x").trim()).toBe("");
	});

	it("removes a worktree of the current tasks folder", async () => {
		const dir = addWorktree(path.join(".workpilot", "worktrees", "tasks", "002-y"), "workpilot/002-y");

		const result = await cleanupWorktree({ worktreePath: dir, projectPath: project, specId: "002-y" });

		expect(result.success).toBe(true);
		expect(existsSync(dir)).toBe(false);
	});

	it("refuses a base folder itself and a folder elsewhere in the project", async () => {
		for (const relative of [".worktrees", path.join(".workpilot", "worktrees", "tasks"), "src"]) {
			const dir = path.join(project, relative);
			mkdirSync(dir, { recursive: true });

			const result = await cleanupWorktree({ worktreePath: dir, projectPath: project, specId: "001-x" });

			expect(result).toEqual({ success: false, warnings: ["Invalid worktree path"] });
			expect(existsSync(dir)).toBe(true);
		}
	});
});
