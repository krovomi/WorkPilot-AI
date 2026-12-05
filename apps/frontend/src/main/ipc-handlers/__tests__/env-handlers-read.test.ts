/**
 * @vitest-environment node
 *
 * What ENV_GET reads back from a project's `.workpilot/.env` (every section,
 * the legacy files without an "enabled" switch, the global fallbacks), and
 * the Claude CLI checks: is it installed and signed in, and the sign-in
 * itself (`claude setup-token`).
 */

import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS, MASKED_SECRET } from "../../../shared/constants";
import type { ProjectEnvConfig } from "../../../shared/types";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
/** What one spawned Claude CLI process does: close with a code, or fail. */
type Plan = { close: number | null } | { error: string } | { throw: unknown };

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	project: { id: "p1", path: "", autoBuildPath: ".workpilot" as string | undefined },
	globalSettings: {} as Record<string, unknown>,
	invocation: vi.fn(),
	plans: [] as Plan[],
	spawned: [] as Array<{ args: string[]; options: Record<string, unknown> }>,
}));

vi.mock("electron", async () => {
	const { sharedFakeSafeStorage } = await import("../../../__tests__/helpers/fake-safe-storage");
	return {
		app: { getPath: () => tmpdir(), getAppPath: () => tmpdir() },
		safeStorage: sharedFakeSafeStorage().safeStorage,
		ipcMain: {
			handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler),
		},
	};
});
vi.mock("node:child_process", async (importOriginal) => {
	const original = await importOriginal<typeof import("node:child_process")>();
	return {
		...original,
		spawn: (_command: string, args: string[], options: Record<string, unknown>) => {
			state.spawned.push({ args, options });
			const plan = state.plans.shift() ?? { close: 0 };
			if ("throw" in plan) throw plan.throw;
			const proc = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
			});
			queueMicrotask(() => {
				proc.stdout.emit("data", Buffer.from("2.1.0 (Claude Code)\n"));
				proc.stderr.emit("data", Buffer.from(""));
				if ("error" in plan) proc.emit("error", new Error(plan.error));
				else proc.emit("close", plan.close);
			});
			return proc;
		},
	};
});
vi.mock("../../project-store", () => ({
	projectStore: {
		getProject: (id: string) => (id === state.project.id ? state.project : undefined),
		updateAutoBuildPath: vi.fn(),
	},
}));
vi.mock("../../settings-utils", () => ({ readSettingsFile: () => state.globalSettings }));
vi.mock("../_backend-fetch", () => ({ backendFetch: vi.fn() }));
vi.mock("../../cli-tool-manager", () => ({
	getToolPath: (tool: string) => tool,
	getToolPathAsync: async (tool: string) => tool,
}));
vi.mock("../../claude-cli-utils", () => ({
	getClaudeCliInvocation: vi.fn(),
	getClaudeCliInvocationAsync: state.invocation,
}));

function invoke(channel: string, ...args: unknown[]) {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return handler({}, ...args) as Promise<{ success: boolean; error?: string; data?: unknown }>;
}

beforeEach(async () => {
	state.handlers.clear();
	state.globalSettings = {};
	state.plans = [];
	state.spawned = [];
	state.project.autoBuildPath = ".workpilot";
	state.project.path = mkdtempSync(path.join(tmpdir(), "env-read-"));
	state.invocation.mockReset();
	state.invocation.mockResolvedValue({ command: "claude", env: { PATH: "/usr/bin" } });
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	const { registerEnvHandlers } = await import("../env-handlers");
	registerEnvHandlers(() => null);
});

afterEach(() => {
	rmSync(state.project.path, { recursive: true, force: true });
	vi.restoreAllMocks();
});

