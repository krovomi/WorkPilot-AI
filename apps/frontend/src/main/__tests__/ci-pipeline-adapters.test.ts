/**
 * The four built-in CI adapters against a scripted forge: the URLs they read,
 * how they fold a commit's runs, which pipelines they start, and the error
 * lines they pull out of a failed run.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../shared/types";
import {
	type PipelineProviderAdapter,
	type PipelineRun,
	resolvePipelineProvider,
} from "../ci-pipeline-providers";

const h = vi.hoisted(() => ({
	github: vi.fn((_project: unknown): { token: string; repo: string } | null => null),
	gitlab: vi.fn(
		async (_project: unknown): Promise<{ token: string; instanceUrl: string; project: string } | null> =>
			null,
	),
}));

vi.mock("../ipc-handlers/github/utils", () => ({
	getGitHubConfig: h.github,
	normalizeRepoReference: (repo: string) => repo.replace(/^https:\/\/github\.com\//, ""),
}));
vi.mock("../ipc-handlers/gitlab/utils", () => ({
	getGitLabConfig: h.gitlab,
	normalizeProjectReference: (project: string) => project,
}));

const project = { id: "p1", path: "/proj", autoBuildPath: ".workpilot" } as Project;

interface Reply {
	status?: number;
	json?: unknown;
	text?: string;
}

interface Call {
	url: string;
	method: string;
	headers: Record<string, string>;
	body?: unknown;
}

/** A forge answering each request from the first route whose pattern matches its URL. */
function forge(routes: Array<[RegExp, Reply | ((call: Call) => Reply)]>): Call[] {
	const calls: Call[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init: RequestInit = {}) => {
			const call: Call = {
				url,
				method: init.method ?? "GET",
				headers: init.headers as Record<string, string>,
				body: init.body ? JSON.parse(String(init.body)) : undefined,
			};
			calls.push(call);
			const route = routes.find(([pattern]) => pattern.test(url));
			const reply = route ? (typeof route[1] === "function" ? route[1](call) : route[1]) : { status: 404 };
			const status = reply.status ?? 200;
			return {
				ok: status >= 200 && status < 300,
				status,
				json: async () => reply.json,
				text: async () => reply.text ?? "",
			};
		}),
	);
	return calls;
}

async function adapter(env: Record<string, string>): Promise<PipelineProviderAdapter> {
	const found = await resolvePipelineProvider(project, env);
	if (!found) throw new Error("no adapter");
	return found;
}

const run = (runId: PipelineRun["runId"]): PipelineRun => ({ state: "failed", runId });

