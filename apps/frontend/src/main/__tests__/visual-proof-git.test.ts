import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../app-logger", () => ({ logger: { warn: vi.fn() } }));

import { commitAndPushArtifacts, getChangedFiles, getCurrentBranch } from "../visual-proof-git";

describe("visual proof git", () => {
	let base: string;
	let repo: string;

	const git = (cwd: string, ...args: string[]) =>
		execFileSync("git", args, { cwd, encoding: "utf-8", stdio: "pipe" }).trim();

	function commit(file: string): void {
		writeFileSync(path.join(repo, file), `${file}\n`);
		git(repo, "add", file);
		git(repo, "commit", "-q", "-m", file);
	}

	beforeEach(() => {
		base = mkdtempSync(path.join(tmpdir(), "wp-proof-git-"));
		repo = path.join(base, "repo");
		execFileSync("git", ["init", "-q", "--initial-branch", "develop", repo]);
		git(repo, "config", "user.email", "test@example.com");
		git(repo, "config", "user.name", "Test");
		git(repo, "config", "commit.gpgSign", "false");
		commit("readme.md");
	});

	afterEach(() => rmSync(base, { recursive: true, force: true }));

	it("names the task branch, or nothing outside a repository", async () => {
		expect(await getCurrentBranch(repo)).toBe("develop");
		expect(await getCurrentBranch(base)).toBeNull();
	});

	it("lists the files changed since the default branch", async () => {
		const remote = path.join(base, "remote.git");
		execFileSync("git", ["init", "-q", "--bare", remote]);
		git(repo, "remote", "add", "origin", remote);
		git(repo, "push", "-q", "origin", "develop");
		git(repo, "checkout", "-q", "-b", "task");
		commit("feature.ts");
		expect(await getChangedFiles(repo)).toEqual(["feature.ts"]);
	});

	it("falls back to the work not committed yet without a default branch", async () => {
		writeFileSync(path.join(repo, "readme.md"), "changed\n");
		expect(await getChangedFiles(repo)).toEqual(["readme.md"]);
	});

	it("looks further back when the task has no commit of its own yet", async () => {
		const remote = path.join(base, "remote.git");
		execFileSync("git", ["init", "-q", "--bare", remote]);
		git(repo, "remote", "add", "origin", remote);
		git(repo, "push", "-q", "origin", "develop");
		writeFileSync(path.join(repo, "readme.md"), "changed\n");
		expect(await getChangedFiles(repo)).toEqual(["readme.md"]);
	});

	it("commits the captures and pushes them to the task branch", async () => {
		const remote = path.join(base, "remote.git");
		execFileSync("git", ["init", "-q", "--bare", remote]);
		git(repo, "remote", "add", "origin", remote);
		writeFileSync(path.join(repo, "shot.png"), "png\n");
		const sha = await commitAndPushArtifacts(repo, "shot.png", "001-spec");
		expect(sha).toBe(git(repo, "rev-parse", "HEAD"));
		expect(git(remote, "rev-parse", "develop")).toBe(sha);
	});

	it("commits without pushing in a repository that had no commit", async () => {
		const empty = path.join(base, "empty");
		execFileSync("git", ["init", "-q", empty]);
		git(empty, "config", "user.email", "test@example.com");
		git(empty, "config", "user.name", "Test");
		git(empty, "config", "commit.gpgSign", "false");
		writeFileSync(path.join(empty, "shot.png"), "png\n");
		const sha = await commitAndPushArtifacts(empty, "shot.png", "001-spec");
		expect(sha).toBe(git(empty, "rev-parse", "HEAD"));
	});

	it("gives an empty list when git reads nothing", async () => {
		expect(await getChangedFiles(base)).toEqual([]);
	});
});
