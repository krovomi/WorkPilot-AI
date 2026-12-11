/**
 * @vitest-environment node
 *
 * One read of a task's changes on a real git repository: committed,
 * staged, unstaged and untracked files against the merge-base, which ones
 * are not committed yet, hidden paths left out, and a git failure thrown.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isWindows } from "../../platform";
import { countFileLines, makeRunGit, readTaskChanges } from "../read-changes";

let repo: string;
const runGit = makeRunGit("git");

function git(...args: string[]): string {
	return execFileSync("git", args, { cwd: repo, encoding: "utf-8" }).trim();
}

function write(file: string, content: string | Buffer): void {
	mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
	writeFileSync(path.join(repo, file), content);
}

beforeEach(() => {
	repo = mkdtempSync(path.join(tmpdir(), "wp-task-changes-"));
	git("init", "-q", "-b", "main");
	git("config", "core.autocrlf", "false");
	git("config", "user.email", "test@example.invalid");
	git("config", "user.name", "Test");
	git("config", "commit.gpgsign", "false");
	write("keep.cs", "a\nb\nc\n");
	write("old.cs", "class Old {}\nline\nline\nline\n");
	git("add", ".");
	git("commit", "-q", "-m", "init");
	git("checkout", "-q", "-b", "workpilot/001-task");
});

afterEach(() => {
	rmSync(repo, { recursive: true, force: true });
});

describe("readTaskChanges", () => {
	it("lists committed, unstaged, staged and untracked changes", async () => {
		write("src/Committed.cs", "x\ny\n");
		git("add", "src/Committed.cs");
		git("commit", "-q", "-m", "subtask 1");
		write("keep.cs", "a\nB\nc\nd\n");
		write("staged.ts", "s\n");
		git("add", "staged.ts");
		write("tests/New.cs", "t1\nt2\nt3");

		const { files, truncated } = await readTaskChanges({
			worktreePath: repo,
			baseRef: "main",
			runGit,
		});

		expect(truncated).toBe(false);
		expect(files).toEqual([
			{ path: "keep.cs", status: "modified", additions: 2, deletions: 1, uncommitted: true },
			{ path: "src/Committed.cs", status: "added", additions: 2, deletions: 0, uncommitted: false },
			{ path: "staged.ts", status: "added", additions: 1, deletions: 0, uncommitted: true },
			{ path: "tests/New.cs", status: "added", additions: 3, deletions: 0, uncommitted: true },
		]);
	});

	it("reports a rename and a deletion, and hides what it is told to", async () => {
		git("mv", "old.cs", "renamed.cs");
		git("rm", "-q", "keep.cs");
		git("commit", "-q", "-m", "move");
		write(".workpilot/specs/plan.json", "{}");
		write("bin/Debug/app.dll", "x");

		const { files } = await readTaskChanges({
			worktreePath: repo,
			baseRef: "main",
			runGit,
			isHidden: (p) => p.startsWith(".workpilot/") || p.startsWith("bin/"),
		});

		expect(files).toEqual([
			{ path: "keep.cs", status: "deleted", additions: 0, deletions: 3, uncommitted: false },
			{
				path: "renamed.cs",
				oldPath: "old.cs",
				status: "renamed",
				additions: 0,
				deletions: 0,
				uncommitted: false,
			},
		]);
	});

	it("is empty when the task changed nothing", async () => {
		expect(
			(await readTaskChanges({ worktreePath: repo, baseRef: "main", runGit })).files,
		).toEqual([]);
	});

	it("throws when the base is unknown, never answering an empty list", async () => {
		await expect(
			readTaskChanges({ worktreePath: repo, baseRef: "no-such-branch", runGit }),
		).rejects.toThrow();
	});
});

describe("countFileLines", () => {
	it("counts lines with or without a final newline, and spots binaries", () => {
		write("a.txt", "1\n2\n");
		write("b.txt", "1\n2");
		write("e.txt", "");
		write("c.bin", Buffer.from([1, 0, 2]));
		expect(countFileLines(path.join(repo, "a.txt"))).toEqual({ additions: 2, binary: false });
		expect(countFileLines(path.join(repo, "b.txt"))).toEqual({ additions: 2, binary: false });
		expect(countFileLines(path.join(repo, "e.txt"))).toEqual({ additions: 0, binary: false });
		expect(countFileLines(path.join(repo, "c.bin"))).toEqual({ additions: 0, binary: true });
	});

	it("gives up on a missing or too big file", () => {
		write("big.txt", "x".repeat(600 * 1024));
		expect(countFileLines(path.join(repo, "missing.txt"))).toBeNull();
		expect(countFileLines(path.join(repo, "big.txt"))).toBeNull();
	});

	it.skipIf(isWindows())("lists a link without reading what it points to", () => {
		const outside = mkdtempSync(path.join(tmpdir(), "wp-outside-"));
		try {
			writeFileSync(path.join(outside, "notes.txt"), "1\n2\n3\n");
			symlinkSync(path.join(outside, "notes.txt"), path.join(repo, "link.txt"));
			symlinkSync(outside, path.join(repo, "dir-link"));
			expect(countFileLines(path.join(repo, "link.txt"))).toBeNull();
			expect(countFileLines(path.join(repo, "dir-link"))).toBeNull();
		} finally {
			rmSync(outside, { recursive: true, force: true });
		}
	});
});
