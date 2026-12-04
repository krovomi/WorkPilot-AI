/**
 * GitHub issue import IPC handlers
 */

import { ipcMain } from "electron";
import { IPC_CHANNELS } from "../../../shared/constants";
import type {
	GitHubImportResult,
	IPCResult,
	Task,
} from "../../../shared/types";
import type { AgentManager } from "../../agent";
import { projectStore } from "../../project-store";
import { createServerCard } from "../../server-board-actions";
import { featureProject } from "../server-feature-files";
import { attachGitHubIssueImages } from "../shared/issue-attachments";
import { createSpecForIssue } from "./spec-utils";
import { getGitHubConfig, githubFetch } from "./utils";

// What a server card takes (`shared_board/api.py`).
const SERVER_TITLE_MAX = 200;
const SERVER_DESCRIPTION_MAX = 20_000;

/**
 * Import multiple GitHub issues as tasks
 */
export function registerImportIssues(agentManager: AgentManager): void {
	ipcMain.handle(
		IPC_CHANNELS.GITHUB_IMPORT_ISSUES,
		async (
			_,
			projectId: string,
			issueNumbers: number[],
		): Promise<IPCResult<GitHubImportResult>> => {
			const project = featureProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}

			const config = getGitHubConfig(project);
			if (!config) {
				return {
					success: false,
					error: "No GitHub token or repository configured",
				};
			}

			let imported = 0;
			let failed = 0;
			const errors: string[] = [];
			const tasks: Task[] = [];

			for (const issueNumber of Array.isArray(issueNumbers) ? issueNumbers : []) {
				try {
					// From the renderer: a number, before it is put in a URL
					if (!Number.isInteger(issueNumber) || issueNumber <= 0) {
						throw new Error("Invalid issue number");
					}
					// Fetch issue details
					const issue = (await githubFetch(
						config.token,
						`/repos/${config.repo}/issues/${issueNumber}`,
					)) as {
						number: number;
						title: string;
						body?: string;
						labels: Array<{ name: string }>;
						html_url: string;
					};

					// Build description with metadata
					const labelNames = issue.labels.map((l) => l.name);
					const labelsString = labelNames.join(", ");
					const description = `# ${issue.title}

**GitHub Issue:** [#${issue.number}](${issue.html_url})
${labelsString ? `**Labels:** ${labelsString}` : ""}

## Description

${issue.body || "No description provided."}
`;

					// A server project's issue becomes a card of its shared board; the
					// server writes the spec and its agents run there.
					if (project.remote) {
						const card = await createServerCard(
							project,
							issue.title.slice(0, SERVER_TITLE_MAX),
							description.slice(0, SERVER_DESCRIPTION_MAX),
						);
						if (!card.success || !card.data) {
							throw new Error(card.error ?? "Server unavailable");
						}
						tasks.push(card.data);
						imported++;
						continue;
					}

					// Create spec directory and files (with coordinated numbering)
					const specData = await createSpecForIssue(
						project,
						issue.number,
						issue.title,
						description,
						issue.html_url,
						labelNames,
						project.settings?.mainBranch, // Pass project's configured main branch
					);

					// The screenshots pasted into the issue, downloaded here with
					// the token, so the attachments preflight reads them.
					await attachGitHubIssueImages(
						config.token,
						issue.body,
						issue.number,
						specData.specDir,
					);

					// Start spec creation with the existing spec directory
					agentManager.startSpecCreation(
						specData.specId,
						project.path,
						specData.taskDescription,
						specData.specDir,
						specData.metadata,
					);

					imported++;
				} catch (err) {
					failed++;
					errors.push(
						`Failed to import #${issueNumber}: ${err instanceof Error ? err.message : "Unknown error"}`,
					);
				}
			}
			// The board reads its cards through a short cache: the new ones are on it now.
			if (imported > 0 && !project.remote) projectStore.invalidateTasksCache(project.id);

			return {
				success: true,
				data: {
					success: failed === 0,
					imported,
					failed,
					errors: errors.length > 0 ? errors : undefined,
					tasks,
				},
			};
		},
	);
}

/**
 * Register all import-related handlers
 */
export function registerImportHandlers(agentManager: AgentManager): void {
	registerImportIssues(agentManager);
}
