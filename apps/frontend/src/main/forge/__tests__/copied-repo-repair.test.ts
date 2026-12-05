/**
 * @vitest-environment node
 *
 * A forge repository one project's settings copied from another one is
 * cleared by the app itself, on all four forges; a repository that is the
 * project's own, a fork's upstream, or unknown elsewhere stays as saved.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitRemote } from "../project-forge-binding";

vi.mock("electron", async () => {
	const { sharedFakeSafeStorage } = await import(
		"../../../__tests__/helpers/fake-safe-storage"
	);
	return { safeStorage: sharedFakeSafeStorage().safeStorage };
});
vi.mock("../../cli-tool-manager", () => ({ getToolPath: (tool: string) => tool }));

import {
	findCopiedRepos,
	publishedRepository,
	repairCopiedForgeRepos,
	repairRegisteredProjects,
} from "../copied-repo-repair";

let root: string;
const remotesByPath = new Map<string, GitRemote[]>();
const log = vi.fn();

function project(name: string, env: string | null, ...urls: string[]) {
	const dir = path.join(root, name);
	mkdirSync(path.join(dir, ".workpilot"), { recursive: true });
	if (env !== null) writeFileSync(path.join(dir, ".workpilot", ".env"), env);
	remotesByPath.set(
		dir,
		urls.map((url, i) => ({ name: i === 0 ? "origin" : `r${i}`, url })),
	);
	return { id: `id-${name}`, name, path: dir, autoBuildPath: ".workpilot" };
}

const envOf = (p: { path: string }) =>
	readFileSync(path.join(p.path, ".workpilot", ".env"), "utf-8");

const deps = () => ({
	remotesOf: async (projectPath: string) => remotesByPath.get(projectPath) ?? [],
	log,
});

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "copied-repo-"));
	remotesByPath.clear();
	log.mockReset();
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("repairCopiedForgeRepos", () => {
	it("clears the GitHub repository a local-only project copied from another project", async () => {
		const owner = project("WorkPilot-AI", "", "git@github.com:krovomi/WorkPilot-AI.git");
		const copy = project(
			"Dotnet",
			"GITHUB_TOKEN=keep-me\nGITHUB_REPO=krovomi/WorkPilot-AI\nOTHER=1\n",
		);

		const repaired = await repairCopiedForgeRepos([owner, copy], deps());

		expect(repaired).toEqual([
			{
				projectId: "id-Dotnet",
				forge: "github",
				saved: "krovomi/WorkPilot-AI",
				ownerId: "id-WorkPilot-AI",
			},
		]);
		// The token stays, stored the way the file always stores it (encrypted).
		expect(envOf(copy)).toMatch(/^GITHUB_TOKEN=enc:\S+\nGITHUB_REPO=\nOTHER=1\n$/);
		expect(log).toHaveBeenCalledWith(expect.stringContaining("Dotnet: github repository"));
	});

	it("clears a copy on GitLab, Azure DevOps and Bitbucket, and only the repository keys", async () => {
		const owner = project(
			"owner",
			"",
			"https://gitlab.com/group/app.git",
			"https://dev.azure.com/org/Proj/_git/repo",
			"git@bitbucket.org:ws/shop.git",
		);
		const copy = project(
			"copy",
			[
				"GITLAB_INSTANCE_URL=https://gitlab.com",
				"GITLAB_PROJECT=group/app",
				"AZURE_DEVOPS_ORG_URL=https://dev.azure.com/org",
				"AZURE_DEVOPS_PROJECT=Proj",
				"AZURE_DEVOPS_REPOSITORY=repo",
				"BITBUCKET_WORKSPACE=ws",
				"BITBUCKET_REPO=shop",
				"",
			].join("\n"),
			"https://github.com/me/copy.git",
		);

		const repaired = await repairCopiedForgeRepos([owner, copy], deps());

		expect(repaired.map((r) => r.forge).sort()).toEqual(["azureDevOps", "bitbucket", "gitlab"]);
		expect(envOf(copy)).toBe(
			[
				"GITLAB_INSTANCE_URL=https://gitlab.com",
				"GITLAB_PROJECT=",
				"AZURE_DEVOPS_ORG_URL=https://dev.azure.com/org",
				"AZURE_DEVOPS_PROJECT=",
				"AZURE_DEVOPS_REPOSITORY=",
				"BITBUCKET_WORKSPACE=",
				"BITBUCKET_REPO=",
				"",
			].join("\n"),
		);
	});

	it("keeps the project's own repository, a fork's upstream and a repository nobody owns", async () => {
		const upstream = project("upstream", "", "https://github.com/org/tool.git");
		const own = project("own", "GITHUB_REPO=me/own\n", "https://github.com/me/own.git");
		const fork = project("fork", "GITHUB_REPO=org/tool\n", "https://github.com/me/tool.git");
		const unknown = project("unknown", "GITHUB_REPO=someone/else\n");

		expect(await repairCopiedForgeRepos([upstream, own, fork, unknown], deps())).toEqual([]);
		expect(envOf(own)).toBe("GITHUB_REPO=me/own\n");
		expect(envOf(fork)).toBe("GITHUB_REPO=org/tool\n");
		expect(envOf(unknown)).toBe("GITHUB_REPO=someone/else\n");
	});

	it("never judges a server project, a folder that is gone or a project not initialized", async () => {
		const owner = project("owner", "", "https://github.com/a/b.git");
		const server = { ...project("server", "GITHUB_REPO=a/b\n"), remote: { serverId: "s" } };
		const gone = project("gone", "GITHUB_REPO=a/b\n");
		rmSync(gone.path, { recursive: true });
		const bare = { ...project("bare", "GITHUB_REPO=a/b\n"), autoBuildPath: null };

		expect(await repairCopiedForgeRepos([owner, server, gone, bare], deps())).toEqual([]);
		expect(envOf(server)).toBe("GITHUB_REPO=a/b\n");
	});

	it("skips a project it cannot read or write and still repairs the others", async () => {
		const owner = project("owner", "", "https://github.com/a/b.git");
		const broken = project("broken", "GITHUB_REPO=a/b\n");
		const fine = project("fine", "GITHUB_REPO=a/b\n");
		const unreadable = project("unreadable", "GITHUB_REPO=a/b\n");

		const repaired = await repairCopiedForgeRepos([owner, broken, fine, unreadable], {
			...deps(),
			remotesOf: async (projectPath: string) => {
				if (projectPath === unreadable.path) throw new Error("git crashed");
				return remotesByPath.get(projectPath) ?? [];
			},
			clearKeys: (envPath: string, keys: readonly string[]) => {
				if (envPath.includes(`${path.sep}broken${path.sep}`)) throw new Error("read-only");
				writeFileSync(envPath, `${keys[0]}=\n`);
				return true;
			},
		});

		expect(repaired.map((r) => r.projectId)).toEqual(["id-fine"]);
		expect(envOf(fine)).toBe("GITHUB_REPO=\n");
		expect(envOf(broken)).toBe("GITHUB_REPO=a/b\n");
		expect(log).toHaveBeenCalledWith(expect.stringContaining("Could not clear"));
		expect(log).toHaveBeenCalledWith(expect.stringContaining("Could not read"));
	});

	it("logs to the console by default", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const owner = project("owner", "", "https://github.com/a/b.git");
		const copy = project("copy", "GITHUB_REPO=a/b\n");
		await repairCopiedForgeRepos([owner, copy], { remotesOf: deps().remotesOf });
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("copy: github repository a/b"));
		warn.mockRestore();
	});

	it("reports nothing when the file already holds no copied value to clear", async () => {
		const owner = project("owner", "", "https://github.com/a/b.git");
		const copy = project("copy", "GITHUB_REPO=a/b\n");
		const repaired = await repairCopiedForgeRepos([owner, copy], {
			...deps(),
			clearKeys: () => false,
		});
		expect(repaired).toEqual([]);
	});
});

describe("repairRegisteredProjects", () => {
	it("treats the app's own checkout and published repository as another project's", async () => {
		const appPath = path.join(root, "app");
		mkdirSync(appPath);
		writeFileSync(
			path.join(appPath, "package.json"),
			JSON.stringify({ repository: { url: "https://github.com/krovomi/WorkPilot-AI.git" } }),
		);
		const dotnet = project("Dotnet", "GITHUB_REPO=krovomi/WorkPilot-AI\n");
		const fromCheckout = project("Other", "GITHUB_REPO=me/workpilot-fork\n");
		remotesByPath.set(appPath, [{ name: "origin", url: "https://github.com/me/workpilot-fork" }]);

		const repaired = await repairRegisteredProjects([dotnet, fromCheckout], appPath, deps());

		expect(repaired.map((r) => [r.projectId, r.ownerId])).toEqual([
			["id-Dotnet", "WorkPilot"],
			["id-Other", "WorkPilot"],
		]);
		expect(envOf(dotnet)).toBe("GITHUB_REPO=\n");
	});

	it("reads the published repository as a string or an object, or none", () => {
		const appPath = path.join(root, "pkg");
		mkdirSync(appPath);
		expect(publishedRepository(appPath)).toEqual([]);
		writeFileSync(path.join(appPath, "package.json"), JSON.stringify({ repository: "git@github.com:a/b.git" }));
		expect(publishedRepository(appPath)).toEqual([{ name: "package", url: "git@github.com:a/b.git" }]);
		writeFileSync(path.join(appPath, "package.json"), JSON.stringify({ name: "x" }));
		expect(publishedRepository(appPath)).toEqual([]);
	});
});

describe("findCopiedRepos", () => {
	it("matches names whatever their case and ignores a binding with nothing saved", () => {
		const none = { status: "none" as const, saved: null, candidates: [] };
		const bindings = (github: object) => ({
			github: { ...none, ...github },
			gitlab: none,
			azureDevOps: none,
			bitbucket: none,
		});
		expect(
			findCopiedRepos([
				{ id: "a", bindings: bindings({ status: "noRemote", saved: "Org/Repo" }) },
				{
					id: "b",
					bindings: bindings({
						status: "matched",
						saved: "org/repo",
						candidates: [{ label: "org/repo", fix: {} }],
					}),
				},
				{ id: "c", bindings: bindings({ status: "noRemote", saved: null }) },
			]),
		).toEqual([{ projectId: "a", forge: "github", saved: "Org/Repo", ownerId: "b" }]);
	});
});
