/**
 * Tags, default branch and commit history for the changelog's git mode, read
 * from real git repositories.
 */

import { execFileSync } from "node:child_process";
import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../cli-tool-manager", () => ({ getToolPath: () => "git" }));

import { getBranches, getCommits, getDefaultBranch, getTags } from "../git-integration";

let root: string;

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf-8", stdio: "pipe" }).trim();
}

function repo(branch = "main"): string {
	const dir = path.join(root, `repo-${branch}`);
	git(root, "init", "-q", "-b", branch, dir);
	return dir;
}

function commit(dir: string, message: string, date?: string) {
	const env = date ? { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date } : process.env;
	execFileSync("git", ["commit", "-q", "--allow-empty", "-m", message], { cwd: dir, env, stdio: "pipe" });
}

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "changelog-repo-")));
	vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(root, "gitconfig"));
	vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
	vi.stubEnv("GIT_CONFIG_COUNT", "0");
	vi.stubEnv("LC_ALL", "C");
	vi.stubEnv("GIT_AUTHOR_NAME", "Ada");
	vi.stubEnv("GIT_AUTHOR_EMAIL", "ada@example.test");
	vi.stubEnv("GIT_COMMITTER_NAME", "Ada");
	vi.stubEnv("GIT_COMMITTER_EMAIL", "ada@example.test");
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

describe("getTags", () => {
	it("lists tags newest first with their date and commit", () => {
		const dir = repo();
		commit(dir, "one", "2026-01-01T10:00:00Z");
		git(dir, "tag", "v1.0.0");
		commit(dir, "two", "2026-02-01T10:00:00Z");
		execFileSync("git", ["tag", "-a", "v1.1.0", "-m", "release"], {
			cwd: dir,
			env: { ...process.env, GIT_COMMITTER_DATE: "2026-02-02T10:00:00Z" },
			stdio: "pipe",
		});
		const tags = getTags(dir);
		expect(tags.map((t) => t.name)).toEqual(["v1.1.0", "v1.0.0"]);
		expect(tags[1].commit).toBe(git(dir, "rev-parse", "--short", "v1.0.0"));
		expect(tags[0].date).toMatch(/^2026-02-02T10:00:00/);
	});

	it("answers no tags outside a repository", () => {
		expect(getTags(root, true)).toEqual([]);
	});
});

describe("getDefaultBranch", () => {
	it.each([
		["main", "main"],
		["master", "master"],
		["trunk", "main"],
	])("answers %s's default as %s without an origin", (branch, expected) => {
		const dir = repo(branch);
		commit(dir, "first");
		expect(getDefaultBranch(dir)).toBe(expected);
	});
});

describe("getBranches", () => {
	it("puts the current branch first wherever git lists it", () => {
		const dir = repo("zeta");
		commit(dir, "first");
		git(dir, "branch", "alpha");
		git(dir, "branch", "beta");
		expect(getBranches(dir).map((b) => [b.name, b.isCurrent])).toEqual([
			["zeta", true],
			["alpha", false],
			["beta", false],
		]);
	});

	it("keeps the current branch first when git lists it before the others", () => {
		const dir = repo("alpha");
		commit(dir, "first");
		git(dir, "branch", "zulu");
		git(dir, "branch", "mike");
		expect(getBranches(dir).map((b) => [b.name, b.isCurrent])).toEqual([
			["alpha", true],
			["mike", false],
			["zulu", false],
		]);
	});
});

describe("getCommits", () => {
	it("reads commits since a date, and all of them without one", () => {
		const dir = repo();
		commit(dir, "feat: old", "2026-01-01T10:00:00Z");
		commit(dir, "fix: new", "2026-03-01T10:00:00Z");
		expect(getCommits(dir, { type: "since-date", sinceDate: "2026-02-01" } as never).map((c) => c.subject)).toEqual([
			"fix: new",
		]);
		const all = getCommits(dir, { type: "since-date", includeMergeCommits: true } as never);
		expect(all.map((c) => c.subject)).toEqual(["fix: new", "feat: old"]);
		expect(all[0]).toMatchObject({ author: "Ada", authorEmail: "ada@example.test" });
	});

	it("answers no commits outside a repository", () => {
		expect(getCommits(root, { type: "recent", count: 5 } as never, true)).toEqual([]);
	});
});
