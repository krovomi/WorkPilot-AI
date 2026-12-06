/**
 * File-system events of a worktree for the live « Changements » list.
 *
 * Folders that are never part of a PR (git's own, dependencies, build and
 * tool caches of the usual stacks) are not descended into: watching
 * `node_modules` or `target/` would cost thousands of watches for nothing.
 * Skipping them loses nothing: the list itself comes from git, and the
 * session's heartbeat reads it again anyway.
 */
import chokidar from "chokidar";
import type { StartWatcher } from "./task-changes-service";

/** Folder names whose content is never watched, whatever the stack. */
export const UNWATCHED_DIRS = new Set([
	".git",
	".workpilot",
	"node_modules",
	".pnpm-store",
	".venv",
	"venv",
	"__pycache__",
	".pytest_cache",
	".mypy_cache",
	".tox",
	"bin",
	"obj",
	"target",
	".gradle",
	".idea",
	".vs",
	".next",
	".nuxt",
	".turbo",
	".cache",
	".dart_tool",
	"Pods",
	"DerivedData",
	"vendor",
]);

/** True when a path under the root sits in a folder that is not watched. */
export function isUnwatchedPath(root: string, candidate: string): boolean {
	const normalizedRoot = root.replaceAll("\\", "/").replace(/\/+$/, "");
	const normalized = candidate.replaceAll("\\", "/");
	if (!normalized.startsWith(`${normalizedRoot}/`)) return false;
	const segments = normalized.slice(normalizedRoot.length + 1).split("/");
	return segments.some((segment) => UNWATCHED_DIRS.has(segment));
}

export const startChokidarWatcher: StartWatcher = (root, onPath) => {
	const watcher = chokidar.watch(root, {
		persistent: true,
		ignoreInitial: true,
		ignored: (candidate: string) => isUnwatchedPath(root, candidate),
	});
	watcher.on("all", (_event: string, changed: string) => onPath(changed));
	watcher.on("error", () => {
		// A folder vanished under the watcher: the heartbeat still reads git.
	});
	return { close: () => watcher.close() };
};