beforeEach(() => {
	h.github.mockReset().mockReturnValue(null);
	h.gitlab.mockReset().mockResolvedValue(null);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("Azure DevOps", () => {
	const env = {
		AZURE_DEVOPS_PAT: "pat-test-0000",
		AZURE_DEVOPS_ORG_URL: "https://dev.azure.com/org//",
		AZURE_DEVOPS_PROJECT: "My Project",
	};
	const base = "https://dev.azure.com/org/My%20Project/_apis/build/builds";

	it("reads the latest build of the branch with the PAT, and maps every status", async () => {
		const builds = [
			{ id: 1, status: "completed", result: "succeeded", buildNumber: "20261129.1", definition: { name: "CI" }, _links: { web: { href: "https://w/1" } }, queueTime: "q", finishTime: "f" },
			{ id: 2, status: "completed", result: "partiallySucceeded" },
			{ id: 3, status: "completed", result: "canceled" },
			{ id: 4, status: "completed", result: "failed" },
			{ id: 5, status: "inProgress" },
			{ id: 6, status: "cancelling" },
			{ id: 7, status: "notStarted" },
		];
		let next = 0;
		const calls = forge([[/builds\?branchName/, () => ({ json: { value: [builds[next++]] } })]]);
		const azure = await adapter(env);
		expect(azure.label).toBe("Azure DevOps");
		const states = [];
		for (const _ of builds) states.push((await azure.fetchLatestRun("feat/x"))?.state);
		expect(states).toEqual(["succeeded", "partiallySucceeded", "canceled", "failed", "running", "running", "queued"]);
		expect(calls[0].url).toBe(
			`${base}?branchName=refs%2Fheads%2Ffeat%2Fx&$top=1&queryOrder=queueTimeDescending&api-version=7.1`,
		);
		expect(calls[0].headers.Authorization).toBe(`Basic ${Buffer.from(":pat-test-0000").toString("base64")}`);
	});

	it("returns the first build in full, and null for a branch without one", async () => {
		forge([[/builds\?branchName/, { json: { value: [{ id: 1, status: "completed", result: "succeeded", buildNumber: "7", definition: { name: "CI" }, _links: { web: { href: "https://w/1" } }, queueTime: "q", finishTime: "f" }] } }]]);
		const azure = await adapter(env);
		expect(await azure.fetchLatestRun("main")).toEqual({
			state: "succeeded",
			runId: 1,
			runNumber: "7",
			definitionName: "CI",
			webUrl: "https://w/1",
			queueTime: "q",
			finishTime: "f",
		});
		forge([[/builds/, { json: {} }]]);
		expect(await azure.fetchLatestRun("main")).toBeNull();
	});

	it("folds only the builds of the commit, whatever the case of the sha", async () => {
		const calls = forge([
			[
				/builds\?branchName/,
				{
					json: {
						value: [
							{ id: 1, status: "completed", result: "succeeded", sourceVersion: "ABC" },
							{ id: 2, status: "completed", result: "failed", sourceVersion: "other" },
							{ id: 3, status: "inProgress", sourceVersion: "abc" },
							{ id: 4, status: "completed", result: "succeeded" },
						],
					},
				},
			],
		]);
		const azure = await adapter(env);
		expect(await azure.fetchCommitRun?.("b", "abc")).toMatchObject({ runId: 3, state: "running" });
		expect(calls[0].url).toContain("&$top=20&");
		forge([[/builds/, { json: {} }]]);
		expect(await azure.fetchCommitRun?.("b", "abc")).toBeNull();
	});

	it("starts each definition seen validating a pull request, once, and says whether one started", async () => {
		const calls = forge([
			[
				/reasonFilter=pullRequest/,
				{ json: { value: [{ id: 1, definition: { id: 10 } }, { id: 2, definition: { id: 10 } }, { id: 3, definition: { id: 11 } }, { id: 4, definition: {} }, { id: 5 }] } },
			],
			[/builds\?api-version/, (call) => ({ status: (call.body as { definition: { id: number } }).definition.id === 11 ? 200 : 403 })],
		]);
		const azure = await adapter(env);
		expect(await azure.triggerRun?.("feat/x")).toBe(true);
		const posts = calls.filter((c) => c.method === "POST");
		expect(posts.map((c) => c.body)).toEqual([
			{ definition: { id: 10 }, sourceBranch: "refs/heads/feat/x" },
			{ definition: { id: 11 }, sourceBranch: "refs/heads/feat/x" },
		]);
		expect(posts[0].headers["Content-Type"]).toBe("application/json");

		forge([[/reasonFilter/, { json: {} }]]);
		expect(await azure.triggerRun?.("feat/x")).toBe(false);
	});

	it("lists the error issues of the timeline, named by record, at most 40", async () => {
		const many = Array.from({ length: 45 }, (_, i) => ({ type: "error", message: `e${i}` }));
		const calls = forge([
			[
				/builds\/9\/timeline/,
				{
					json: {
						records: [
							{ name: "Build", issues: [{ type: "warning", message: "w" }, { type: "error", message: "boom" }, { type: "error" }] },
							{ issues: [{ type: "error", message: "nameless" }] },
							{ name: "Empty" },
						],
					},
				},
			],
			[/builds\/10\/timeline/, { json: { records: [{ name: "Big", issues: many }] } }],
			[/timeline/, { json: {} }],
		]);
		const azure = await adapter(env);
		expect(await azure.fetchRunErrors(run(9))).toEqual(["[Build] boom", "nameless"]);
		expect(calls[0].url).toBe(`${base}/9/timeline?api-version=7.1`);
		const capped = await azure.fetchRunErrors(run(10));
		expect(capped).toHaveLength(40);
		expect(capped.at(-1)).toBe("[Big] e39");
		expect(await azure.fetchRunErrors(run(11))).toEqual([]);
	});

	it("names the failing endpoint without its query when the forge refuses", async () => {
		forge([[/builds/, { status: 401 }]]);
		const azure = await adapter(env);
		await expect(azure.fetchLatestRun("main")).rejects.toThrow(`${base} returned 401`);
	});
});

describe("GitHub Actions", () => {
	const env = { GITHUB_TOKEN: "ghp_test0000", GITHUB_REPO: "https://github.com/o/r" };
	const api = "https://api.github.com/repos/o/r/actions";

	it("reads the latest run with the token and maps every status and conclusion", async () => {
		const runs = [
			{ id: 1, status: "completed", conclusion: "success", run_number: 12, name: "CI", html_url: "https://h/1", created_at: "c", updated_at: "u" },
			{ id: 2, status: "completed", conclusion: "neutral" },
			{ id: 3, status: "completed", conclusion: "skipped" },
			{ id: 4, status: "completed", conclusion: "action_required" },
			{ id: 5, status: "completed", conclusion: "cancelled" },
			{ id: 6, status: "completed", conclusion: "timed_out" },
			{ id: 7, status: "completed", conclusion: null },
			{ id: 8, status: "in_progress" },
			{ id: 9, status: "waiting" },
		];
		let next = 0;
		const calls = forge([[/runs\?branch=/, () => ({ json: { workflow_runs: [runs[next++]] } })]]);
		const github = await adapter(env);
		expect(github.label).toBe("GitHub Actions");
		const first = await github.fetchLatestRun("feat/x");
		expect(first).toEqual({
			state: "succeeded",
			runId: 1,
			runNumber: "#12",
			definitionName: "CI",
			webUrl: "https://h/1",
			queueTime: "c",
			finishTime: "u",
		});
		const states = [first?.state];
		for (const _ of runs.slice(1)) states.push((await github.fetchLatestRun("feat/x"))?.state);
		expect(states).toEqual([
			"succeeded",
			"partiallySucceeded",
			"partiallySucceeded",
			"partiallySucceeded",
			"canceled",
			"failed",
			"failed",
			"running",
			"queued",
		]);
		expect(calls[0].url).toBe(`${api}/runs?branch=feat%2Fx&per_page=1`);
		expect(calls[0].headers).toEqual({
			Authorization: "Bearer ghp_test0000",
			Accept: "application/vnd.github+json",
			"X-GitHub-Api-Version": "2022-11-28",
		});
		forge([[/runs/, { json: {} }]]);
		expect(await github.fetchLatestRun("x")).toBeNull();
	});

	it("folds the runs of one commit", async () => {
		const calls = forge([
			[
				/head_sha=/,
				{ json: { workflow_runs: [{ id: 1, status: "completed", conclusion: "success" }, { id: 2, status: "completed", conclusion: "failure" }] } },
			],
		]);
		const github = await adapter(env);
		expect(await github.fetchCommitRun?.("b", "abc")).toMatchObject({ runId: 2, state: "failed" });
		expect(calls[0].url).toBe(`${api}/runs?branch=b&head_sha=abc&per_page=50`);
		forge([[/head_sha=/, { json: {} }]]);
		expect(await github.fetchCommitRun?.("b", "abc")).toBeNull();
	});

	it("dispatches each workflow seen on pull requests, and starts nothing without one", async () => {
		const calls = forge([
			[/runs\?event=pull_request/, { json: { workflow_runs: [{ workflow_id: 5 }, { workflow_id: 5 }, { workflow_id: 6 }, {}] } }],
			[/workflows\/5\/dispatches/, { status: 422 }],
			[/workflows\/6\/dispatches/, { status: 204 }],
		]);
		const github = await adapter(env);
		expect(await github.triggerRun?.("feat/x")).toBe(true);
		expect(calls.filter((c) => c.method === "POST").map((c) => [c.url, c.body])).toEqual([
			[`${api}/workflows/5/dispatches`, { ref: "feat/x" }],
			[`${api}/workflows/6/dispatches`, { ref: "feat/x" }],
		]);
		forge([[/event=pull_request/, { json: {} }]]);
		expect(await github.triggerRun?.("feat/x")).toBe(false);
	});

	it("names the failed steps of the failed jobs, or the job itself, at most 40", async () => {
		const steps = Array.from({ length: 45 }, (_, i) => ({ name: `s${i}`, conclusion: "failure" }));
		forge([
			[
				/runs\/3\/jobs/,
				{
					json: {
						jobs: [
							{ name: "lint", conclusion: "success", steps: [{ name: "x", conclusion: "failure" }] },
							{ name: "test", conclusion: "failure", steps: [{ name: "setup", conclusion: "success" }, { name: "run", conclusion: "failure" }, { conclusion: "timed_out" }] },
							{ conclusion: "timed_out" },
							{ conclusion: "failure", steps: [{ name: "deploy", conclusion: "failure" }] },
							{ name: "build", conclusion: "failure", steps: [{ name: "ok", conclusion: "success" }] },
						],
					},
				},
			],
			[/runs\/4\/jobs/, { json: { jobs: [{ name: "big", conclusion: "failure", steps }] } }],
			[/jobs/, { json: {} }],
		]);
		const github = await adapter(env);
		expect(await github.fetchRunErrors(run(3))).toEqual([
			'[test] step "run" failure',
			'[test] step "?" timed_out',
			"[job] failed",
			'[job] step "deploy" failure',
			"[build] failed",
		]);
		expect(await github.fetchRunErrors(run(4))).toHaveLength(40);
		expect(await github.fetchRunErrors(run(5))).toEqual([]);
	});

	it("falls back on the shared GitHub config when the env names no repository", async () => {
		h.github.mockReturnValue({ token: "ghp_test0001", repo: "https://github.com/o/shared" });
		const calls = forge([[/runs/, { json: {} }]]);
		const github = await adapter({ CICD_GITHUB_TOKEN: "ghp_test0002" });
		await github.fetchLatestRun("main");
		expect(calls[0].url).toContain("/repos/o/shared/");
		expect(calls[0].headers.Authorization).toBe("Bearer ghp_test0001");
		expect(h.github).toHaveBeenCalledWith(project);
	});

	it("reads the CICD_GITHUB_* family", async () => {
		const calls = forge([[/runs/, { json: {} }]]);
		const github = await adapter({ CICD_GITHUB_TOKEN: "ghp_test0003", CICD_GITHUB_REPO: "o/cicd" });
		await github.fetchLatestRun("main");
		expect(calls[0].url).toContain("/repos/o/cicd/");
	});
});

describe("GitLab CI", () => {
	const env = { GITLAB_TOKEN: "glpat-test-0000", GITLAB_PROJECT: "group/app" };
	const api = "https://gitlab.com/api/v4/projects/group%2Fapp";

	it("reads the latest pipeline of the branch and maps every status", async () => {
		const pipelines = [
			{ id: 1, iid: 4, status: "success", web_url: "https://g/1", created_at: "c", updated_at: "u", name: "Main" },
			{ id: 2, status: "failed", name: null },
			{ id: 3, status: "canceled" },
			{ id: 4, status: "skipped" },
			{ id: 5, status: "running" },
			{ id: 6, status: "manual" },
		];
		let next = 0;
		const calls = forge([[/pipelines\?ref=/, () => ({ json: [pipelines[next++]] })]]);
		const gitlab = await adapter(env);
		expect(gitlab.label).toBe("GitLab CI");
		const first = await gitlab.fetchLatestRun("feat/x");
		expect(first).toEqual({
			state: "succeeded",
			runId: 1,
			runNumber: "#4",
			definitionName: "Main",
			webUrl: "https://g/1",
			queueTime: "c",
			finishTime: "u",
		});
		const second = await gitlab.fetchLatestRun("feat/x");
		expect(second).toMatchObject({ state: "failed", runNumber: undefined, definitionName: undefined });
		const states = [];
		for (const _ of pipelines.slice(2)) states.push((await gitlab.fetchLatestRun("feat/x"))?.state);
		expect(states).toEqual(["canceled", "canceled", "running", "queued"]);
		expect(calls[0].url).toBe(`${api}/pipelines?ref=feat%2Fx&per_page=1&order_by=id&sort=desc`);
		expect(calls[0].headers).toEqual({ "PRIVATE-TOKEN": "glpat-test-0000" });
		forge([[/pipelines/, { json: [] }]]);
		expect(await gitlab.fetchLatestRun("x")).toBeNull();
	});

	it("folds the pipelines of one commit", async () => {
		const calls = forge([[/sha=/, { json: [{ id: 1, status: "success" }, { id: 2, status: "running" }] }]]);
		const gitlab = await adapter(env);
		expect(await gitlab.fetchCommitRun?.("b", "abc")).toMatchObject({ runId: 2, state: "running" });
		expect(calls[0].url).toBe(`${api}/pipelines?ref=b&sha=abc&per_page=20`);
		forge([[/sha=/, { json: null }]]);
		expect(await gitlab.fetchCommitRun?.("b", "abc")).toBeNull();
	});

	it("creates a pipeline on the branch and reads 201 as started", async () => {
		const calls = forge([[/\/pipeline\?ref=/, { status: 201 }]]);
		const gitlab = await adapter(env);
		expect(await gitlab.triggerRun?.("feat/x")).toBe(true);
		expect(calls[0]).toMatchObject({ method: "POST", url: `${api}/pipeline?ref=feat%2Fx`, body: {} });
		forge([[/\/pipeline\?ref=/, { status: 400 }]]);
		expect(await gitlab.triggerRun?.("feat/x")).toBe(false);
	});

	it("describes the failed jobs by stage and reason, at most 40", async () => {
		const calls = forge([
			[/pipelines\/7\/jobs/, { json: [{ name: "unit", stage: "test", failure_reason: "script_failure" }, {}] }],
			[/pipelines\/8\/jobs/, { json: Array.from({ length: 45 }, () => ({})) }],
			[/jobs/, { json: null }],
		]);
		const gitlab = await adapter(env);
		expect(await gitlab.fetchRunErrors(run(7))).toEqual(["[test/unit] script_failure", "[stage/job] failed"]);
		expect(calls[0].url).toBe(`${api}/pipelines/7/jobs?scope[]=failed&per_page=50`);
		expect(await gitlab.fetchRunErrors(run(8))).toHaveLength(40);
		expect(await gitlab.fetchRunErrors(run(9))).toEqual([]);
	});

	it("uses the configured instance, and falls back on the shared GitLab config", async () => {
		let calls = forge([[/pipelines/, { json: [] }]]);
		let gitlab = await adapter({ ...env, CICD_GITLAB_URL: "https://git.example.test/" });
		await gitlab.fetchLatestRun("main");
		expect(calls[0].url.startsWith("https://git.example.test/api/v4/projects/group%2Fapp/")).toBe(true);

		h.gitlab.mockResolvedValue({ token: "glpat-test-0001", instanceUrl: "https://lab.example.test", project: "42" });
		calls = forge([[/pipelines/, { json: [] }]]);
		gitlab = await adapter({ CICD_PROVIDER: "gitlab-ci" });
		await gitlab.fetchLatestRun("main");
		expect(calls[0].url.startsWith("https://lab.example.test/api/v4/projects/42/")).toBe(true);
		expect(calls[0].headers["PRIVATE-TOKEN"]).toBe("glpat-test-0001");
	});
});

describe("Jenkins", () => {
	const env = {
		JENKINS_URL: "https://ci.example.test/",
		JENKINS_JOB: "app pipeline",
		JENKINS_TOKEN: "tok-test-0000",
	};
	const job = "https://ci.example.test/job/app%20pipeline/job";

	it("reads the last build of the branch sub-job and maps every result", async () => {
		const builds = [
			{ number: 3, building: false, result: "SUCCESS", url: "https://ci/3", timestamp: 0, duration: 60_000 },
			{ number: 4, building: true, result: null },
			{ number: 5, result: "UNSTABLE", timestamp: 0 },
			{ number: 6, result: "ABORTED" },
			{ number: 7, result: null },
			{ number: 8 },
			{ number: 9, result: "FAILURE" },
		];
		let next = 0;
		const calls = forge([[/lastBuild\/api\/json$/, () => ({ json: builds[next++] })]]);
		const jenkins = await adapter(env);
		expect(jenkins.label).toBe("Jenkins");
		expect(await jenkins.fetchLatestRun("workpilot/spec")).toEqual({
			state: "succeeded",
			runId: "workpilot/spec#3",
			runNumber: "#3",
			definitionName: "app pipeline",
			webUrl: "https://ci/3",
			queueTime: "1970-01-01T00:00:00.000Z",
			finishTime: "1970-01-01T00:01:00.000Z",
		});
		const unstable = [await jenkins.fetchLatestRun("b"), await jenkins.fetchLatestRun("b")];
		expect(unstable.map((r) => r?.state)).toEqual(["running", "partiallySucceeded"]);
		expect(unstable[1]).toMatchObject({ queueTime: "1970-01-01T00:00:00.000Z", finishTime: undefined });
		const states = [];
		for (const _ of builds.slice(3)) states.push((await jenkins.fetchLatestRun("b"))?.state);
		expect(states).toEqual(["canceled", "queued", "queued", "failed"]);
		expect(calls[0].url).toBe(`${job}/workpilot%2Fspec/lastBuild/api/json`);
		expect(calls[0].headers.Authorization).toBe(`Basic ${Buffer.from("admin:tok-test-0000").toString("base64")}`);
	});

	it("reads a branch without builds as no run, and passes other failures on", async () => {
		forge([[/lastBuild/, { status: 404 }]]);
		const jenkins = await adapter({ ...env, JENKINS_USER: "bot" });
		expect(await jenkins.fetchLatestRun("new")).toBeNull();
		forge([[/lastBuild/, { json: {} }]]);
		expect(await jenkins.fetchLatestRun("new")).toBeNull();
		const calls = forge([[/lastBuild/, { status: 500 }]]);
		await expect(jenkins.fetchLatestRun("new")).rejects.toThrow("returned 500");
		expect(calls[0].headers.Authorization).toBe(`Basic ${Buffer.from("bot:tok-test-0000").toString("base64")}`);
	});

	it("keeps the console's error lines, else its tail, trimmed and at most 40", async () => {
		const noisy = ["start", "  ERROR: compile failed  ", ...Array.from({ length: 45 }, (_, i) => `Exception ${i}`), ""].join("\n");
		const quiet = ["one", "  two  ", "", "three"].join("\n");
		const calls = forge([
			[/\/1\/consoleText$/, { text: noisy }],
			[/\/2\/consoleText$/, { text: quiet }],
			[/\/3\/consoleText$/, { status: 403 }],
		]);
		const jenkins = await adapter(env);
		const errors = await jenkins.fetchRunErrors(run("feat/x#1"));
		expect(errors).toHaveLength(40);
		expect(errors[0]).toBe("Exception 5");
		expect(calls[0].url).toBe(`${job}/feat%2Fx/1/consoleText`);
		expect(await jenkins.fetchRunErrors(run("b#2"))).toEqual(["one", "two", "three"]);
		expect(await jenkins.fetchRunErrors(run("b#3"))).toEqual([]);
		expect(await jenkins.fetchRunErrors(run("no-number"))).toEqual([]);
		expect(await jenkins.fetchRunErrors(run("#4"))).toEqual([]);
		expect(calls).toHaveLength(3);
	});
});

describe("choosing the provider", () => {
	it("knows every alias of an explicit provider", async () => {
		const azure = { CICD_AZURE_TOKEN: "pat-test-0000", AZURE_DEVOPS_ORG_URL: "https://dev.azure.com/o", CICD_AZURE_PROJECT: "p" };
		for (const alias of ["azure", " Azure-DevOps ", "azuredevops"]) {
			expect((await resolvePipelineProvider(project, { ...azure, CICD_PROVIDER: alias }))?.id).toBe("azure-devops");
		}
		const github = { GITHUB_TOKEN: "ghp_test0000", GITHUB_REPO: "o/r" };
		expect((await resolvePipelineProvider(project, { ...github, CICD_PROVIDER: "github-actions" }))?.id).toBe("github-actions");
		const gitlab = { CICD_GITLAB_TOKEN: "glpat-test-0000", CICD_GITLAB_PROJECT_ID: "1" };
		expect((await resolvePipelineProvider(project, { ...gitlab, CICD_PROVIDER: "gitlab" }))?.id).toBe("gitlab-ci");
		const jenkins = { CICD_JENKINS_URL: "https://ci", CICD_JENKINS_JOB: "j", CICD_JENKINS_TOKEN: "tok-test-0000" };
		expect((await resolvePipelineProvider(project, { ...jenkins, CICD_PROVIDER: "jenkins" }))?.id).toBe("jenkins");
		expect(await resolvePipelineProvider(project, { ...jenkins, CICD_PROVIDER: "off" })).toBeNull();
		expect(await resolvePipelineProvider(project, { ...jenkins, CICD_PROVIDER: "jenkins", CICD_JENKINS_TOKEN: "" })).toBeNull();
		expect(await resolvePipelineProvider(project, { CICD_PROVIDER: "github" })).toBeNull();
	});

	it("picks Bitbucket explicitly or before Jenkins, and Azure before GitHub", async () => {
		const bitbucket = {
			BITBUCKET_ENABLED: "true",
			BITBUCKET_WORKSPACE: "ws",
			BITBUCKET_REPO: "repo",
			BITBUCKET_TOKEN: "bb-test-0000",
		};
		const jenkins = { CICD_JENKINS_URL: "https://ci", CICD_JENKINS_JOB: "j", CICD_JENKINS_TOKEN: "tok-test-0000" };
		for (const alias of ["bitbucket", "bitbucket-pipelines"]) {
			expect((await resolvePipelineProvider(project, { ...bitbucket, CICD_PROVIDER: alias }))?.id).toBe("bitbucket-pipelines");
		}
		expect((await resolvePipelineProvider(project, { ...bitbucket, ...jenkins }))?.id).toBe("bitbucket-pipelines");
		expect(
			(
				await resolvePipelineProvider(project, {
					GITHUB_TOKEN: "ghp_test0000",
					GITHUB_REPO: "o/r",
					AZURE_DEVOPS_PAT: "pat-test-0000",
					CICD_AZURE_ORG: "o",
					AZURE_DEVOPS_PROJECT: "p",
				})
			)?.id,
		).toBe("azure-devops");
		expect((await resolvePipelineProvider(project, { CICD_GITLAB_TOKEN: "glpat-test-0000", GITLAB_PROJECT: "g/p", ...jenkins }))?.id).toBe("gitlab-ci");
	});
});
