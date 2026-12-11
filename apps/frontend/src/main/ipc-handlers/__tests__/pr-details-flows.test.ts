/**
 * The PR details view, from a task's PR link to what it shows: a GitHub PR
 * read through the REST API, an Azure DevOps PR read by the static script,
 * and every way either can fail without inventing a PR.
 */
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
	githubFetch: vi.fn(),
	getGitHubConfig: vi.fn(),
	findTaskAndProject: vi.fn(),
	spawn: vi.fn(),
}));

vi.mock("electron", () => ({
	app: { getPath: () => "/tmp" },
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => Promise<unknown>) => mocks.handlers.set(channel, fn),
	},
}));
vi.mock("../github/utils", () => ({ getGitHubConfig: mocks.getGitHubConfig, githubFetch: mocks.githubFetch }));
vi.mock("../task/shared", () => ({ findTaskAndProject: mocks.findTaskAndProject }));
vi.mock("../../project-env-file", () => ({ readProjectEnv: vi.fn(() => ({})) }));
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => "/app/python/bin/python3" }));
vi.mock("../../updater/path-resolver", () => ({ getEffectiveSourcePath: () => "/app/backend" }));
vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const mocked = { ...actual, spawn: mocks.spawn };
	return { ...mocked, default: mocked };
});

import type { Project } from "../../../shared/types";
import { IPC_CHANNELS } from "../../../shared/constants";
import { getAzureDevOpsPRDetails, registerPRDetailsHandlers } from "../pr-details-handlers";

type Details = {
	success: boolean;
	error?: string;
	data?: { data: Record<string, unknown> & { files: Array<Record<string, unknown>> } };
};

registerPRDetailsHandlers();
const prDetails = (...args: unknown[]) => {
	const handler = mocks.handlers.get(IPC_CHANNELS.PR_DETAILS);
	if (!handler) throw new Error("PR_DETAILS not registered");
	return handler({}, ...args) as Promise<Details>;
};

const project = { id: "p1", path: "/projects/demo" } as unknown as Project;
const AZURE_URL = "https://dev.azure.com/org/proj/_git/repo/pullrequest/7";

/** The task of the PR, with this link. */
function taskWithLink(prUrl: string | undefined) {
	mocks.findTaskAndProject.mockReturnValue({ task: { metadata: { prUrl } }, project });
}

/** The Azure DevOps script printing `stdout` (and `stderr`) and exiting with `code`. */
function script(stdout: string, code = 0, stderr = "") {
	const child = Object.assign(new EventEmitter(), {
		stdout: new EventEmitter(),
		stderr: new EventEmitter(),
	});
	queueMicrotask(() => {
		if (stdout) child.stdout.emit("data", Buffer.from(stdout));
		if (stderr) child.stderr.emit("data", Buffer.from(stderr));
		child.emit("close", code);
	});
	mocks.spawn.mockReturnValueOnce(child);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	mocks.getGitHubConfig.mockReturnValue({ token: "ghp_test_0000", repo: "acme/app" }); // pragma: allowlist secret
	mocks.findTaskAndProject.mockReturnValue({ task: null, project: null });
});

