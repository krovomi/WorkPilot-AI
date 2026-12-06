/**
 * The CLI updates of the « Outils CLI » panel start together. Most can run
 * side by side: npm installs each global package in its own folder, and a
 * CLI's own updater (`claude install`, `hermes update`, `gh copilot update`,
 * `opencode upgrade`…) only touches its own files. Two package managers keep
 * one shared state for every global package, so their runs are queued:
 * - pnpm: one `package.json` and one lockfile for all global packages;
 * - Homebrew: one lock for the whole prefix (a second `brew upgrade` fails).
 *
 * The queue is per manager and in the main process, so an update started from
 * a badge, from « Tout mettre à jour » or by an install waits its turn the same.
 */

import path from "node:path";

export type ExclusivePackageManager = "pnpm" | "brew";

/**
 * The manager whose runs must be queued, from the command that runs it:
 * `pnpm`, `/opt/homebrew/bin/brew`, `C:\\…\\pnpm.cmd`; null for any other.
 */
export function exclusivePackageManagerOf(command: string): ExclusivePackageManager | null {
	const name = path.win32
		.basename(command.trim().replace(/^"|"$/g, ""))
		.toLowerCase()
		.replace(/\.(cmd|exe|ps1|bat)$/, "");
	return name === "pnpm" || name === "brew" ? name : null;
}

const tails = new Map<ExclusivePackageManager, Promise<unknown>>();

/**
 * Runs `task` once the previous run of the same manager has ended, whether it
 * succeeded or not; with no manager, runs it at once.
 */
export function withPackageManagerTurn<T>(
	manager: ExclusivePackageManager | null,
	task: () => Promise<T>,
): Promise<T> {
	if (!manager) return task();
	const previous = tails.get(manager) ?? Promise.resolve();
	const run = previous.then(task, task);
	const tail = run.then(
		() => undefined,
		() => undefined,
	);
	tails.set(manager, tail);
	void tail.then(() => {
		if (tails.get(manager) === tail) tails.delete(manager);
	});
	return run;
}
