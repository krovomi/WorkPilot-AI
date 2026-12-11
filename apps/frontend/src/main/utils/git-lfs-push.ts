/**
 * The LFS upload that comes before a push of the main's own git.
 *
 * The main's git runs with no hook (`safe-git-env.ts`), and git-lfs uploads a
 * branch's large files from its `pre-push` hook. So before such a push, a
 * worktree whose `.gitattributes` sends files through LFS has them uploaded
 * here, by `git lfs push`, as the hook would have; a failed upload stops the
 * push, as the hook's failure did.
 */

import { readFileSync } from "node:fs";
import path from "node:path";

/** Runs git in a folder with arguments and a time limit; rejects on failure. */
export type LfsGitRun = (cwd: string, args: string[], timeoutMs: number) => Promise<unknown>;

const LFS_FILTER = /\bfilter=lfs\b/;

/** Whether the worktree's top `.gitattributes` sends any file through LFS. */
export function usesGitLfs(worktreePath: string): boolean {
	try {
		return LFS_FILTER.test(readFileSync(path.join(worktreePath, ".gitattributes"), "utf-8"));
	} catch {
		return false;
	}
}

/** Upload the LFS objects `ref` points to, when the worktree uses LFS. */
export async function pushLfsObjects(
	run: LfsGitRun,
	worktreePath: string,
	remote: string,
	ref: string,
	timeoutMs: number,
): Promise<void> {
	if (!usesGitLfs(worktreePath)) return;
	await run(worktreePath, ["lfs", "push", remote, ref], timeoutMs);
}
