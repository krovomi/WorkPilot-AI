/**
 * The settings every git the main process runs starts with.
 *
 * A project's git settings and hooks live in its `.git` folder, which its task
 * worktrees share, and agents write in those worktrees. Some settings make git
 * start a program: a hook on commit, merge, checkout or push, a file system
 * monitor on each `git status`. So the main's own git starts with no hook and
 * no file system monitor, given as command-line settings
 * (`GIT_CONFIG_COUNT`, git 2.31+), which win over the repository's own. The
 * server does the same for the clones it reads
 * (`apps/backend/server/services/clone_git.py`), and the backend's git takes
 * them from `foundation/git_executable.py`.
 *
 * The person's own git (a terminal, their editor) is left as it is: only the
 * calls the main makes itself carry these settings.
 */

import { isWindows } from "../platform";

/**
 * A hooks folder nobody can create: a path under the null device. On Windows,
 * `/dev/null` would name a folder of the current drive, so the device path is
 * used there.
 */
export function noHooksPath(): string {
	return isWindows() ? "\\\\.\\NUL" : "/dev/null";
}

/** The settings, in the order they are given to git. */
export function safeGitSettings(): ReadonlyArray<readonly [string, string]> {
	return [
		["core.hooksPath", noHooksPath()],
		["core.fsmonitor", "false"],
	];
}

function alreadySafe(env: Record<string, string | undefined>, count: number): boolean {
	const given = new Map<string, string | undefined>();
	for (let index = 0; index < count; index++) {
		given.set(String(env[`GIT_CONFIG_KEY_${index}`]).toLowerCase(), env[`GIT_CONFIG_VALUE_${index}`]);
	}
	return safeGitSettings().every(([key, value]) => given.get(key.toLowerCase()) === value);
}

/**
 * `baseEnv` (this process's environment by default) with the safe settings
 * added after any command-line settings it already gives. Nothing else
 * changes: a caller that points git at a temporary index keeps it.
 */
export function safeGitEnv(
	baseEnv: NodeJS.ProcessEnv | Record<string, string | undefined> = process.env,
): Record<string, string | undefined> {
	const env: Record<string, string | undefined> = { ...baseEnv };
	const parsed = Number.parseInt(env.GIT_CONFIG_COUNT ?? "0", 10);
	let count = Number.isInteger(parsed) && parsed > 0 ? parsed : 0;
	if (alreadySafe(env, count)) return env;
	for (const [key, value] of safeGitSettings()) {
		env[`GIT_CONFIG_KEY_${count}`] = key;
		env[`GIT_CONFIG_VALUE_${count}`] = value;
		count++;
	}
	env.GIT_CONFIG_COUNT = String(count);
	return env;
}