describe("ENV_GET", () => {
	function writeEnv(vars: Record<string, string>) {
		const dir = path.join(state.project.path, ".workpilot");
		mkdirSync(dir, { recursive: true });
		const lines = Object.entries(vars).map(([key, value]) => `${key}=${value}`);
		writeFileSync(path.join(dir, ".env"), `# project settings\n${lines.join("\n")}\n`);
	}

	async function config(): Promise<ProjectEnvConfig> {
		const result = await invoke(IPC_CHANNELS.ENV_GET, "p1");
		expect(result.success).toBe(true);
		return result.data as ProjectEnvConfig;
	}

	it("refuses an unknown or uninitialized project", async () => {
		expect(await invoke(IPC_CHANNELS.ENV_GET, "nope")).toEqual({ success: false, error: "Project not found" });
		state.project.autoBuildPath = undefined;
		expect(await invoke(IPC_CHANNELS.ENV_GET, "p1")).toEqual({
			success: false,
			error: "Project not initialized",
		});
	});

	it("reads every section the file sets, secrets as their mask only", async () => {
		writeEnv({
			CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-test-0000", // pragma: allowlist secret
			AUTO_BUILD_MODEL: "sonnet",
			LINEAR_API_KEY: "lin_api_test_0000", // pragma: allowlist secret
			LINEAR_ENABLED: "false",
			LINEAR_TEAM_ID: "team-1",
			LINEAR_PROJECT_ID: "proj-1",
			LINEAR_REALTIME_SYNC: "TRUE",
			GITHUB_TOKEN: "ghp_test_0000", // pragma: allowlist secret
			GITHUB_ENABLED: "false",
			GITHUB_REPO: "acme/app",
			GITHUB_AUTO_SYNC: "true",
			GITLAB_TOKEN: "glpat-test-0000", // pragma: allowlist secret
			GITLAB_ENABLED: "false",
			GITLAB_INSTANCE_URL: "https://gitlab.example.com",
			GITLAB_PROJECT: "group/app",
			GITLAB_AUTO_SYNC: "true",
			AZURE_DEVOPS_PAT: "ado-test-0000", // pragma: allowlist secret
			AZURE_DEVOPS_ENABLED: "true",
			AZURE_DEVOPS_ORG_URL: "https://dev.azure.com/acme",
			AZURE_DEVOPS_PROJECT: "Shop",
			AZURE_DEVOPS_REPOSITORY: "shop-api",
			AZURE_DEVOPS_AUTO_SYNC: "false",
			JIRA_ENABLED: "true",
			JIRA_INSTANCE_URL: "https://acme.atlassian.net",
			JIRA_EMAIL: "dev@example.com",
			JIRA_API_TOKEN: "jira-test-0000", // pragma: allowlist secret
			JIRA_PROJECT_KEY: "SHOP",
			JIRA_AUTO_SYNC: "true",
			CICD_PROVIDER: "jenkins",
			CICD_AUTO_FIX: "false",
			CICD_POLL_SECONDS: "45",
			CICD_JENKINS_URL: "https://ci.example.com",
			CICD_JENKINS_JOB: "shop",
			CICD_JENKINS_USER: "bot",
			CICD_JENKINS_TOKEN: "jenkins-test-0000", // pragma: allowlist secret
			TEAMS_NOTIFICATIONS_ENABLED: "true",
			TEAMS_WEBHOOK_URL: "https://teams.example.com/hook",
			SLACK_NOTIFICATIONS_ENABLED: "true",
			SLACK_WEBHOOK_URL: "https://hooks.slack.example.com/x",
			DISCORD_NOTIFICATIONS_ENABLED: "true",
			DISCORD_WEBHOOK_URL: "https://discord.example.com/x",
			GOOGLE_CHAT_NOTIFICATIONS_ENABLED: "true",
			GOOGLE_CHAT_WEBHOOK_URL: "https://chat.example.com/x",
			NOTIFY_WEBHOOK_ENABLED: "true",
			NOTIFY_WEBHOOK_URL: "https://hooks.example.com/x",
			WORKPILOT_MEMORY_CONFLICT_NOTIFY: "true",
			DEFAULT_BRANCH: "develop",
			OPENAI_API_KEY: "sk-test-0000", // pragma: allowlist secret
			ENABLE_FANCY_UI: "false",
			CONTEXT7_ENABLED: "false",
			LINEAR_MCP_ENABLED: "false",
			ELECTRON_MCP_ENABLED: "true",
			PUPPETEER_MCP_ENABLED: "true",
			CHROME_DEVTOOLS_MCP_ENABLED: "true",
			RTK_ENABLED: "false",
			RTK_MODEL_FACING: "false",
			UIUX_ENABLED: "false",
			UIUX_PERSIST_MASTER: "false",
			AGENT_MCP_coder_ADD: "context7, linear,",
			AGENT_MCP_coder_REMOVE: "puppeteer",
			AGENT_MCP_qa_reviewer_REMOVE: "electron",
			CUSTOM_MCP_SERVERS: JSON.stringify([{ id: "docs", name: "Docs", type: "http", url: "https://mcp.example.com" }]),
		});
		const read = await config();
		expect(read).toMatchObject({
			claudeOAuthToken: MASKED_SECRET,
			claudeAuthStatus: "token_set",
			claudeTokenIsGlobal: false,
			autoBuildModel: "sonnet",
			linearApiKey: MASKED_SECRET,
			linearEnabled: false,
			linearTeamId: "team-1",
			linearProjectId: "proj-1",
			linearRealtimeSync: true,
			githubToken: MASKED_SECRET,
			githubEnabled: false,
			githubRepo: "acme/app",
			githubAutoSync: true,
			gitlabToken: MASKED_SECRET,
			gitlabEnabled: false,
			gitlabInstanceUrl: "https://gitlab.example.com",
			gitlabProject: "group/app",
			gitlabAutoSync: true,
			azureDevOpsPat: MASKED_SECRET,
			azureDevOpsEnabled: true,
			azureDevOpsOrgUrl: "https://dev.azure.com/acme",
			azureDevOpsProject: "Shop",
			azureDevOpsRepository: "shop-api",
			azureDevOpsAutoSync: false,
			jiraEnabled: true,
			jiraInstanceUrl: "https://acme.atlassian.net",
			jiraEmail: "dev@example.com",
			jiraApiToken: MASKED_SECRET,
			jiraProjectKey: "SHOP",
			jiraAutoSync: true,
			cicdProvider: "jenkins",
			cicdAutoFix: false,
			cicdPollSeconds: 45,
			cicdJenkinsUrl: "https://ci.example.com",
			cicdJenkinsJob: "shop",
			cicdJenkinsUser: "bot",
			cicdJenkinsToken: MASKED_SECRET,
			teamsNotificationsEnabled: true,
			teamsWebhookUrl: MASKED_SECRET,
			slackNotificationsEnabled: true,
			slackWebhookUrl: MASKED_SECRET,
			discordNotificationsEnabled: true,
			discordWebhookUrl: MASKED_SECRET,
			googleChatNotificationsEnabled: true,
			googleChatWebhookUrl: MASKED_SECRET,
			notifyWebhookEnabled: true,
			notifyWebhookUrl: MASKED_SECRET,
			memoryConflictNotify: true,
			defaultBranch: "develop",
			openaiApiKey: MASKED_SECRET,
			openaiKeyIsGlobal: false,
			enableFancyUi: false,
			mcpServers: {
				context7Enabled: false,
				linearMcpEnabled: false,
				electronEnabled: true,
				puppeteerEnabled: true,
				chromeDevtoolsEnabled: true,
			},
			tokenSavings: { rtkEnabled: false, rtkModelFacing: false },
			uiux: { enabled: false, persistMaster: false },
			agentMcpOverrides: {
				coder: { add: ["context7", "linear"], remove: ["puppeteer"] },
				qa_reviewer: { remove: ["electron"] },
			},
		});
		expect(read.customMcpServers?.map((server) => server.id)).toEqual(["docs"]);
	});

	it("reads an old file without switches, and falls back to the global keys", async () => {
		state.globalSettings = {
			globalClaudeOAuthToken: "sk-ant-oat01-global-0000", // pragma: allowlist secret
			globalOpenAIApiKey: "sk-global-0000", // pragma: allowlist secret
		};
		writeEnv({
			LINEAR_API_KEY: "lin_api_test_0000", // pragma: allowlist secret
			GITHUB_TOKEN: "ghp_test_0000", // pragma: allowlist secret
			GITLAB_TOKEN: "glpat-test-0000", // pragma: allowlist secret
			AZURE_DEVOPS_ENABLED: "true",
			AZURE_DEVOPS_PROJECT: "Shop Api",
			CICD_POLL_SECONDS: "never",
		});
		const read = await config();
		expect(read).toMatchObject({
			claudeOAuthToken: MASKED_SECRET,
			claudeTokenIsGlobal: true,
			openaiApiKey: MASKED_SECRET,
			openaiKeyIsGlobal: true,
			linearEnabled: true,
			githubEnabled: true,
			gitlabEnabled: true,
			azureDevOpsRepository: "Shop Api",
			azureDevOpsAutoSync: true,
			cicdAutoFix: true,
			enableFancyUi: true,
			mcpServers: { context7Enabled: true, linearMcpEnabled: true, electronEnabled: false },
			tokenSavings: { rtkEnabled: true, rtkModelFacing: true },
			uiux: { enabled: true, persistMaster: true },
		});
		expect(read.cicdPollSeconds).toBeUndefined();
		expect(read.cicdProvider).toBeUndefined();
		expect(read.agentMcpOverrides).toBeUndefined();
		expect(read.customMcpServers).toBeUndefined();
	});

	it("reads the defaults when the project has no file", async () => {
		const read = await config();
		expect(read).toMatchObject({
			claudeAuthStatus: "not_configured",
			linearEnabled: false,
			githubEnabled: false,
			azureDevOpsEnabled: false,
			jiraEnabled: false,
		});
		expect(read.claudeOAuthToken).toBeUndefined();
		expect(read.azureDevOpsAutoSync).toBeUndefined();
	});
});

