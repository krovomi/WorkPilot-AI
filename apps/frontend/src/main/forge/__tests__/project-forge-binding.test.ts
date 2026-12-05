/**
 * @vitest-environment node
 *
 * A project's forge settings against the remotes of its checkout: the remotes
 * read from git, the repository detected when none is saved, and a saved one
 * that names none of the project's remotes reported with the fixes offered.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const git = vi.hoisted(() => ({ output: "" as string | Error, calls: 0 }));

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	execFileSync: (_cmd: string, args: string[]) => {
		git.calls += 1;
		expect(args).toEqual(["remote", "-v"]);
		if (git.output instanceof Error) throw git.output;
		return git.output;
	},
	execFile: (
		_cmd: string,
		args: string[],
		_options: unknown,
		callback: (error: Error | null, stdout: string) => void,
	) => {
		git.calls += 1;
		expect(args).toEqual(["remote", "-v"]);
		if (git.output instanceof Error) callback(git.output, "");
		else callback(null, git.output);
	},
}));
vi.mock("../../cli-tool-manager", () => ({ getToolPath: (tool: string) => tool }));

import {
	azureDevOpsBinding,
	bitbucketBinding,
	detectedGitHubRepo,
	detectedGitLabProject,
	forgetGitRemotes,
	githubBinding,
	gitlabBinding,
	listGitRemotes,
	listGitRemotesAsync,
	parseGitRemoteList,
	projectForgeBindings,
} from "../project-forge-binding";

const remotes = (...urls: string[]) => urls.map((url, i) => ({ name: i === 0 ? "origin" : `r${i}`, url }));

beforeEach(() => {
	git.output = "";
	git.calls = 0;
	forgetGitRemotes();
});

describe("parseGitRemoteList", () => {
	it("keeps one URL per remote, the fetch one, origin first", () => {
		expect(
			parseGitRemoteList(
				"upstream\thttps://github.com/up/x.git (fetch)\r\n" +
					"upstream\thttps://github.com/up/x.git (push)\n" +
					"origin\tgit@github.com:me/x.git (push)\n" +
					"origin\tgit@github.com:me/x.git (fetch)\n" +
					"pushonly\thttps://github.com/p/x.git (push)\n" +
					"garbage line\n",
			),
		).toEqual([
			{ name: "origin", url: "git@github.com:me/x.git" },
			{ name: "upstream", url: "https://github.com/up/x.git" },
			{ name: "pushonly", url: "https://github.com/p/x.git" },
		]);
	});
});

describe("listGitRemotes", () => {
	it("asks git once within the cache window, again once forgotten", () => {
		git.output = "origin\thttps://github.com/me/x.git (fetch)\n";
		expect(listGitRemotes("/p")).toEqual([{ name: "origin", url: "https://github.com/me/x.git" }]);
		expect(listGitRemotes("/p")).toHaveLength(1);
		expect(git.calls).toBe(1);

		forgetGitRemotes("/p");
		git.output = "";
		expect(listGitRemotes("/p")).toEqual([]);
		expect(git.calls).toBe(2);
	});

	it("answers no remote for a folder git refuses", () => {
		git.output = new Error("not a git repository");
		expect(listGitRemotes("/nope")).toEqual([]);
	});
});

describe("listGitRemotesAsync", () => {
	it("shares the cache with listGitRemotes and answers no remote when git refuses", async () => {
		git.output = "origin\thttps://github.com/me/x.git (fetch)\n";
		expect(await listGitRemotesAsync("/p")).toEqual([
			{ name: "origin", url: "https://github.com/me/x.git" },
		]);
		expect(await listGitRemotesAsync("/p")).toHaveLength(1);
		expect(listGitRemotes("/p")).toHaveLength(1);
		expect(git.calls).toBe(1);

		git.output = new Error("not a git repository");
		expect(await listGitRemotesAsync("/nope")).toEqual([]);
	});
});

describe("detection", () => {
	it("takes the first remote on the forge, origin first", () => {
		const list = remotes("https://gitlab.acme.dev/g/p.git", "https://github.com/me/x", "git@github.com:up/x.git");
		expect(detectedGitHubRepo(list)).toBe("me/x");
		expect(detectedGitLabProject(list, "gitlab.acme.dev")).toBe("g/p");
		expect(detectedGitLabProject(list, "gitlab.com")).toBeNull();
		expect(detectedGitHubRepo([])).toBeNull();
	});
});

describe("githubBinding", () => {
	it("matches a saved repository with one of the remotes, whatever its case", () => {
		const binding = githubBinding("Me/X", remotes("https://github.com/me/x.git"));
		expect(binding.status).toBe("matched");
		expect(binding.candidates).toEqual([{ label: "me/x", fix: { githubRepo: "me/x" } }]);
	});

	it("reports another project's repository as a mismatch, with the remote as the fix", () => {
		const binding = githubBinding(
			"krovomi/WorkPilot-AI",
			remotes("https://github.com/leub/dotnet.git", "https://github.com/leub/dotnet.git"),
		);
		expect(binding).toEqual({
			status: "mismatch",
			saved: "krovomi/WorkPilot-AI",
			candidates: [{ label: "leub/dotnet", fix: { githubRepo: "leub/dotnet" } }],
		});
	});

	it("reports a mismatch with no fix when the project lives on another forge", () => {
		const binding = githubBinding("krovomi/WorkPilot-AI", remotes("https://gitlab.com/g/p.git"));
		expect(binding.status).toBe("mismatch");
		expect(binding.candidates).toEqual([]);
	});

	it("reports a repository saved in a project with no remote at all", () => {
		// The Dotnet project: local only, holding another project's repository.
		expect(githubBinding("krovomi/WorkPilot-AI", [])).toEqual({
			status: "noRemote",
			saved: "krovomi/WorkPilot-AI",
			candidates: [],
		});
	});

	it("says detected or none for the other cases", () => {
		expect(githubBinding("", remotes("https://github.com/me/x")).status).toBe("detected");
		expect(githubBinding("  ", []).status).toBe("none");
	});
});

describe("gitlabBinding", () => {
	it("compares the project path on the configured instance", () => {
		const list = remotes("git@gitlab.acme.dev:team/app.git");
		expect(gitlabBinding("team/app", "gitlab.acme.dev", list).status).toBe("matched");
		expect(gitlabBinding("other/app", "gitlab.acme.dev", list).status).toBe("mismatch");
		expect(gitlabBinding("", "gitlab.acme.dev", list).candidates[0]?.fix).toEqual({
			gitlabProject: "team/app",
		});
	});

	it("cannot verify a numeric project id", () => {
		expect(gitlabBinding("1234", "gitlab.com", remotes("https://gitlab.com/g/p")).status).toBe(
			"unverified",
		);
	});

	it("reports a project saved where the checkout has no remote, numeric or not", () => {
		expect(gitlabBinding("team/app", "gitlab.com", []).status).toBe("noRemote");
		expect(gitlabBinding("1234", "gitlab.com", []).status).toBe("noRemote");
	});
});

describe("azureDevOpsBinding", () => {
	const list = remotes("https://acme@dev.azure.com/acme/Shop/_git/api");

	it("matches organization, project and repository, whatever the case", () => {
		expect(
			azureDevOpsBinding(
				{
					azureDevOpsOrgUrl: "https://dev.azure.com/ACME/",
					azureDevOpsProject: "shop",
					azureDevOpsRepository: "API",
				},
				list,
			).status,
		).toBe("matched");
		// The organization as visualstudio.com names it is the same one.
		expect(
			azureDevOpsBinding(
				{ azureDevOpsOrgUrl: "https://acme.visualstudio.com", azureDevOpsProject: "Shop" },
				list,
			).status,
		).toBe("matched");
	});

	it("reports another repository, and offers the remote's three settings", () => {
		const binding = azureDevOpsBinding(
			{ azureDevOpsOrgUrl: "https://dev.azure.com/acme", azureDevOpsProject: "Shop", azureDevOpsRepository: "web" },
			list,
		);
		expect(binding.status).toBe("mismatch");
		expect(binding.saved).toBe("acme/Shop/web");
		expect(binding.candidates).toEqual([
			{
				label: "acme/Shop/api",
				fix: {
					azureDevOpsOrgUrl: "https://dev.azure.com/acme",
					azureDevOpsProject: "Shop",
					azureDevOpsRepository: "api",
				},
			},
		]);
	});

	it("says detected without a saved project, and ignores an organization URL it cannot read", () => {
		expect(azureDevOpsBinding({}, list).status).toBe("detected");
		expect(
			azureDevOpsBinding({ azureDevOpsOrgUrl: "not a url", azureDevOpsProject: "Shop" }, list).saved,
		).toBe("Shop");
		expect(
			azureDevOpsBinding({ azureDevOpsOrgUrl: "https://example.com/x", azureDevOpsProject: "Shop" }, list).status,
		).toBe("matched");
		expect(azureDevOpsBinding({}, [...list, ...list]).candidates).toHaveLength(1);
	});
});

describe("bitbucketBinding", () => {
	const list = remotes("git@bitbucket.org:acme/web.git", "https://dev@bitbucket.org/acme/web.git");

	it("matches the workspace and repository of a bitbucket.org remote, case aside", () => {
		expect(bitbucketBinding({ bitbucketWorkspace: "Acme", bitbucketRepo: "Web" }, list)).toEqual({
			status: "matched",
			saved: "Acme/Web",
			candidates: [{ label: "acme/web", fix: { bitbucketWorkspace: "acme", bitbucketRepo: "web" } }],
		});
		expect(bitbucketBinding({ bitbucketRepo: "https://bitbucket.org/acme/web.git" }, list).status).toBe(
			"matched",
		);
	});

	it("reports another repository, and one saved in a project with no remote", () => {
		expect(bitbucketBinding({ bitbucketWorkspace: "acme", bitbucketRepo: "site" }, list)).toMatchObject({
			status: "mismatch",
			saved: "acme/site",
		});
		expect(bitbucketBinding({ bitbucketRepo: "acme/site" }, [])).toEqual({
			status: "noRemote",
			saved: "acme/site",
			candidates: [],
		});
		// Only a GitHub remote: none of the project's remotes is on Bitbucket.
		expect(
			bitbucketBinding({ bitbucketRepo: "acme/site" }, remotes("https://github.com/me/x")),
		).toMatchObject({ status: "mismatch", candidates: [] });
	});

	it("names what was typed when it is no repository, and detects one when nothing is saved", () => {
		expect(bitbucketBinding({ bitbucketWorkspace: "acme" }, [])).toMatchObject({
			status: "noRemote",
			saved: "acme",
		});
		expect(bitbucketBinding({}, list)).toMatchObject({ status: "detected", saved: null });
		expect(bitbucketBinding({ bitbucketWorkspace: " ", bitbucketRepo: "" }, [])).toMatchObject({
			status: "none",
		});
	});
});

describe("projectForgeBindings", () => {
	it("reads the three forges from the settings keys, normalized", () => {
		const bindings = projectForgeBindings(
			{
				GITHUB_REPO: "https://github.com/me/x.git",
				GITLAB_PROJECT: "team/app",
				GITLAB_INSTANCE_URL: "https://gitlab.acme.dev",
				AZURE_DEVOPS_PROJECT: "Shop",
			},
			remotes("https://github.com/me/x", "https://gitlab.acme.dev/team/app"),
			{
				githubRepo: (value) => value.replace("https://github.com/", "").replace(/\.git$/, ""),
				gitlabProject: (value) => value,
			},
		);
		expect(bindings.github.status).toBe("matched");
		expect(bindings.gitlab.status).toBe("matched");
		expect(bindings.azureDevOps.status).toBe("mismatch");
		expect(bindings.bitbucket.status).toBe("none");
		expect(
			projectForgeBindings(
				{ BITBUCKET_WORKSPACE: "acme", BITBUCKET_REPO: "web" },
				remotes("git@bitbucket.org:acme/web.git"),
				{ githubRepo: (v) => v, gitlabProject: (v) => v },
			).bitbucket.status,
		).toBe("matched");
	});

	it("falls back to gitlab.com for a missing or unreadable instance URL", () => {
		const identity = { githubRepo: (v: string) => v, gitlabProject: (v: string) => v };
		const list = remotes("https://gitlab.com/g/p");
		expect(projectForgeBindings({}, list, identity).gitlab.status).toBe("detected");
		expect(projectForgeBindings({ GITLAB_INSTANCE_URL: "::" }, list, identity).gitlab.status).toBe("detected");
	});
});
