/**
 * GitHub release creation IPC handlers
 */

import { execFileSync } from "node:child_process";
import { ipcMain } from "electron";
import { IPC_CHANNELS } from "../../../shared/constants";
import type {
	IPCResult,
} from "../../../shared/types";
import { getToolPath } from "../../cli-tool-manager";
import { getWhichCommand } from "../../platform";
import { projectStore } from "../../project-store";
import type { ReleaseOptions } from "./types";

/** `1.2.3`, `v1.2.3`, `1.2.3-beta.1+build.5` : a tag, never an option. */
const RELEASE_VERSION_REGEX = /^v?\d+\.\d+\.\d+[0-9A-Za-z.+-]*$/;

/**
 * Check if gh CLI is installed
 */
function checkGhCli(): { installed: boolean; error?: string } {
	try {
		execFileSync(getWhichCommand(), ["gh"], {
			encoding: "utf-8",
			stdio: "pipe",
		});
		return { installed: true };
	} catch {
		return {
			installed: false,
			error:
				"GitHub CLI (gh) not found. Please install it: https://cli.github.com/",
		};
	}
}

/**
 * Check if user is authenticated with gh CLI
 */
function checkGhAuth(projectPath: string): {
	authenticated: boolean;
	error?: string;
} {
	try {
		execFileSync(getToolPath("gh"), ["auth", "status"], {
			cwd: projectPath,
			encoding: "utf-8",
			stdio: "pipe",
		});
		return { authenticated: true };
	} catch {
		return {
			authenticated: false,
			error:
				'Not authenticated with GitHub. Run "gh auth login" in terminal first.',
		};
	}
}

/**
 * Build gh release command arguments.
 *
 * The notes are not in argv: `--notes-file -` makes gh read them from stdin,
 * so a long changelog never hits the Windows command-line limit.
 */
export function buildReleaseArgs(
	version: string,
	options?: ReleaseOptions,
): string[] {
	const tag = version.startsWith("v") ? version : `v${version}`;
	const args = [
		"release",
		"create",
		tag,
		"--title",
		tag,
		"--notes-file",
		"-",
	];

	if (options?.draft) {
		args.push("--draft");
	}
	if (options?.prerelease) {
		args.push("--prerelease");
	}

	return args;
}

/**
 * Create a GitHub release using gh CLI
 */
export function registerCreateRelease(): void {
	ipcMain.handle(
		IPC_CHANNELS.GITHUB_CREATE_RELEASE,
		async (
			_,
			projectId: string,
			version: string,
			releaseNotes: string,
			options?: ReleaseOptions,
		): Promise<IPCResult<{ url: string }>> => {
			const project = projectStore.getProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}
			if (typeof version !== "string" || !RELEASE_VERSION_REGEX.test(version)) {
				return { success: false, error: "Invalid release version" };
			}
			if (typeof releaseNotes !== "string") {
				return { success: false, error: "Invalid release notes" };
			}

			// Check if gh CLI is available
			const cliCheck = checkGhCli();
			if (!cliCheck.installed) {
				return { success: false, error: cliCheck.error };
			}

			// Check if user is authenticated
			const authCheck = checkGhAuth(project.path);
			if (!authCheck.authenticated) {
				return { success: false, error: authCheck.error };
			}

			try {
				// No shell: the notes are LLM output built from the target repo's
				// commits (external content), so they only ever reach gh as data.
				const output = execFileSync(
					getToolPath("gh"),
					buildReleaseArgs(version, options),
					{
						cwd: project.path,
						encoding: "utf-8",
						input: releaseNotes,
						stdio: "pipe",
					},
				).trim();

				// Output is typically the release URL
				const tag = version.startsWith("v") ? version : `v${version}`;
				const releaseUrl = output || `https://github.com/releases/tag/${tag}`;

				return {
					success: true,
					data: { url: releaseUrl },
				};
			} catch (error) {
				// Extract error message from stderr if available
				const errorMsg =
					error instanceof Error ? error.message : "Failed to create release";
				if (error && typeof error === "object" && "stderr" in error) {
					return { success: false, error: String(error.stderr) || errorMsg };
				}
				return { success: false, error: errorMsg };
			}
		},
	);
}

/**
 * Register all release-related handlers
 */
export function registerReleaseHandlers(): void {
	registerCreateRelease();
}