describe("ENV_CHECK_CLAUDE_AUTH", () => {
	const check = (projectId = "p1") => invoke(IPC_CHANNELS.ENV_CHECK_CLAUDE_AUTH, projectId);

	it("says whether the installed CLI is signed in, in the project folder", async () => {
		state.plans = [{ close: 0 }, { close: 0 }];
		expect(await check()).toEqual({ success: true, data: { success: true, authenticated: true } });
		expect(state.spawned.map((s) => s.args)).toEqual([["--version"], ["api", "--help"]]);
		expect(state.spawned[0].options).toMatchObject({ cwd: state.project.path, env: { PATH: "/usr/bin" } });

		state.plans = [{ close: 0 }, { close: 1 }];
		expect((await check()).data).toEqual({ success: true, authenticated: false });
		state.plans = [{ close: 0 }, { error: "EPIPE" }];
		expect((await check()).data).toEqual({
			success: true,
			authenticated: false,
			error: "Could not verify authentication",
		});
	});

	it("says the CLI is not installed when it does not answer", async () => {
		state.plans = [{ close: 127 }];
		expect(await check()).toEqual({ success: false, error: "Claude CLI not found. Please install it first." });
		state.plans = [{ error: "ENOENT" }];
		expect(await check()).toEqual({ success: false, error: "Claude CLI not found. Please install it first." });
	});

	it("says why it could not check", async () => {
		expect(await check("nope")).toEqual({ success: false, error: "Project not found" });
		state.invocation.mockResolvedValueOnce(null);
		expect(await check()).toEqual({ success: false, error: "Claude CLI path not resolved" });
		state.invocation.mockRejectedValueOnce("no PATH");
		expect(await check()).toEqual({ success: false, error: "Failed to resolve Claude CLI path" });
		state.plans = [{ throw: new Error("spawn EPERM") }];
		expect(await check()).toEqual({ success: false, error: "spawn EPERM" });
		state.plans = [{ throw: "odd" }];
		expect(await check()).toEqual({ success: false, error: "Failed to check Claude auth" });
	});
});

