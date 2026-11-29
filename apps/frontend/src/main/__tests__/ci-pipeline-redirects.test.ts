/**
 * The CI adapters' reads carry the forge's credentials, so they never follow
 * a redirect: every GET goes out with `redirect: "error"`, like their POSTs.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../shared/types";
import { resolvePipelineProvider } from "../ci-pipeline-providers";

vi.mock("../ipc-handlers/github/utils", () => ({
	getGitHubConfig: vi.fn(() => null),
	normalizeRepoReference: (repo: string) => repo,
}));
vi.mock("../ipc-handlers/gitlab/utils", () => ({
	getGitLabConfig: vi.fn(async () => null),
	normalizeProjectReference: (project: string) => project,
}));

const project = { id: "p1", path: "/tmp/proj", autoBuildPath: ".workpilot" } as Project;

const TOKEN = "test-token-0000"; // pragma: allowlist secret

const ENVS: Record<string, Record<string, string>> = {
	azure: {
		CICD_PROVIDER: "azure",
		AZURE_DEVOPS_PAT: TOKEN,
		AZURE_DEVOPS_ORG_URL: "https://dev.azure.com/org",
		AZURE_DEVOPS_PROJECT: "proj",
	},
	github: { CICD_PROVIDER: "github", GITHUB_TOKEN: TOKEN, GITHUB_REPO: "o/r" },
	gitlab: { CICD_PROVIDER: "gitlab", GITLAB_TOKEN: TOKEN, GITLAB_PROJECT: "o/r" },
	jenkins: {
		CICD_PROVIDER: "jenkins",
		CICD_JENKINS_URL: "https://ci.example.test",
		CICD_JENKINS_JOB: "app",
		CICD_JENKINS_TOKEN: TOKEN,
	},
};

function stubFetch() {
	const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
		ok: true,
		status: 200,
		json: async () => ({}),
		text: async () => "",
	}));
	vi.stubGlobal("fetch", fetchMock);
	return fetchMock;
}

describe("CI adapter reads", () => {
	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each(Object.keys(ENVS))("%s does not follow a redirect", async (name) => {
		const fetchMock = stubFetch();
		const adapter = await resolvePipelineProvider(project, ENVS[name]);
		expect(adapter).not.toBeNull();

		await adapter?.fetchLatestRun("feature/x").catch(() => null);

		expect(fetchMock).toHaveBeenCalled();
		for (const [, init] of fetchMock.mock.calls) {
			expect(init?.redirect).toBe("error");
		}
	});

	it("jenkins reads a run's console without following a redirect", async () => {
		const fetchMock = stubFetch();
		const adapter = await resolvePipelineProvider(project, ENVS.jenkins);

		await adapter?.fetchRunErrors({ runId: "feature%2Fx#3" } as never);

		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock.mock.calls[0][1]?.redirect).toBe("error");
	});
});
