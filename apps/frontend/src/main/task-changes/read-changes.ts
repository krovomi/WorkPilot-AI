/**
 * One read of a task's changes from its worktree: the merge-base with the
 * base branch, then the worktree compared with it (commits, index and working
 * tree in one diff, like the review's list), which files are not committed
 * yet, and the untracked ones. Paths and counts only: the patch of a file is
 * read when it is opened (TASK_FILE_DIFF).
 *
 * Asynchronous on purpose: it runs again each time the agent writes, and a
 * blocking git call in the main process would freeze the window meanwhile.
 * Every git call is an argument list, never a shell (rule S4).
 */
import { execFile } from "node:child_process";
import { closeSync, fstatSync, lstatSync, openSync, readSync } from "node:fs";
import path from "node:path";
import type { TaskChangeEntry } from "../../shared/types/task-changes";
import {
	mergeTaskChanges,
	parseNameStatusZ,
	parseNumstatZ,
	parsePorcelainZ,
} from "../../shared/utils/task-changes";
import { safeGitEnv } from "../utils/safe-git-env";

/** Output cap of one git call: a lock file or a generated client stays readable. */
const MAX_GIT_BUFFER = 64 * 1024 * 1024;
/** A git call that hangs (index lock, slow disk) must not stall the refreshes. */
const GIT_TIMEOUT_MS = 20_000;
/** Untracked files above this size are listed without a line count. */
const MAX_COUNTED_BYTES = 512 * 1024;
/** Untracked files counted per read; the others are listed at 0. */
const MAX_COUNTED_FILES = 300;

export type RunGit = (args: string[], cwd: string) => Promise<string>;

/** `git` with an argument list, UTF-8 output, bounded buffer and time. */
export function makeRunGit(gitPath: string): RunGit {
	return (args, cwd) =>
		new Promise((resolve, reject) => {
			execFile(
				gitPath,
				args,
				{
					env: safeGitEnv(),
					cwd,
					encoding: "utf-8",
					maxBuffer: MAX_GIT_BUFFER,
					timeout: GIT_TIMEOUT_MS,
					windowsHide: true,
				},
				(error, stdout, stderr) => {
					if (error) {
						const detail = String(stderr || "").trim();
						reject(new Error(detail || error.message));
					} else {
						resolve(String(stdout));
					}
				},
			);
		});
}

/**
 * Lines of a text file, or binary; null when it cannot be read, is too big,
 * or is not a plain file of its own (a link is listed without a count, as the
 * team server does in `shared_board/live_changes.py`).
 */
export function countFileLines(
	absolute: string,
): { additions: number; binary: boolean } | null {
	let fd: number;
	try {
		const listed = lstatSync(absolute);
		if (!listed.isFile()) return null;
		fd = openSync(absolute, "r");
		const opened = fstatSync(fd);
		if (opened.ino !== listed.ino || opened.dev !== listed.dev) {
			closeSync(fd);
			return null;
		}
	} catch {
		return null;
	}
	try {
		const buffer = Buffer.alloc(MAX_COUNTED_BYTES + 1);
		let total = 0;
		while (total < buffer.length) {
			const read = readSync(fd, buffer, total, buffer.length - total, null);
			if (read === 0) break;
			total += read;
		}
		if (total > MAX_COUNTED_BYTES) return null;
		const view = buffer.subarray(0, total);
		if (view.includes(0)) return { additions: 0, binary: true };
		if (total === 0) return { additions: 0, binary: false };
		let lines = 0;
		for (const byte of view) if (byte === 0x0a) lines++;
		if (view[total - 1] !== 0x0a) lines++;
		return { additions: lines, binary: false };
	} catch {
		return null;
	} finally {
		closeSync(fd);
	}
}

export interface ReadChangesInput {
	worktreePath: string;
	/** The base ref the task is compared with (`origin/develop`, `develop`). */
	baseRef: string;
	runGit: RunGit;
	isHidden?: (filePath: string) => boolean;
	countLines?: (absolute: string) => { additions: number; binary: boolean } | null;
}

export interface ReadChangesResult {
	files: TaskChangeEntry[];
	truncated: boolean;
}

/** @throws when git cannot read the worktree (no repo, unknown base). */
export async function readTaskChanges({
	worktreePath,
	baseRef,
	runGit,
	isHidden,
	countLines = countFileLines,
}: ReadChangesInput): Promise<ReadChangesResult> {
	const mergeBase = (
		await runGit(["merge-base", baseRef, "HEAD"], worktreePath)
	).trim();
	const [numstat, nameStatus, porcelain] = await Promise.all([
		runGit(["diff", "--numstat", "-z", "-M", mergeBase, "--"], worktreePath),
		runGit(["diff", "--name-status", "-z", "-M", mergeBase, "--"], worktreePath),
		runGit(
			["status", "--porcelain=v1", "-z", "--untracked-files=all"],
			worktreePath,
		),
	]);
	const state = parsePorcelainZ(porcelain);
	const untracked = new Map<string, { additions: number; binary: boolean }>();
	for (const filePath of state.untracked) {
		if (untracked.size >= MAX_COUNTED_FILES) break;
		if (isHidden?.(filePath)) continue;
		const counted = countLines(path.join(worktreePath, filePath));
		if (counted) untracked.set(filePath, counted);
	}
	return mergeTaskChanges({
		numstat: parseNumstatZ(numstat),
		statuses: parseNameStatusZ(nameStatus),
		porcelain: state,
		untracked,
		isHidden,
	});
}
