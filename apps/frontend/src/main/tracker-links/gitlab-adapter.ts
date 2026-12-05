/**
 * GitLab's side of a card linked to an issue: `GET /projects/:id/issues/:iid`,
 * the comment written as a note (`POST …/issues/:iid/notes`) and removed
 * (`DELETE …/notes/:note_id`). The instance, project and token are the
 * project's own (`getGitLabConfig`: its `.env`, its saved GitLab account,
 * else its remote on the instance and the `glab` login). A server project's
 * cards are the server's: it has no GitLab link here.
 */
import type { TrackerTicket } from "../../shared/tracker-links";
import type { Project } from "../../shared/types";
import { readProjectForgeEnv } from "../forge/forge-credentials";
import { detectedGitLabProject, listGitRemotes } from "../forge/project-forge-binding";
import type { GitLabConfig } from "../ipc-handlers/gitlab/types";
import { encodeProjectPath, getGitLabConfig, gitlabFetch } from "../ipc-handlers/gitlab/utils";
import { TrackerLinkError } from "./adapter";
import { type ForgeIssueApi, forgeIssueAdapter } from "./forge-adapter";
import { textOf, webAddress } from "./forge-comment";

export interface GitLabAdapterDeps {
	available: (project: Project) => boolean;
	config: (project: Project) => Promise<GitLabConfig | null>;
	fetch: (token: string, instanceUrl: string, endpoint: string, options?: RequestInit) => Promise<unknown>;
}

/** GitLab switched on, or a token set without `GITLAB_ENABLED=false`, and a project known. */
function gitlabOn(project: Project): boolean {
	if (project.remote) return false;
	try {
		const vars = readProjectForgeEnv(project);
		const flag = vars.GITLAB_ENABLED?.trim().toLowerCase();
		if (flag === "false" || (flag !== "true" && !vars.GITLAB_TOKEN?.trim())) return false;
		const host = new URL(vars.GITLAB_INSTANCE_URL?.trim() || "https://gitlab.com").hostname;
		return Boolean(vars.GITLAB_PROJECT?.trim() || detectedGitLabProject(listGitRemotes(project.path), host));
	} catch {
		return false;
	}
}

export const defaultGitLabAdapterDeps: GitLabAdapterDeps = {
	available: gitlabOn,
	config: (project) => (project.remote ? Promise.resolve(null) : getGitLabConfig(project)),
	fetch: gitlabFetch,
};

export function gitlabApi(deps: GitLabAdapterDeps = defaultGitLabAdapterDeps): ForgeIssueApi {
	return {
		kind: "gitlab",
		available: (project) => deps.available(project),
		async call(project, path, init) {
			const config = deps.available(project) ? await deps.config(project) : null;
			if (!config) throw new TrackerLinkError("TRACKER_NOT_CONFIGURED");
			return deps.fetch(
				config.token,
				config.instanceUrl,
				`/projects/${encodeProjectPath(config.project)}${path}`,
				init
					? { method: init.method, ...(init.body !== undefined ? { body: JSON.stringify(init.body) } : {}) }
					: {},
			);
		},
		issuePath: (iid) => `/issues/${iid}`,
		commentsPath: (iid) => `/issues/${iid}/notes`,
		commentPath: (iid, noteId) => `/issues/${iid}/notes/${noteId}`,
		ticketOf(answer, iid): TrackerTicket | null {
			const issue = answer as {
				title?: unknown;
				state?: unknown;
				web_url?: unknown;
				issue_type?: unknown;
			} | null;
			if (!issue) return null;
			return {
				tracker: "gitlab",
				key: iid,
				url: webAddress(issue.web_url),
				title: textOf(issue.title) ?? "",
				state: textOf(issue.state),
				type: textOf(issue.issue_type),
			};
		},
	};
}

export const gitlabAdapter = (deps?: GitLabAdapterDeps) => forgeIssueAdapter(gitlabApi(deps));
