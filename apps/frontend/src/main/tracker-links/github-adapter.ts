/**
 * GitHub's side of a card linked to an issue: `GET /repos/{repo}/issues/{n}`
 * (a pull request is not an issue here), the comment written with
 * `POST …/issues/{n}/comments` and removed with
 * `DELETE …/issues/comments/{id}`. The repository and token are the
 * project's own (`getGitHubConfig`: its `.env`, its saved GitHub account,
 * else its github.com remote and the `gh` login). A server project's cards
 * are the server's: it has no GitHub link here.
 */
import type { TrackerTicket } from "../../shared/tracker-links";
import type { Project } from "../../shared/types";
import { readProjectForgeEnv } from "../forge/forge-credentials";
import { detectedGitHubRepo, listGitRemotes } from "../forge/project-forge-binding";
import { getGitHubConfig, githubFetch, isRepoFullName, normalizeRepoReference } from "../ipc-handlers/github/utils";
import type { GitHubConfig } from "../ipc-handlers/github/types";
import { TrackerLinkError } from "./adapter";
import { type ForgeIssueApi, forgeIssueAdapter } from "./forge-adapter";
import { textOf, webAddress } from "./forge-comment";

export interface GitHubAdapterDeps {
	available: (project: Project) => boolean;
	config: (project: Project) => GitHubConfig | null;
	fetch: (token: string, endpoint: string, options?: RequestInit) => Promise<unknown>;
}

/** GitHub switched on (or a token set, for an older `.env`) and a repository known. */
function githubOn(project: Project): boolean {
	if (project.remote) return false;
	try {
		const vars = readProjectForgeEnv(project);
		const flag = vars.GITHUB_ENABLED?.trim().toLowerCase();
		const on = flag !== undefined ? flag === "true" : Boolean(vars.GITHUB_TOKEN?.trim());
		if (!on) return false;
		return Boolean(normalizeRepoReference(vars.GITHUB_REPO ?? "") || detectedGitHubRepo(listGitRemotes(project.path)));
	} catch {
		return false;
	}
}

export const defaultGitHubAdapterDeps: GitHubAdapterDeps = {
	available: githubOn,
	config: (project) => (project.remote ? null : getGitHubConfig(project)),
	fetch: githubFetch,
};

export function githubApi(deps: GitHubAdapterDeps = defaultGitHubAdapterDeps): ForgeIssueApi {
	return {
		kind: "github",
		available: (project) => deps.available(project),
		call(project, path, init) {
			const config = deps.config(project);
			if (!config || !deps.available(project) || !isRepoFullName(config.repo)) {
				return Promise.reject(new TrackerLinkError("TRACKER_NOT_CONFIGURED"));
			}
			return deps.fetch(
				config.token,
				`/repos/${config.repo}${path}`,
				init
					? {
							method: init.method,
							...(init.body !== undefined
								? { body: JSON.stringify(init.body), headers: { "Content-Type": "application/json" } }
								: {}),
						}
					: {},
			);
		},
		issuePath: (number) => `/issues/${number}`,
		commentsPath: (number) => `/issues/${number}/comments`,
		// GitHub names an issue comment by its id alone.
		commentPath: (_number, commentId) => `/issues/comments/${commentId}`,
		ticketOf(answer, number): TrackerTicket | null {
			const issue = answer as {
				title?: unknown;
				state?: unknown;
				html_url?: unknown;
				pull_request?: unknown;
				type?: { name?: unknown } | null;
			} | null;
			if (!issue || issue.pull_request) return null;
			return {
				tracker: "github",
				key: number,
				url: webAddress(issue.html_url),
				title: textOf(issue.title) ?? "",
				state: textOf(issue.state),
				type: textOf(issue.type?.name),
			};
		},
	};
}

export const githubAdapter = (deps?: GitHubAdapterDeps) => forgeIssueAdapter(githubApi(deps));
