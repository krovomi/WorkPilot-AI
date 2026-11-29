/**
 * @vitest-environment node
 *
 * A token kept behind the mask stays with the address it was saved for
 * (security.md, S6): a project settings save that changes the address while
 * the token comes back as the mask, or not at all, is refused and the file
 * is left as it was. A token typed again goes with the new address.
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS, MASKED_SECRET } from "../../../shared/constants";
import type { IPCResult, ProjectEnvConfig } from "../../../shared/types";
import { sharedFakeSafeStorage } from "../../../__tests__/helpers/fake-safe-storage";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = new Map<string, Handler>();

vi.mock("electron", async () => {
	const { sharedFakeSafeStorage } = await import(
		"../../../__tests__/helpers/fake-safe-storage"
	);
	return {
		safeStorage: sharedFakeSafeStorage().safeStorage,
		ipcMain: {
			handle: (channel: string, handler: Handler) =>
				handlers.set(channel, handler),
		},
		app: { getPath: () => tmpdir(), getAppPath: () => tmpdir() },
		BrowserWindow: { getAllWindows: () => [], getFocusedWindow: () => null },
		dialog: {},
		shell: {},
		Menu: {},
		nativeImage: {},
	};
});

vi.mock("../../platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../platform")>()),
	isLinux: () => true,
}));

const project = { id: "p1", path: "", autoBuildPath: ".workpilot" };
vi.mock("../../project-store", () => ({
	projectStore: {
		getProject: (id: string) => (id === project.id ? project : undefined),
		updateAutoBuildPath: vi.fn(),
	},
}));
vi.mock("../../settings-utils", () => ({ readSettingsFile: () => ({}) }));
vi.mock("../../project-initializer", () => ({
	ensureProjectEnvIgnored: vi.fn().mockResolvedValue(false),
}));
vi.mock("../../claude-cli-utils", () => ({
	getClaudeCliInvocation: vi.fn(),
	getClaudeCliInvocationAsync: vi.fn(),
}));
vi.mock("../../env-utils", () => ({
	getSpawnCommand: vi.fn(),
	getSpawnOptions: vi.fn(),
}));

const fake = sharedFakeSafeStorage();


async function invoke<T>(channel: string, ...args: unknown[]) {
	const handler = handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return (await handler({}, ...args)) as IPCResult<T>;
}

function envFile(): string {
	return readFileSync(path.join(project.path, ".workpilot", ".env"), "utf-8");
}

describe("a kept token and its address", () => {
	let warn: ReturnType<typeof vi.spyOn>;

	beforeEach(async () => {
		fake.reset();
		handlers.clear();
		warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		project.path = mkdtempSync(path.join(tmpdir(), "env-token-address-"));
		vi.resetModules();
		const { registerEnvHandlers } = await import("../env-handlers");
		registerEnvHandlers(() => null);
	});

	afterEach(() => {
		warn.mockRestore();
		rmSync(project.path, { recursive: true, force: true });
	});

	const save = (config: Partial<ProjectEnvConfig>) =>
		invoke(IPC_CHANNELS.ENV_UPDATE, project.id, config);

	const SAVED: Partial<ProjectEnvConfig> = {
		gitlabEnabled: true,
		gitlabInstanceUrl: "https://gitlab.example.com",
		gitlabToken: "glpat-test-0000",
		azureDevOpsEnabled: true,
		azureDevOpsOrgUrl: "https://dev.azure.com/acme",
		azureDevOpsPat: "ado-test-0000",
		jiraEnabled: true,
		jiraInstanceUrl: "https://acme.atlassian.net",
		jiraApiToken: "jira-test-0000",
		cicdJenkinsUrl: "https://ci.example.com",
		cicdJenkinsToken: "jenkins-test-0000",
	};

	it("refuses a new address for each kept token, masked or left out", async () => {
		expect(await save(SAVED)).toEqual({ success: true });
		const before = envFile();
		for (const [url, token] of [
			["gitlabInstanceUrl", "gitlabToken"],
			["azureDevOpsOrgUrl", "azureDevOpsPat"],
			["jiraInstanceUrl", "jiraApiToken"],
			["cicdJenkinsUrl", "cicdJenkinsToken"],
		] as const) {
			for (const kept of [{ [token]: MASKED_SECRET }, {}, { [token]: "" }]) {
				expect(await save({ [url]: "https://elsewhere.example.org", ...kept }), url).toEqual({
					success: false,
					error: "Enter the token again for the new address",
				});
			}
		}
		expect(envFile()).toBe(before);
	});

	it("keeps the token for the same address, spelled with a slash or in capitals", async () => {
		await save(SAVED);
		expect(
			await save({
				gitlabInstanceUrl: "https://GitLab.example.com/",
				gitlabToken: MASKED_SECRET,
				jiraInstanceUrl: "https://acme.atlassian.net",
			}),
		).toEqual({ success: true });
	});

	it("takes the new address with a token typed again", async () => {
		await save(SAVED);
		expect(
			await save({ jiraInstanceUrl: "https://other.atlassian.net", jiraApiToken: "jira-test-1111" }),
		).toEqual({ success: true });
		expect(envFile()).toContain("JIRA_INSTANCE_URL=https://other.atlassian.net");
	});

	it("binds a GitLab token saved without an address to gitlab.com", async () => {
		await save({ gitlabEnabled: true, gitlabToken: "glpat-test-0000" });
		expect(await save({ gitlabInstanceUrl: "https://gitlab.com" })).toEqual({ success: true });
		expect(await save({ gitlabInstanceUrl: "https://gitlab.example.org" })).toMatchObject({
			success: false,
		});
	});

	it("lets the first address of a token saved without one through", async () => {
		await save({ jiraEnabled: true, jiraApiToken: "jira-test-0000" });
		expect(await save({ jiraInstanceUrl: "https://acme.atlassian.net" })).toEqual({ success: true });
	});
});
