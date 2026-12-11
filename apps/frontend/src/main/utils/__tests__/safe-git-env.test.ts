import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { isWindows } from "../../platform";
import { getIsolatedGitEnv } from "../git-isolation";
import { noHooksPath, safeGitEnv, safeGitSettings } from "../safe-git-env";

function given(env: Record<string, string | undefined>): Array<[string | undefined, string | undefined]> {
	const count = Number(env.GIT_CONFIG_COUNT ?? "0");
	return Array.from({ length: count }, (_, index) => [
		env[`GIT_CONFIG_KEY_${index}`],
		env[`GIT_CONFIG_VALUE_${index}`],
	]);
}

describe("safeGitEnv", () => {
	it("starts git with no hook and no file system monitor", () => {
		expect(given(safeGitEnv({ PATH: "/usr/bin" }))).toEqual([
			["core.hooksPath", noHooksPath()],
			["core.fsmonitor", "false"],
		]);
	});

	it("adds its settings after those the environment already gives", () => {
		const env = safeGitEnv({
			GIT_CONFIG_COUNT: "1",
			GIT_CONFIG_KEY_0: "credential.interactive",
			GIT_CONFIG_VALUE_0: "false",
		});
		expect(given(env)).toEqual([["credential.interactive", "false"], ...safeGitSettings()]);
	});

	it("gives them once, however many times it is applied", () => {
		const twice = safeGitEnv(safeGitEnv({}));
		expect(given(twice)).toEqual([...safeGitSettings()]);
	});

	it("ignores a count that is not a number", () => {
		expect(given(safeGitEnv({ GIT_CONFIG_COUNT: "many" }))).toEqual([...safeGitSettings()]);
	});

	it("keeps what the caller set, such as a temporary index", () => {
		const env = safeGitEnv({ GIT_INDEX_FILE: "/tmp/index", HUSKY: "0" });
		expect(env.GIT_INDEX_FILE).toBe("/tmp/index");
		expect(env.HUSKY).toBe("0");
	});

	it("names a hooks folder under the null device", () => {
		expect(noHooksPath()).toBe(isWindows() ? "\\\\.\\NUL" : "/dev/null");
	});

	it("is part of the isolated environment", () => {
		expect(given(getIsolatedGitEnv({ PATH: "/usr/bin" }))).toEqual([...safeGitSettings()]);
	});
});

describe("git run with safeGitEnv in a repository", () => {
	let repo: string;
	let marker: string;

	const git = (args: string[], env?: Record<string, string | undefined>) =>
		execFileSync("git", args, { cwd: repo, env, encoding: "utf-8", stdio: "pipe" });

	beforeEach(() => {
		repo = mkdtempSync(path.join(tmpdir(), "wp-safe-git-"));
		marker = path.join(repo, "..", `${path.basename(repo)}-ran`);
		git(["init", "-q"]);
		git(["config", "user.email", "test@example.com"]);
		git(["config", "user.name", "Test"]);
		git(["config", "commit.gpgSign", "false"]);
		const hooks = path.join(repo, ".git", "hooks");
		mkdirSync(hooks, { recursive: true });
		const script = `#!/bin/sh\necho ran > '${marker.replaceAll("\\", "/")}'\nexit 1\n`;
		writeFileSync(path.join(hooks, "pre-commit"), script, { mode: 0o755 });
		writeFileSync(path.join(hooks, "fsmonitor"), script, { mode: 0o755 });
		git(["config", "core.fsmonitor", path.join(hooks, "fsmonitor")]);
		writeFileSync(path.join(repo, "a.txt"), "a\n");
	});

	afterEach(() => {
		rmSync(repo, { recursive: true, force: true });
		rmSync(marker, { force: true });
	});

	it.skipIf(isWindows())("runs the repository's hook without it (control)", () => {
		git(["add", "a.txt"]);
		expect(() => git(["commit", "-q", "-m", "a"])).toThrow();
		expect(existsSync(marker)).toBe(true);
	});

	it("runs neither the repository's hooks nor its file system monitor", () => {
		const env = safeGitEnv();
		git(["status", "--porcelain"], env);
		git(["add", "a.txt"], env);
		git(["commit", "-q", "-m", "a"], env);
		expect(git(["log", "--format=%s"], env).trim()).toBe("a");
		expect(existsSync(marker)).toBe(false);
	});
});
