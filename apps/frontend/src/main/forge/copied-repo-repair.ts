/**
 * Clears a forge repository a project's settings copied from another project.
 *
 * Before `useProjectEnvConfig` bound a save to its project, a save could
 * write one project's repository into another project's `.workpilot/.env`:
 * a local-only project held `GITHUB_REPO=krovomi/WorkPilot-AI`, the
 * repository of another project registered in the app, and every forge page
 * of that project listed the other one's pull requests and issues. The pages
 * now warn (`ForgeRepoWarning`), but the setting stayed wrong until someone
 * pressed "clear" on the settings page.
 *
 * Here the app clears it itself, for all four forges, when the copy is
 * certain: the saved repository is none of the project's own remotes
 * (`noRemote` or `mismatch`), it IS the remote repository of another
 * registered project or of the app itself (its source checkout's remotes,
 * its published repository: the copy found had been taken from the app's
 * own repository, no longer registered as a project), and it does not share
 * its repository name with one of the project's remotes (a fork that tracks
 * its upstream keeps it). An empty
 * setting makes the forge pages use the project's own remote, or say it has
 * none. Every other case is left to the person, as before.
 */

import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { ForgeBinding, ProjectForgeBindings } from "../../shared/types/forge-binding";
import { normalizeRepoReference } from "../ipc-handlers/github/utils";
import { normalizeProjectReference } from "../ipc-handlers/gitlab/utils";
import {
	clearProjectEnvKeys,
	getProjectEnvPath,
	readProjectEnvFile,
} from "../project-env-file";
import { withForgeAccounts } from "./forge-credentials";
import {
	type GitRemote,
	listGitRemotesAsync,
	projectForgeBindings,
} from "./project-forge-binding";

export type ForgeKind = keyof ProjectForgeBindings;

/** The settings that name a forge's repository, emptied by a repair. */
export const REPOSITORY_KEYS: Record<ForgeKind, readonly string[]> = {
	github: ["GITHUB_REPO"],
	gitlab: ["GITLAB_PROJECT"],
	azureDevOps: ["AZURE_DEVOPS_PROJECT", "AZURE_DEVOPS_REPOSITORY"],
	bitbucket: ["BITBUCKET_WORKSPACE", "BITBUCKET_REPO"],
};

const FORGES = Object.keys(REPOSITORY_KEYS) as ForgeKind[];

export interface ProjectBindings {
	id: string;
	bindings: ProjectForgeBindings;
}

export interface CopiedRepo {
	projectId: string;
	forge: ForgeKind;
	/** The saved repository, as the forge binding names it. */
	saved: string;
	/** The registered project whose remote it is. */
	ownerId: string;
}

const lower = (value: string) => value.toLowerCase();
const repoName = (label: string) => lower(label.slice(label.lastIndexOf("/") + 1));

function isCopied(binding: ForgeBinding): binding is ForgeBinding & { saved: string } {
	if (!binding.saved) return false;
	if (binding.status !== "noRemote" && binding.status !== "mismatch") return false;
	// A fork tracking its upstream: same repository name as one of its remotes.
	const name = repoName(binding.saved);
	return !binding.candidates.some((candidate) => repoName(candidate.label) === name);
}

/** The saved repositories that are another registered project's own remote. */
export function findCopiedRepos(projects: readonly ProjectBindings[]): CopiedRepo[] {
	const found: CopiedRepo[] = [];
	for (const project of projects) {
		for (const forge of FORGES) {
			const binding = project.bindings[forge];
			if (!isCopied(binding)) continue;
			const saved = lower(binding.saved);
			const owner = projects.find(
				(other) =>
					other.id !== project.id &&
					other.bindings[forge].candidates.some((c) => lower(c.label) === saved),
			);
			if (owner) {
				found.push({ projectId: project.id, forge, saved: binding.saved, ownerId: owner.id });
			}
		}
	}
	return found;
}

export interface RepairableProject {
	id: string;
	name: string;
	path: string;
	autoBuildPath?: string | null;
	/** A server project: its forge is the server's, nothing to read here. */
	remote?: unknown;
}

