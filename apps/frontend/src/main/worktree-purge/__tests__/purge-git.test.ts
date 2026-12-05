// @vitest-environment node
/**
 * The purge's own checks on a real disk: git tells whether a worktree holds
 * changes no commit has (WorkPilot's files aside, an unreadable one counts as
 * changed), the size skips what it cannot read, and the default removal
 * deletes the card's microVM only once the worktree is gone.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../../shared/types";

const world = vi.hoisted(() => ({
	cleanup: vi.fn(),
	microvm: vi.fn(),
}));

vi.mock("../../cli-tool-manager", () => ({ getToolPath: () => "git" }));
vi.mock("../../utils/worktree-cleanup", () => ({ cleanupWorktree: world.cleanup }));
vi.mock("../../microvm/sbx", () => ({ removeTaskMicrovm: world.microvm }));

import { directorySize, hasUncommittedChanges, purgeWorktrees } from "../purge";

let root: string;

const git = (cwd: string, ...args: string[]) => execFileSync("git", args, { cwd, stdio: "ignore" });

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "purge-git-"));
	vi.stubEnv("GIT_AUTHOR_NAME", "Test");
	vi.stubEnv("GIT_AUTHOR_EMAIL", "test@example.invalid");
	vi.stubEnv("GIT_COMMITTER_NAME", "Test");
	vi.stubEnv("GIT_COMMITTER_EMAIL", "test@example.invalid");
	world.cleanup.mockReset();
	world.microvm.mockReset().mockResolvedValue(undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

describe("hasUncommittedChanges", () => {
	it("is false for a clean worktree and for WorkPilot's own files, true for anything else", async () => {
		const repo = path.join(root, "repo");
		mkdirSync(repo);
		git(repo, "init", "-q");
		writeFileSync(path.join(repo, "a.txt"), "a");
		git(repo, "add", "a.txt");
		git(repo, "commit", "-q", "-m", "first");
		expect(await hasUncommittedChanges(repo)).toBe(false);

		mkdirSync(path.join(repo, ".workpilot"));
		writeFileSync(path.join(repo, ".workpilot", "plan.json"), "{}");
		writeFileSync(path.join(repo, ".workpilot-allowlist"), "");
		expect(await hasUncommittedChanges(repo)).toBe(false);

		writeFileSync(path.join(repo, "a.txt"), "changed");
		expect(await hasUncommittedChanges(repo)).toBe(true);
	});

	it("counts a folder git cannot read as changed", async () => {
		expect(await hasUncommittedChanges(path.join(root, "missing"))).toBe(true);
	});
});

describe("directorySize", () => {
	it("adds the files of every folder, and answers 0 for a folder it cannot read", async () => {
		mkdirSync(path.join(root, "w", "deep"), { recursive: true });
		writeFileSync(path.join(root, "w", "one"), "x".repeat(10));
		writeFileSync(path.join(root, "w", "deep", "two"), "x".repeat(5));
		expect(await directorySize(path.join(root, "w"))).toBe(15);
		expect(await directorySize(path.join(root, "nothing"))).toBe(0);
	});
});

describe("the default removal", () => {
	const card = { id: "001-done", specId: "001-done", title: "Done", status: "done", metadata: {} } as unknown as Task;
	const worktreeOf = () => path.join(root, ".workpilot", "worktrees", "tasks", "001-done");

	beforeEach(() => {
		const repo = worktreeOf();
		mkdirSync(repo, { recursive: true });
		git(repo, "init", "-q");
		writeFileSync(path.join(repo, "a.txt"), "abc");
		git(repo, "add", "a.txt");
		git(repo, "commit", "-q", "-m", "first");
	});

	it("removes the worktree and its branch, then the card's microVM", async () => {
		world.cleanup.mockResolvedValue({ success: true, warnings: [] });
		const project = { id: "p", path: root } as unknown as Project;
		const [outcome] = await purgeWorktrees(project, [card], ["001-done"]);
		expect(outcome).toMatchObject({ specId: "001-done", purged: true });
		expect(outcome.bytes).toBeGreaterThan(0);
		expect(world.cleanup).toHaveBeenCalledWith({
			worktreePath: worktreeOf(),
			projectPath: root,
			specId: "001-done",
			deleteBranch: true,
			logPrefix: "[WorktreePurge]",
		});
		expect(world.microvm).toHaveBeenCalledWith(worktreeOf());
	});

	it("keeps the microVM of a worktree it could not remove, and says why", async () => {
		world.cleanup.mockResolvedValue({ success: false, warnings: ["branch in use", "folder locked"] });
		const project = { id: "p", path: root } as unknown as Project;
		expect(await purgeWorktrees(project, [card], ["001-done"])).toEqual([
			{ specId: "001-done", purged: false, bytes: 0, error: "failed", message: "branch in use folder locked" },
		]);
		expect(world.microvm).not.toHaveBeenCalled();

		world.cleanup.mockResolvedValue({ success: false, warnings: [] });
		expect((await purgeWorktrees(project, [card], ["001-done"]))[0].message).toBeUndefined();
	});
});
