import { execFileSync } from "node:child_process";
import type {
	BranchDiffOptions,
	GitBranchInfo,
	GitCommit,
	GitHistoryOptions,
	GitTagInfo,
} from "../../shared/types";
import { getToolPath } from "../cli-tool-manager";
import { parseGitLogOutput } from "./parser";
import { safeGitEnv } from "../utils/safe-git-env";

/**
 * Debug logging helper
 */
function debug(enabled: boolean, ...args: unknown[]): void {
	if (enabled) {
		console.warn("[GitIntegration]", ...args);
	}
}

/**
 * Get list of branches for changelog git mode
 */
export function getBranches(
	projectPath: string,
	debugEnabled = false,
): GitBranchInfo[] {
	try {
		// Get current branch
		let currentBranch = "";
		try {
			currentBranch = execFileSync(
				getToolPath("git"),
				["rev-parse", "--abbrev-ref", "HEAD"],
				{
					env: safeGitEnv(),
					cwd: projectPath,
					encoding: "utf-8",
				},
			).trim();
		} catch {
			// Ignore - might be in detached HEAD
		}

		// Get all branches (local and remote), by their full ref name: the short
		// form tells a local "feature/x" from a remote one only by guessing, and
		// spells the remote's HEAD as a bare "origin".
		const output = execFileSync(
			getToolPath("git"),
			["branch", "-a", "--format=%(refname)|%(HEAD)"],
			{
				env: safeGitEnv(),
				cwd: projectPath,
				encoding: "utf-8",
			},
		);

		const branches: GitBranchInfo[] = [];
		const seenNames = new Set<string>();

		// Handle both Unix (\n) and Windows (\r\n) line endings
		for (const line of output.split(/\r?\n/)) {
			const separator = line.lastIndexOf("|");
			const ref = line.slice(0, separator);
			const head = line.slice(separator + 1).trim();

			let name: string;
			let isRemote: boolean;
			if (ref.startsWith("refs/heads/")) {
				name = ref.slice("refs/heads/".length);
				isRemote = false;
			} else if (ref.startsWith("refs/remotes/") && !ref.endsWith("/HEAD")) {
				// "origin/main" is shown as "main", another remote keeps its name
				name = ref.slice("refs/remotes/".length).replace(/^origin\//, "");
				isRemote = true;
			} else {
				// A detached HEAD, a remote's HEAD pointer, an empty line
				continue;
			}

			// Skip duplicates (prefer local over remote: git lists locals first)
			if (seenNames.has(name)) continue;
			seenNames.add(name);

			branches.push({
				name,
				isRemote,
				isCurrent: head === "*" || name === currentBranch,
			});
		}

		// Sort: current first, then local branches, then remote
		return branches.sort((a, b) => {
			if (a.isCurrent && !b.isCurrent) return -1;
			if (!a.isCurrent && b.isCurrent) return 1;
			if (!a.isRemote && b.isRemote) return -1;
			if (a.isRemote && !b.isRemote) return 1;
			return a.name.localeCompare(b.name);
		});
	} catch (error) {
		debug(debugEnabled, "Error getting branches:", error);
		return [];
	}
}

/**
 * Get list of tags for changelog git mode
 */
export function getTags(
	projectPath: string,
	debugEnabled = false,
): GitTagInfo[] {
	try {
		// Get tags sorted by creation date (newest first)
		const output = execFileSync(
			getToolPath("git"),
			[
				"tag",
				"-l",
				"--sort=-creatordate",
				"--format=%(refname:short)|%(creatordate:iso-strict)|%(objectname:short)",
			],
			{
				env: safeGitEnv(),
				cwd: projectPath,
				encoding: "utf-8",
			},
		);

		const tags: GitTagInfo[] = [];

		// Handle both Unix (\n) and Windows (\r\n) line endings
		for (const line of output.split(/\r?\n/)) {
			const trimmed = line.trim();
			if (!trimmed) continue;

			const parts = trimmed.split("|");
			const name = parts[0];
			const date = parts[1] || undefined;
			const commit = parts[2] || undefined;

			if (name) {
				tags.push({ name, date, commit });
			}
		}

		return tags;
	} catch (error) {
		debug(debugEnabled, "Error getting tags:", error);
		return [];
	}
}

/**
 * Get current branch name
 */
export function getCurrentBranch(projectPath: string): string {
	try {
		return execFileSync(
			getToolPath("git"),
			["rev-parse", "--abbrev-ref", "HEAD"],
			{
				env: safeGitEnv(),
				cwd: projectPath,
				encoding: "utf-8",
			},
		).trim();
	} catch {
		return "main";
	}
}

/**
 * Get the default/main branch name
 */
export function getDefaultBranch(projectPath: string): string {
	try {
		// Try to get from origin/HEAD
		const result = execFileSync(
			getToolPath("git"),
			["rev-parse", "--abbrev-ref", "origin/HEAD"],
			{
				env: safeGitEnv(),
				cwd: projectPath,
				encoding: "utf-8",
			},
		).trim();
		return result.replace("origin/", "");
	} catch {
		// Fallback: check if main or master exists
		try {
			execFileSync(getToolPath("git"), ["rev-parse", "--verify", "main"], {
				env: safeGitEnv(),
				cwd: projectPath,
				encoding: "utf-8",
			});
			return "main";
		} catch {
			try {
				execFileSync(getToolPath("git"), ["rev-parse", "--verify", "master"], {
					env: safeGitEnv(),
					cwd: projectPath,
					encoding: "utf-8",
				});
				return "master";
			} catch {
				return "main";
			}
		}
	}
}

/**
 * Get commits for git-history mode
 */
/**
 * A tag or branch name as the backend accepts it (`changelog_generator/options.py`):
 * never a leading dash, never `..`, so it is read as a revision, not an option.
 */
const GIT_REF = /^(?!.*\.\.)(?!.*\/\/)[A-Za-z0-9_][A-Za-z0-9._/@+-]{0,199}$/;

function isGitRef(value: unknown): value is string {
	return typeof value === "string" && GIT_REF.test(value);
}

export function getCommits(
	projectPath: string,
	options: GitHistoryOptions,
	debugEnabled = false,
): GitCommit[] {
	try {
		// Build the git log command based on options
		const format = "%h|%H|%s|%an|%ae|%aI";
		const args = ["log", `--pretty=format:${format}`];

		// Add merge commit handling
		if (!options.includeMergeCommits) {
			args.push("--no-merges");
		}

		// Add range/filters based on type
		switch (options.type) {
			case "recent": {
				const count = options.count;
				const n = typeof count === "number" && Number.isInteger(count) && count > 0 ? count : 25;
				args.push("-n", String(n));
				break;
			}
			case "since-date":
				if (options.sinceDate) {
					args.push(`--since=${options.sinceDate}`);
				}
				break;
			case "tag-range":
				if (options.fromTag) {
					const toRef = options.toTag || "HEAD";
					if (!isGitRef(options.fromTag) || !isGitRef(toRef)) return [];
					args.push("--end-of-options", `${options.fromTag}..${toRef}`);
				}
				break;
			case "since-version":
				// Get all commits since the specified version/tag up to HEAD
				if (options.fromTag) {
					if (!isGitRef(options.fromTag)) return [];
					args.push("--end-of-options", `${options.fromTag}..HEAD`);
				}
				break;
		}

		debug(debugEnabled, "Getting commits with args:", args);

		const output = execFileSync(getToolPath("git"), args, {
			env: safeGitEnv(),
			cwd: projectPath,
			encoding: "utf-8",
			maxBuffer: 10 * 1024 * 1024, // 10MB buffer for large histories
		});

		return parseGitLogOutput(output);
	} catch (error) {
		debug(debugEnabled, "Error getting commits:", error);
		return [];
	}
}

/**
 * Get commits between two branches (for branch-diff mode)
 */
export function getBranchDiffCommits(
	projectPath: string,
	options: BranchDiffOptions,
	debugEnabled = false,
): GitCommit[] {
	try {
		if (!isGitRef(options.baseBranch) || !isGitRef(options.compareBranch)) return [];
		const format = "%h|%H|%s|%an|%ae|%aI";
		// Get commits in compareBranch that are not in baseBranch
		const args = [
			"log",
			`--pretty=format:${format}`,
			"--no-merges",
			"--end-of-options",
			`${options.baseBranch}..${options.compareBranch}`,
		];

		debug(debugEnabled, "Getting branch diff commits with args:", args);

		const output = execFileSync(getToolPath("git"), args, {
			env: safeGitEnv(),
			cwd: projectPath,
			encoding: "utf-8",
			maxBuffer: 10 * 1024 * 1024,
		});

		return parseGitLogOutput(output);
	} catch (error) {
		debug(debugEnabled, "Error getting branch diff commits:", error);
		return [];
	}
}