describe("a GitHub PR", () => {
	const pr = {
		number: 7,
		title: "Add cart",
		body: null,
		state: "open",
		html_url: "https://github.com/acme/app/pull/7",
		additions: 12,
		deletions: 3,
		changed_files: 5,
		head: { ref: "feature/cart" },
		base: { ref: "main" },
		user: { login: "dev" },
		created_at: "2026-12-01T10:00:00Z",
		updated_at: "2026-12-02T10:00:00Z",
		mergeable: null,
		draft: true,
		labels: [{ name: "feature" }],
		requested_reviewers: [{ login: "lead" }],
	};
	const files = [
		{ filename: "a.ts", status: "added", additions: 1, deletions: 0, changes: 1, patch: "@@ +a" },
		{ filename: "b.ts", status: "removed", additions: 0, deletions: 2, changes: 2 },
		{ filename: "c.ts", status: "renamed", additions: 0, deletions: 0, changes: 0, previous_filename: "old-c.ts", patch: "@@ c" },
		{ filename: "d.ts", status: "copied", additions: 3, deletions: 0, changes: 3 },
		{ filename: "e.ts", status: "changed", additions: 1, deletions: 1, changes: 2 },
	];

	it("shows its details, its files and a diff of the patches it has", async () => {
		taskWithLink("https://github.com/acme/app/pull/7");
		mocks.githubFetch.mockImplementation(async (_token: string, route: string) =>
			route.endsWith("/files?per_page=100") ? files : pr,
		);
		const result = await prDetails(7, "task-1");
		expect(result.success).toBe(true);
		const data = result.data?.data;
		expect(data).toMatchObject({
			number: 7,
			body: "",
			source_branch: "feature/cart",
			target_branch: "main",
			author: "dev",
			mergeable: true,
			labels: ["feature"],
			reviewers: ["lead"],
			is_draft: true,
			diff: "diff --git a/a.ts b/a.ts\n@@ +a\ndiff --git a/old-c.ts b/c.ts\n@@ c",
		});
		expect(data?.files.map((f) => f.status)).toEqual(["added", "removed", "renamed", "added", "modified"]);
		expect(data?.files[1]).toMatchObject({ patch: "", previous_filename: undefined });
	});

	it("reads the repository from the PR link when the project names none", async () => {
		taskWithLink("https://github.com/acme/shop.git/pull/9");
		mocks.getGitHubConfig.mockReturnValue({ token: "ghp_test_0000", repo: "" }); // pragma: allowlist secret
		mocks.githubFetch.mockResolvedValue([]);
		await prDetails(9, "task-1");
		expect(mocks.githubFetch).toHaveBeenCalledWith("ghp_test_0000", "/repos/acme/shop/pulls/9");
	});

	it("says GitHub is not configured without a token or a repository", async () => {
		const notConfigured = expect.stringMatching(/^GitHub is not configured/);
		// No task: no project, so no token.
		expect(await prDetails(7)).toEqual({ success: false, error: notConfigured });
		// A task without a link, in a project without GitHub settings.
		taskWithLink(undefined);
		mocks.getGitHubConfig.mockReturnValue(null);
		expect(await prDetails(7, "task-1")).toEqual({ success: false, error: notConfigured });
		// A link that names no repository.
		taskWithLink("https://github.com/pulls");
		mocks.getGitHubConfig.mockReturnValue({ token: "ghp_test_0000", repo: "" }); // pragma: allowlist secret
		expect(await prDetails(7, "task-1")).toEqual({ success: false, error: notConfigured });
		expect(mocks.githubFetch).not.toHaveBeenCalled();
	});

	it("says why GitHub could not be read", async () => {
		taskWithLink("https://github.com/acme/app/pull/7");
		mocks.githubFetch.mockRejectedValue(new Error("Bad credentials"));
		expect(await prDetails(7, "task-1")).toEqual({ success: false, error: "Bad credentials" });
		mocks.githubFetch.mockRejectedValue("offline");
		expect(await prDetails(7, "task-1")).toEqual({
			success: false,
			error: "Failed to fetch GitHub PR details",
		});
	});

	it("takes a link that is not a URL for GitHub when it reads /pull/", async () => {
		taskWithLink("acme/app/pull/7");
		mocks.githubFetch.mockResolvedValue([]);
		await prDetails(7, "task-1");
		expect(mocks.githubFetch).toHaveBeenCalledWith("ghp_test_0000", "/repos/acme/app/pulls/7");
	});
});

describe("a PR on another forge", () => {
	it("says which forges it reads", async () => {
		taskWithLink("https://gitlab.com/acme/app/-/merge_requests/7");
		expect(await prDetails(7, "task-1")).toEqual({
			success: false,
			error:
				"Unsupported PR URL format: https://gitlab.com/acme/app/-/merge_requests/7. Only GitHub and Azure DevOps are supported.",
		});
	});

	it("says what went wrong when the task cannot be read", async () => {
		mocks.findTaskAndProject.mockImplementation(() => {
			throw new Error("tasks file unreadable");
		});
		expect(await prDetails(7, "task-1")).toEqual({ success: false, error: "tasks file unreadable" });
		mocks.findTaskAndProject.mockImplementation(() => {
			throw "nope";
		});
		expect(await prDetails(7, "task-1")).toEqual({ success: false, error: "Unknown error occurred" });
	});
});

