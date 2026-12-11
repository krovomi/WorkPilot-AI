/**
 * The git of the visual proof: the task branch, the files the task changed
 * (to find the screen to capture) and the commit and push of the captures.
 * Each git runs in the task's worktree with the main's safe settings
 * (`utils/safe-git-env.ts`).
 */

import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { logger } from "./app-logger";
import { pushLfsObjects } from "./utils/git-lfs-push";
import { safeGitEnv } from "./utils/safe-git-env";

const execFileAsync = promisify(execFile);

/** A push waits this long, like the other pushes of a task branch. */
const PUSH_TIMEOUT_MS = 120_000;

async function git(worktreePath: string, args: string[], timeout?: number): Promise<string> {
	const { stdout } = await execFileAsync("git", args, {
		cwd: worktreePath,
		env: safeGitEnv(),
		timeout,
	});
	return stdout;
}

export async function getCurrentBranch(worktreePath: string): Promise<string | null> {
	try {
		return (await git(worktreePath, ["rev-parse", "--abbrev-ref", "HEAD"])).trim();
	} catch (error) {
		logger.warn("[VisualProof] Could not resolve worktree branch:", error);
		return null;
	}
}

/**
 * Publie les captures sur la branche de la tâche.
 *
 * `-f` n'est pas une facilité : les artefacts sont écrits sous le dossier de
 * travail de WorkPilot (`.workpilot/` par défaut), que tout projet piloté par
 * WorkPilot ignore volontairement — c'est de la donnée de build, pas du code.
 * Sans le forçage, `git add` refusait le chemin qu'on venait de lui donner
 * (« The following paths are ignored by one of your .gitignore files »), et
 * l'échec remontait jusqu'à faire passer pour raté un run qui avait pris toutes
 * ses captures. Ces fichiers-ci sont la seule chose de ce dossier que la
 * relecture de la PR doit pouvoir ouvrir : le forçage porte donc sur ce seul
 * dossier de run, et rien ne réécrit le `.gitignore` du dépôt de l'utilisateur.
 */
export async function commitAndPushArtifacts(
	worktreePath: string,
	relativeDir: string,
	specId: string,
): Promise<string | undefined> {
	// Lue avant le commit : un dépôt sans commit n'a pas encore de branche à pousser.
	const branch = await getCurrentBranch(worktreePath);
	await git(worktreePath, ["add", "-f", "--", relativeDir]);

	// Une fois indexés, ces fichiers ne sont plus ignorés — `.gitignore` ne parle
	// que de ce que git ne suit pas — donc `git status` les rend normalement.
	const status = await git(worktreePath, ["status", "--porcelain", "--", relativeDir]);
	if (!status.trim()) {
		return undefined;
	}

	await git(worktreePath, ["commit", "-m", `Add visual proof screenshots for ${specId}`]);

	if (branch) {
		// Des captures dans un dépôt qui range ses images dans LFS : envoyées
		// avant la branche, comme le faisait le hook `pre-push` de git-lfs.
		await pushLfsObjects(git, worktreePath, "origin", branch, PUSH_TIMEOUT_MS);
		await git(worktreePath, ["push", "origin", branch]);
	}

	return (await git(worktreePath, ["rev-parse", "HEAD"])).trim();
}

/** Resolve the merge-base against the repository's default branch (best-effort). */
async function resolveDiffBase(worktreePath: string): Promise<string | null> {
	const run = async (args: string[]): Promise<string | null> => {
		try {
			return (await git(worktreePath, args)).trim();
		} catch {
			return null;
		}
	};
	const defaultBranch = await run(["rev-parse", "--abbrev-ref", "origin/HEAD"]);
	for (const candidate of [defaultBranch, "origin/develop", "origin/main", "origin/master"]) {
		if (!candidate) continue;
		const mergeBase = await run(["merge-base", candidate, "HEAD"]);
		if (mergeBase) return mergeBase;
	}
	return null;
}

/**
 * Files changed by the task, used to help the navigation generator locate the
 * feature's route/screen. Diffs against the default branch's merge-base;
 * best-effort, returns an empty list on any git error.
 */
export async function getChangedFiles(worktreePath: string): Promise<string[]> {
	const base = await resolveDiffBase(worktreePath);
	const ranges = [...(base ? [`${base}...HEAD`] : []), "HEAD~30..HEAD", "HEAD"];
	for (const range of ranges) {
		try {
			const files = (await git(worktreePath, ["diff", "--name-only", range]))
				.split(/\r?\n/)
				.map((line) => line.trim())
				.filter(Boolean);
			if (files.length > 0) return files.slice(0, 80);
		} catch {
			// try the next range
		}
	}
	return [];
}
