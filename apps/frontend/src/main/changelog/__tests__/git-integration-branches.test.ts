/**
 * The changelog's branch list, read from real git repositories: a clone of a
 * bare repository (so `origin/HEAD` exists), a second remote, local branches
 * whose names hold a slash or the word HEAD, and a detached HEAD.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../cli-tool-manager", () => ({ getToolPath: () => "git" }));

import { getBranches } from "../git-integration";

let root: string;

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf-8", stdio: "pipe" }).trim();
}

/** A bare repository with `main` and `release/2.0`, cloned into `work`. */
function clone(): string {
	const seed = path.join(root, "seed");
	git(root, "init", "-q", "-b", "main", seed);
	git(seed, "commit", "-q", "--allow-empty", "-m", "first");
	git(seed, "branch", "release/2.0");
	const bare = path.join(root, "origin.git");
	git(root, "clone", "-q", "--bare", seed, bare);
	const work = path.join(root, "work");
	git(root, "clone", "-q", bare, work);
	return work;
}

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "changelog-branches-")));
	vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(root, "gitconfig"));
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	// No URL rewriting from the environment: remotes stay as written
	vi.stubEnv("GIT_CONFIG_COUNT", "0");
	vi.stubEnv("LC_ALL", "C");
	vi.stubEnv("LANGUAGE", "C");
	vi.stubEnv("GIT_AUTHOR_NAME", "Test");
	vi.stubEnv("GIT_AUTHOR_EMAIL", "test@example.test");
	vi.stubEnv("GIT_COMMITTER_NAME", "Test");
	vi.stubEnv("GIT_COMMITTER_EMAIL", "test@example.test");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

describe("getBranches", () => {
	it("lists the current branch, then local ones, then remote ones, without the remote's HEAD", () => {
		const work = clone();
		git(work, "branch", "feature/x");
		git(work, "branch", "fix-HEAD-parse");
		const upstream = path.join(root, "upstream.git");
		git(root, "clone", "-q", "--bare", path.join(root, "seed"), upstream);
		git(path.join(root, "seed"), "branch", "topic");
		git(path.join(root, "seed"), "push", "-q", upstream, "topic");
		git(work, "remote", "add", "upstream", upstream);
		git(work, "fetch", "-q", "upstream");
		expect(git(work, "branch", "-r")).toContain("origin/HEAD");

		expect(getBranches(work)).toEqual([
			{ name: "main", isRemote: false, isCurrent: true },
			{ name: "feature/x", isRemote: false, isCurrent: false },
			{ name: "fix-HEAD-parse", isRemote: false, isCurrent: false },
			{ name: "release/2.0", isRemote: true, isCurrent: false },
			{ name: "upstream/main", isRemote: true, isCurrent: false },
			{ name: "upstream/release/2.0", isRemote: true, isCurrent: false },
			{ name: "upstream/topic", isRemote: true, isCurrent: false },
		]);
	});

	it("marks no branch current on a detached HEAD", () => {
		const work = clone();
		git(work, "checkout", "-q", "--detach");
		expect(getBranches(work)).toEqual([
			{ name: "main", isRemote: false, isCurrent: false },
			{ name: "release/2.0", isRemote: true, isCurrent: false },
		]);
	});

	it("answers no branch outside a repository", () => {
		expect(getBranches(root, true)).toEqual([]);
	});
});
