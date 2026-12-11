import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pushLfsObjects, usesGitLfs } from "../git-lfs-push";

describe("pushLfsObjects", () => {
	let worktree: string;

	beforeEach(() => {
		worktree = mkdtempSync(path.join(tmpdir(), "wp-lfs-"));
	});

	afterEach(() => rmSync(worktree, { recursive: true, force: true }));

	it("uploads the branch's LFS objects when the worktree uses LFS", async () => {
		writeFileSync(path.join(worktree, ".gitattributes"), "*.png filter=lfs diff=lfs merge=lfs -text\n");
		const run = vi.fn(async () => "");
		await pushLfsObjects(run, worktree, "origin", "feature", 1000);
		expect(usesGitLfs(worktree)).toBe(true);
		expect(run).toHaveBeenCalledWith(worktree, ["lfs", "push", "origin", "feature"], 1000);
	});

	it("does nothing in a worktree without LFS", async () => {
		writeFileSync(path.join(worktree, ".gitattributes"), "*.sh text eol=lf\n");
		const run = vi.fn(async () => "");
		await pushLfsObjects(run, worktree, "origin", "feature", 1000);
		expect(run).not.toHaveBeenCalled();
		rmSync(path.join(worktree, ".gitattributes"));
		expect(usesGitLfs(worktree)).toBe(false);
	});

	it("stops the push when the upload fails, as the hook did", async () => {
		writeFileSync(path.join(worktree, ".gitattributes"), "*.bin filter=lfs\n");
		const run = vi.fn(async () => {
			throw new Error("batch request failed");
		});
		await expect(pushLfsObjects(run, worktree, "origin", "feature", 1000)).rejects.toThrow("batch request failed");
	});
});
