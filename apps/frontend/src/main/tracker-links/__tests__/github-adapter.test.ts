/**
 * @vitest-environment node
 *
 * GitHub's side of a linked card: the issue read by number with the
 * project's own repository and token, the comment written as inert Markdown
 * and removed, and what a missing issue or comment means.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../shared/types";

const env = vi.hoisted(() => ({ vars: {} as Record<string, string>, throws: false, remotes: [] as unknown[] }));
const api = vi.hoisted(() => ({ config: vi.fn(), fetch: vi.fn() }));

vi.mock("../../forge/forge-credentials", () => ({
	readProjectForgeEnv: () => {
		if (env.throws) throw new Error("unreadable");
		return env.vars;
	},
}));
vi.mock("../../forge/project-forge-binding", () => ({
	listGitRemotes: () => env.remotes,
	detectedGitHubRepo: (remotes: unknown[]) => (remotes.length > 0 ? "acme/from-remote" : null),
}));
vi.mock("../../ipc-handlers/github/utils", () => ({
	getGitHubConfig: api.config,
	githubFetch: api.fetch,
	normalizeRepoReference: (value: string) => value.trim(),
	isRepoFullName: (value: string) => /^[\w.-]+\/[\w.-]+$/.test(value),
}));

import { TrackerLinkError } from "../adapter";
import { defaultGitHubAdapterDeps, githubAdapter } from "../github-adapter";

const project = { id: "p1", name: "Shop", path: "/repo", autoBuildPath: ".workpilot" } as Project;
const ON = { GITHUB_ENABLED: "true", GITHUB_REPO: "acme/shop" };
const CONFIG = { token: "pat-test", repo: "acme/shop" };

beforeEach(() => {
	env.vars = { ...ON };
	env.throws = false;
	env.remotes = [];
	api.config.mockReset().mockReturnValue(CONFIG);
	api.fetch.mockReset();
});

const code = (error: unknown) => (error as TrackerLinkError).code;

describe("whether a project has GitHub", () => {
	it("needs GitHub switched on and a repository", () => {
		const github = githubAdapter();
		expect(github.kind).toBe("github");
		expect(github.available(project)).toBe(true);
		env.vars = { ...ON, GITHUB_ENABLED: "False" };
		expect(github.available(project)).toBe(false);
		env.vars = { GITHUB_ENABLED: "true" };
		expect(github.available(project)).toBe(false);
		env.remotes = [{ name: "origin", url: "git@github.com:acme/from-remote.git" }];
		expect(github.available(project)).toBe(true);
	});

	it("takes a token as switched on in an older settings file", () => {
		env.vars = { GITHUB_TOKEN: "pat", GITHUB_REPO: "acme/shop" };
		expect(githubAdapter().available(project)).toBe(true);
		env.vars = { GITHUB_TOKEN: " ", GITHUB_REPO: "acme/shop" };
		expect(githubAdapter().available(project)).toBe(false);
		env.vars = {};
		expect(githubAdapter().available(project)).toBe(false);
	});

	it("is off for a server project, or settings it cannot read", () => {
		expect(githubAdapter().available({ ...project, remote: { id: "s" } } as unknown as Project)).toBe(false);
		env.throws = true;
		expect(githubAdapter().available(project)).toBe(false);
	});

	it("reads no configuration for a server project", () => {
		expect(defaultGitHubAdapterDeps.config({ ...project, remote: { id: "s" } } as unknown as Project)).toBeNull();
		expect(api.config).not.toHaveBeenCalled();
		expect(defaultGitHubAdapterDeps.config(project)).toBe(CONFIG);
	});
});

describe("the issue read by number", () => {
	it("becomes a ticket of the model, from the project's repository", async () => {
		api.fetch.mockResolvedValue({
			number: 99,
			title: "Cart is empty",
			state: "open",
			html_url: "https://github.com/acme/shop/issues/42",
			type: { name: "Bug" },
		});
		await expect(githubAdapter().lookup(project, "42")).resolves.toEqual({
			tracker: "github",
			key: "42",
			url: "https://github.com/acme/shop/issues/42",
			title: "Cart is empty",
			state: "open",
			type: "Bug",
		});
		expect(api.fetch).toHaveBeenCalledWith("pat-test", "/repos/acme/shop/issues/42", {});
	});

	it("keeps no address that is not a web page, nor a missing title", async () => {
		api.fetch.mockResolvedValue({ html_url: "javascript:x", type: null });
		await expect(githubAdapter().lookup(project, "1")).resolves.toEqual({
			tracker: "github",
			key: "1",
			url: "",
			title: "",
			state: undefined,
			type: undefined,
		});
	});

	it("is not found for a pull request, an empty answer or a missing issue", async () => {
		api.fetch.mockResolvedValueOnce({ number: 5, pull_request: { url: "x" } });
		expect(code(await githubAdapter().lookup(project, "5").catch((e) => e))).toBe("TRACKER_TICKET_NOT_FOUND");
		api.fetch.mockResolvedValueOnce(null);
		expect(code(await githubAdapter().lookup(project, "5").catch((e) => e))).toBe("TRACKER_TICKET_NOT_FOUND");
		api.fetch.mockRejectedValueOnce(new Error("GitHub API error: 404 Not Found - {}"));
		expect(code(await githubAdapter().lookup(project, "5").catch((e) => e))).toBe("TRACKER_TICKET_NOT_FOUND");
		api.fetch.mockRejectedValueOnce(new Error("GitHub API error: 410 Gone - {}"));
		expect(code(await githubAdapter().lookup(project, "5").catch((e) => e))).toBe("TRACKER_TICKET_NOT_FOUND");
	});

	it("says GitHub's own words for another failure", async () => {
		api.fetch.mockRejectedValue(new Error("GitHub API error: 401 Unauthorized - Bad credentials"));
		await expect(githubAdapter().lookup(project, "5")).rejects.toThrow("401 Unauthorized");
	});

	it("refuses a key that is not a number, before any call", async () => {
		expect(code(await githubAdapter().lookup(project, "../5").catch((e) => e))).toBe("TRACKER_INVALID_KEY");
		expect(api.fetch).not.toHaveBeenCalled();
	});

	it("needs the project's GitHub", async () => {
		api.config.mockReturnValue(null);
		expect(code(await githubAdapter().lookup(project, "5").catch((e) => e))).toBe("TRACKER_NOT_CONFIGURED");
		api.config.mockReturnValue({ token: "t", repo: "acme/shop/../x" });
		expect(code(await githubAdapter().lookup(project, "5").catch((e) => e))).toBe("TRACKER_NOT_CONFIGURED");
		api.config.mockReturnValue(CONFIG);
		env.vars = { GITHUB_ENABLED: "false", GITHUB_REPO: "acme/shop" };
		expect(code(await githubAdapter().lookup(project, "5").catch((e) => e))).toBe("TRACKER_NOT_CONFIGURED");
		expect(api.fetch).not.toHaveBeenCalled();
	});
});

describe("the comment that names the card", () => {
	it("is written as inert Markdown, and its id kept", async () => {
		api.fetch.mockResolvedValue({ id: 3141 });
		await expect(githubAdapter().addComment(project, "42", "Task “@bob” — search for #42")).resolves.toBe("3141");
		expect(api.fetch).toHaveBeenCalledWith("pat-test", "/repos/acme/shop/issues/42/comments", {
			method: "POST",
			body: JSON.stringify({ body: "Task `“@bob”` — search for `#42`" }),
			headers: { "Content-Type": "application/json" },
		});
	});

	it("fails to save when GitHub gives no id", async () => {
		api.fetch.mockResolvedValue({});
		expect(code(await githubAdapter().addComment(project, "42", "x").catch((e) => e))).toBe("TRACKER_SAVE_FAILED");
	});

	it("is removed by its id, and one GitHub no longer has is removed already", async () => {
		api.fetch.mockResolvedValueOnce(null);
		await githubAdapter().deleteComment(project, "42", "3141");
		expect(api.fetch).toHaveBeenCalledWith("pat-test", "/repos/acme/shop/issues/comments/3141", { method: "DELETE" });
		api.fetch.mockRejectedValueOnce(new Error("GitHub API error: 404 Not Found"));
		await expect(githubAdapter().deleteComment(project, "42", "3141")).resolves.toBeUndefined();
		api.fetch.mockRejectedValueOnce(new Error("GitHub API error: 403 Forbidden"));
		await expect(githubAdapter().deleteComment(project, "42", "3141")).rejects.toThrow("403");
	});

	it("is never removed by an id this app could not have written", async () => {
		await githubAdapter().deleteComment(project, "42", "1/../../x");
		expect(api.fetch).not.toHaveBeenCalled();
	});
});