describe("ENV_INVOKE_CLAUDE_SETUP", () => {
	const setup = (projectId = "p1") => invoke(IPC_CHANNELS.ENV_INVOKE_CLAUDE_SETUP, projectId);

	it("signs in through the terminal and says when it did not", async () => {
		state.plans = [{ close: 0 }];
		expect(await setup()).toEqual({ success: true, data: { success: true, authenticated: true } });
		expect(state.spawned[0].args).toEqual(["setup-token"]);
		expect(state.spawned[0].options).toMatchObject({ stdio: "inherit", cwd: state.project.path });
		state.plans = [{ close: 1 }];
		expect(await setup()).toEqual({ success: false, error: "Setup cancelled or failed" });
		state.plans = [{ error: "ENOENT" }];
		expect(await setup()).toEqual({ success: false, error: "ENOENT" });
	});

	it("says why it could not start the sign-in", async () => {
		expect(await setup("nope")).toEqual({ success: false, error: "Project not found" });
		state.invocation.mockRejectedValueOnce(new Error("CLI missing"));
		expect(await setup()).toEqual({ success: false, error: "CLI missing" });
		state.plans = [{ throw: new Error("spawn EPERM") }];
		expect(await setup()).toEqual({ success: false, error: "spawn EPERM" });
		state.plans = [{ throw: "odd" }];
		expect(await setup()).toEqual({ success: false, error: "Failed to invoke Claude setup" });
	});
});