describe("an Azure DevOps PR", () => {
	it("runs the script with WorkPilot's Python, isolated, outside the project folder", async () => {
		taskWithLink(AZURE_URL);
		script(`${JSON.stringify({ success: true, data: { id: 7, files: [] } })}\n`);
		await prDetails(7, "task-1");
		const [command, args, options] = mocks.spawn.mock.calls[0] as [string, string[], { cwd: string }];
		expect(command).toBe("/app/python/bin/python3");
		expect(args.slice(0, 2)).toEqual(["-I", "-c"]);
		expect(options.cwd).toBe("/app/backend");
		expect(options.cwd).not.toBe(project.path);
	});

	it("shows what the script read, with defaults for what it did not", async () => {
		taskWithLink(AZURE_URL);
		script(
			`debug line\n${JSON.stringify({
				success: true,
				data: {
					id: 7,
					title: "Fix login",
					description: "Body",
					status: "completed",
					sourceRefName: "refs/heads/fix",
					targetRefName: "refs/heads/main",
					creationDate: "2026-12-01",
					closedDate: "2026-12-03",
					isDraft: true,
					diff: "@@",
					additions: 4,
					reviewers: [{ displayName: "Lead" }, "Plain"],
					labels: ["bug", { name: "urgent" }, {}],
					files: [
						{ path: "/a.ts", changeType: "add", additions: 1 },
						{ path: "/b.ts", changeType: "edit" },
						{ path: "/c.ts", changeType: "rename", oldPath: "/old-c.ts" },
						{ path: "/d.ts", changeType: "merge" },
					],
				},
			})}\n`,
		);
		const data = (await prDetails(7, "task-1")).data?.data;
		expect(data).toMatchObject({
			number: 7,
			state: "closed",
			url: AZURE_URL,
			additions: 4,
			deletions: 0,
			changed_files: 4,
			author: "Unknown",
			updated_at: "2026-12-03",
			labels: ["bug", "urgent"],
			reviewers: ["Lead", "Plain"],
			is_draft: true,
			diff: "@@",
		});
		expect(data?.files.map((f) => f.status)).toEqual(["added", "modified", "renamed", "modified"]);
		expect(data?.files[2]).toMatchObject({ previous_filename: "/old-c.ts", additions: 0, patch: "" });
	});

	it("shows an open PR with no files, reviewers or labels", async () => {
		taskWithLink(AZURE_URL);
		script(
			JSON.stringify({
				success: true,
				data: { id: 7, status: "active", creationDate: "2026-12-01", createdBy: { displayName: "Dev" } },
			}),
		);
		expect((await prDetails(7, "task-1")).data?.data).toMatchObject({
			state: "open",
			author: "Dev",
			updated_at: "2026-12-01",
			files: [],
			labels: [],
			reviewers: [],
			is_draft: false,
			diff: "",
			changed_files: 0,
		});
	});

	it("says the script's own error, or that the PR did not come back", async () => {
		taskWithLink(AZURE_URL);
		script(JSON.stringify({ error: "TF401019: repository not found", traceback: "Traceback ..." }));
		expect(await prDetails(7, "task-1")).toEqual({ success: false, error: "TF401019: repository not found" });
		script(JSON.stringify({ error: { code: 5 } }));
		expect(await prDetails(7, "task-1")).toEqual({
			success: false,
			error: "Azure DevOps did not return this pull request",
		});
		// A line that looks like JSON but is not, after the one that is.
		script(`${JSON.stringify({ success: true, data: null })}\n{ not json\n`);
		expect((await prDetails(7, "task-1")).success).toBe(false);
	});

	it("says when the script failed or printed no JSON", async () => {
		taskWithLink(AZURE_URL);
		script("", 1, "ModuleNotFoundError");
		expect(await prDetails(7, "task-1")).toEqual({
			success: false,
			error: "Python process exited with code 1. Output: ModuleNotFoundError",
		});
		script("partial output", 2);
		expect((await prDetails(7, "task-1")).error).toBe(
			"Python process exited with code 2. Output: partial output",
		);
		script("no json here");
		expect(await prDetails(7, "task-1")).toEqual({
			success: false,
			error: "No valid JSON found in Python output",
		});
	});

	it("says why the script could not start, or only that the PR did not come back", async () => {
		taskWithLink(AZURE_URL);
		mocks.spawn.mockImplementationOnce(() => {
			throw new Error("spawn python ENOENT");
		});
		expect(await prDetails(7, "task-1")).toEqual({ success: false, error: "spawn python ENOENT" });
		mocks.spawn.mockImplementationOnce(() => {
			throw new Error("");
		});
		expect(await prDetails(7, "task-1")).toEqual({
			success: false,
			error: "Azure DevOps did not return this pull request",
		});
	});

	it("refuses a PR without its project, a link that is not one, another number, or a bad encoding", async () => {
		expect(await getAzureDevOpsPRDetails(7, AZURE_URL, null)).toEqual({
			success: false,
			error: "Project is required for Azure DevOps PR details",
		});
		taskWithLink("https://contoso.visualstudio.com/proj/_git/repo/pullrequest/7");
		expect(await prDetails(7, "task-1")).toEqual({ success: false, error: "Invalid Azure DevOps PR URL format" });
		// Not a URL, but read as an Azure DevOps link.
		taskWithLink("proj/_git/repo/pullrequest/7");
		expect(await prDetails(7, "task-1")).toEqual({ success: false, error: "Invalid Azure DevOps PR URL format" });
		taskWithLink(AZURE_URL);
		expect(await prDetails(8, "task-1")).toEqual({
			success: false,
			error: "PR number mismatch: requested 8 but URL contains 7",
		});
		taskWithLink("https://dev.azure.com/org/%E0%A4%A/_git/repo/pullrequest/7");
		expect(await prDetails(7, "task-1")).toEqual({ success: false, error: "Invalid Azure DevOps PR URL format" });
		expect(mocks.spawn).not.toHaveBeenCalled();
	});
});
