/**
 * @vitest-environment node
 *
 * GitLab's side of a linked card: the issue read by iid with the project's
 * own instance, project and token, the comment written as an inert note and
 * removed.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../shared/types";

const env = vi.hoisted(() => ({ vars: {} as Record<string, string>, throws: false, remotes: [] as unknown[] }));
const api = vi.hoisted(() => ({ config: vi.fn(), fetch: vi.fn(), hosts: [] as string[] }));

vi.mock("../../forge/forge-credentials", () => ({
	readProjectForgeEnv: () => {
		if (env.throws) throw new Error("unreadable");
		return env.vars;
	},
}));
vi.mock("../../forge/project-forge-binding", () => ({
	listGitRemotes: () => env.remotes,
	detectedGitLabProject: (remotes: unknown[], host: string) => {
		api.hosts.push(host);
		return remotes.length > 0 ? "group/from-remote" : null;
	},
}));
vi.mock("../../ipc-handlers/gitlab/utils", () => ({
	getGitLabConfig: api.config,
	gitlabFetch: api.fetch,
	encodeProjectPath: (path: string) => encodeURIComponent(path),
}));

import type { TrackerLinkError } from "../adapter";
import { defaultGitLabAdapterDeps, gitlabAdapter } from "../gitlab-adapter";

const project = { id: "p1", name: "Shop", path: "/repo", autoBuildPath: ".workpilot" } as Project;
const ON = { GITLAB_TOKEN: "glpat", GITLAB_PROJECT: "group/shop" };
const CONFIG = { token: "glpat", instanceUrl: "https://gitlab.acme.dev", project: "group/shop" };

beforeEach(() => {
	env.vars = { ...ON };
	env.throws = false;
	env.remotes = [];
	api.hosts = [];
	api.config.mockReset().mockResolvedValue(CONFIG);
	api.fetch.mockReset();
});

const code = (error: unknown) => (error as TrackerLinkError).code;

describe("whether a project has GitLab", () => {
	it("needs a token or GitLab switched on, and a project", () => {
		const gitlab = gitlabAdapter();
		expect(gitlab.kind).toBe("gitlab");
		expect(gitlab.available(project)).toBe(true);
		env.vars = { ...ON, GITLAB_ENABLED: "false" };
		expect(gitlab.available(project)).toBe(false);
		env.vars = { GITLAB_PROJECT: "group/shop" };
		expect(gitlab.available(project)).toBe(false);
		env.vars = { GITLAB_ENABLED: "TRUE", GITLAB_PROJECT: "group/shop" };
		expect(gitlab.available(project)).toBe(true);
		env.vars = { GITLAB_TOKEN: "glpat" };
		expect(gitlab.available(project)).toBe(false);
	});

	it("looks for the project's remote on its instance", () => {
		env.vars = { GITLAB_TOKEN: "glpat", GITLAB_INSTANCE_URL: "https://gitlab.acme.dev/" };
		env.remotes = [{ name: "origin", url: "git@gitlab.acme.dev:group/shop.git" }];
		expect(gitlabAdapter().available(project)).toBe(true);
		env.vars = { GITLAB_TOKEN: "glpat" };
		expect(gitlabAdapter().available(project)).toBe(true);
		expect(api.hosts).toEqual(["gitlab.acme.dev", "gitlab.com"]);
	});

	it("is off for a server project, settings it cannot read or an instance that is no URL", () => {
		expect(gitlabAdapter().available({ ...project, remote: { id: "s" } } as unknown as Project)).toBe(false);
		env.vars = { GITLAB_TOKEN: "glpat", GITLAB_INSTANCE_URL: "not a url" };
		expect(gitlabAdapter().available(project)).toBe(false);
		env.throws = true;
		expect(gitlabAdapter().available(project)).toBe(false);
	});

	it("reads no configuration for a server project", async () => {
		await expect(defaultGitLabAdapterDeps.config({ ...project, remote: { id: "s" } } as unknown as Project)).resolves.toBeNull();
		expect(api.config).not.toHaveBeenCalled();
		await expect(defaultGitLabAdapterDeps.config(project)).resolves.toBe(CONFIG);
	});
});

describe("the issue read by iid", () => {
	it("becomes a ticket of the model, from the project's instance", async () => {
		api.fetch.mockResolvedValue({
			iid: 7,
			title: "Login fails",
			state: "opened",
			web_url: "https://gitlab.acme.dev/group/shop/-/issues/7",
			issue_type: "incident",
		});
		await expect(gitlabAdapter().lookup(project, "7")).resolves.toEqual({
			tracker: "gitlab",
			key: "7",
			url: "https://gitlab.acme.dev/group/shop/-/issues/7",
			title: "Login fails",
			state: "opened",
			type: "incident",
		});
		expect(api.fetch).toHaveBeenCalledWith("glpat", "https://gitlab.acme.dev", "/projects/group%2Fshop/issues/7", {});
	});

	it("keeps nothing it cannot use", async () => {
		api.fetch.mockResolvedValue({ web_url: "ftp://x" });
		await expect(gitlabAdapter().lookup(project, "7")).resolves.toEqual({
			tracker: "gitlab",
			key: "7",
			url: "",
			title: "",
			state: undefined,
			type: undefined,
		});
	});

	it("is not found for an empty answer or a missing issue", async () => {
		api.fetch.mockResolvedValueOnce(null);
		expect(code(await gitlabAdapter().lookup(project, "7").catch((e) => e))).toBe("TRACKER_TICKET_NOT_FOUND");
		api.fetch.mockRejectedValueOnce(new Error("GitLab API error: 404 Not Found - {}"));
		expect(code(await gitlabAdapter().lookup(project, "7").catch((e) => e))).toBe("TRACKER_TICKET_NOT_FOUND");
	});

	it("needs the project's GitLab", async () => {
		api.config.mockResolvedValue(null);
		expect(code(await gitlabAdapter().lookup(project, "7").catch((e) => e))).toBe("TRACKER_NOT_CONFIGURED");
		api.config.mockResolvedValue(CONFIG);
		env.vars = { ...ON, GITLAB_ENABLED: "false" };
		expect(code(await gitlabAdapter().lookup(project, "7").catch((e) => e))).toBe("TRACKER_NOT_CONFIGURED");
		expect(api.fetch).not.toHaveBeenCalled();
	});
});

describe("the note that names the card", () => {
	it("is written as inert Markdown, and its id kept", async () => {
		api.fetch.mockResolvedValue({ id: 55 });
		await expect(gitlabAdapter().addComment(project, "7", "/close @all")).resolves.toBe("55");
		expect(api.fetch).toHaveBeenCalledWith("glpat", "https://gitlab.acme.dev", "/projects/group%2Fshop/issues/7/notes", {
			method: "POST",
			body: JSON.stringify({ body: "\\/close `@all`" }),
		});
	});

	it("is removed by its id, and one GitLab no longer has is removed already", async () => {
		api.fetch.mockResolvedValueOnce(null);
		await gitlabAdapter().deleteComment(project, "7", "55");
		expect(api.fetch).toHaveBeenCalledWith(
			"glpat",
			"https://gitlab.acme.dev",
			"/projects/group%2Fshop/issues/7/notes/55",
			{ method: "DELETE" },
		);
		api.fetch.mockRejectedValueOnce(new Error("GitLab API error: 404 Not Found"));
		await expect(gitlabAdapter().deleteComment(project, "7", "55")).resolves.toBeUndefined();
	});

	it("refuses a key that is not a number", async () => {
		expect(code(await gitlabAdapter().deleteComment(project, "x", "55").catch((e) => e))).toBe("TRACKER_INVALID_KEY");
		expect(api.fetch).not.toHaveBeenCalled();
	});
});