interface Deps {
	readEnv: (envPath: string) => Record<string, string>;
	clearKeys: (envPath: string, keys: readonly string[]) => boolean;
	remotesOf: (projectPath: string) => Promise<GitRemote[]>;
	exists: (projectPath: string) => boolean;
	log: (message: string) => void;
}

const defaultDeps: Deps = {
	readEnv: readProjectEnvFile,
	clearKeys: clearProjectEnvKeys,
	remotesOf: listGitRemotesAsync,
	exists: existsSync,
	log: (message) => console.warn(message),
};

/**
 * Checks every local project and clears the repositories copied from another
 * one. A project that cannot be read is skipped, never the others. Returns
 * what was cleared.
 */
export interface RepoOwner {
	id: string;
	remotes: GitRemote[];
}

export async function repairCopiedForgeRepos(
	projects: readonly RepairableProject[],
	deps: Partial<Deps> = {},
	otherOwners: readonly RepoOwner[] = [],
): Promise<CopiedRepo[]> {
	const { readEnv, clearKeys, remotesOf, exists, log } = { ...defaultDeps, ...deps };
	const read: Array<ProjectBindings & { name: string; envPath: string | null }> = [];
	for (const project of projects) {
		// A folder that is gone has no remote to compare with: never judged.
		if (project.remote || !exists(project.path)) continue;
		const envPath = getProjectEnvPath(project);
		try {
			read.push({
				id: project.id,
				name: project.name,
				envPath,
				bindings: projectForgeBindings(
					withForgeAccounts(envPath ? readEnv(envPath) : {}),
					await remotesOf(project.path),
					{ githubRepo: normalizeRepoReference, gitlabProject: normalizeProjectReference },
				),
			});
		} catch (error) {
			log(
				`[ForgeRepair] Could not read the forge settings of project ${project.id}: ${String(error)}`,
			);
		}
	}
	const normalize = { githubRepo: normalizeRepoReference, gitlabProject: normalizeProjectReference };
	const owners = otherOwners.map((owner) => ({
		id: owner.id,
		bindings: projectForgeBindings({}, owner.remotes, normalize),
	}));
	const copied = findCopiedRepos([...read, ...owners]);
	const repaired: CopiedRepo[] = [];
	for (const entry of read) {
		const mine = copied.filter((copy) => copy.projectId === entry.id);
		if (mine.length === 0 || !entry.envPath) continue;
		const keys = mine.flatMap((copy) => REPOSITORY_KEYS[copy.forge]);
		try {
			if (!clearKeys(entry.envPath, keys)) continue;
		} catch (error) {
			log(
				`[ForgeRepair] Could not clear a copied repository in project ${entry.id}: ${String(error)}`,
			);
			continue;
		}
		for (const copy of mine) {
			log(
				`[ForgeRepair] ${entry.name}: ${copy.forge} repository ${copy.saved} was another project's (${copy.ownerId}); cleared, the project's own remote is used`,
			);
			repaired.push(copy);
		}
	}
	return repaired;
}

/** The repository named by the app's `package.json` (`repository.url`). */
export function publishedRepository(appPath: string): GitRemote[] {
	try {
		const manifest = JSON.parse(readFileSync(path.join(appPath, "package.json"), "utf-8"));
		const repository = manifest?.repository;
		const url = typeof repository === "string" ? repository : repository?.url;
		return typeof url === "string" && url ? [{ name: "package", url }] : [];
	} catch {
		return [];
	}
}

/**
 * `repairCopiedForgeRepos` over the registered projects, with the app's own
 * repositories as owners too: the remotes of its source checkout when it
 * runs from sources, and the repository it is published from.
 */
export async function repairRegisteredProjects(
	projects: readonly RepairableProject[],
	appPath: string,
	deps: Partial<Deps> = {},
): Promise<CopiedRepo[]> {
	const { remotesOf } = { ...defaultDeps, ...deps };
	const appRemotes = [...(await remotesOf(appPath)), ...publishedRepository(appPath)];
	return repairCopiedForgeRepos(projects, deps, [{ id: "WorkPilot", remotes: appRemotes }]);
}
