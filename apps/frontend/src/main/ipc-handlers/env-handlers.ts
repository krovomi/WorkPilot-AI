import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import {
	DEFAULT_APP_SETTINGS,
	IPC_CHANNELS,
	MASKED_SECRET,
} from "../../shared/constants";
import type {
	AppSettings,
	ClaudeAuthResult,
	CustomMcpServer,
	IPCResult,
	ProjectEnvConfig,
} from "../../shared/types";
import { debugError } from "../../shared/utils/debug-logger";
import {
	maskCustomMcpServers,
	parseCustomMcpServers,
	unmaskCustomMcpServers,
} from "../custom-mcp-secrets";
import {
	applyCapturesToEnv,
	capturesFromEnv,
	capturesTemplateLines,
} from "../task-captures/captures-env";
import {
	SECRET_FOR_NEW_ADDRESS,
	type SecretEndpoint,
	secretKeptForNewAddress,
	unmaskSecret,
} from "../utils/masked-secret";
import {
	getClaudeCliInvocation,
	getClaudeCliInvocationAsync,
} from "../claude-cli-utils";
import { type BrowserWindow, ipcMain } from "../electron-utils";
import { getSpawnCommand, getSpawnOptions } from "../env-utils";
import {
	readProjectEnv,
	readProjectEnvFile,
	writeProjectEnvFile,
} from "../project-env-file";
import { ensureProjectEnvIgnored } from "../project-initializer";
import { installGuardDeps } from "../mcp-security/runtime";
import { withMcpConfinement } from "../mcp-security/confine-guard";
import { mcpInstallRefusal, refusalMessage } from "../mcp-security/install-guard";
import { withGhCliToken } from "./github/oauth-token";
import { withGlabCliToken } from "./gitlab/oauth-token";
import {
	applyBitbucketEnvUpdate,
	bitbucketEnvSection,
	readBitbucketEnvConfig,
} from "./bitbucket/env-config";
import { projectStore } from "../project-store";
import {
	envTemplateKeys,
	findEnvLineBreak,
	parseEnvFile,
	unownedEnvLines,
} from "./utils";
import {
	applyForgeAccountIds,
	forgeAccountIdRefusal,
	readForgeAccountIds,
} from "../forge/forge-account-env";
import { readSettingsFile } from "../settings-utils";
import { backendFetch } from "./_backend-fetch";
import { jiraWriteBackConfig, jiraWriteBackVars } from "./jira-write-back-config";

// GitLab environment variable keys
const GITLAB_ENV_KEYS = {
	ENABLED: "GITLAB_ENABLED",
	TOKEN: "GITLAB_TOKEN",
	INSTANCE_URL: "GITLAB_INSTANCE_URL",
	PROJECT: "GITLAB_PROJECT",
	AUTO_SYNC: "GITLAB_AUTO_SYNC",
} as const;

// Azure DevOps environment variable keys
const AZURE_DEVOPS_ENV_KEYS = {
	ENABLED: "AZURE_DEVOPS_ENABLED",
	PAT: "AZURE_DEVOPS_PAT",
	ORG_URL: "AZURE_DEVOPS_ORG_URL",
	PROJECT: "AZURE_DEVOPS_PROJECT",
	REPOSITORY: "AZURE_DEVOPS_REPOSITORY",
	AUTO_SYNC: "AZURE_DEVOPS_AUTO_SYNC",
} as const;

// Jira environment variable keys
const JIRA_ENV_KEYS = {
	ENABLED: "JIRA_ENABLED",
	INSTANCE_URL: "JIRA_INSTANCE_URL",
	EMAIL: "JIRA_EMAIL",
	API_TOKEN: "JIRA_API_TOKEN",
	PROJECT_KEY: "JIRA_PROJECT_KEY",
	DEPLOYMENT: "JIRA_DEPLOYMENT",
	PR_COMMENT: "JIRA_PR_COMMENT",
	STATUS_ON_PR: "JIRA_STATUS_ON_PR",
	STATUS_ON_MERGE: "JIRA_STATUS_ON_MERGE",
	MCP_SERVER: "JIRA_MCP_SERVER",
	MCP_WRITE: "JIRA_MCP_WRITE",
} as const;

// Microsoft Teams environment variable keys
const TEAMS_ENV_KEYS = {
	ENABLED: "TEAMS_NOTIFICATIONS_ENABLED",
	WEBHOOK_URL: "TEAMS_WEBHOOK_URL",
} as const;

// Slack notification environment variable keys
const SLACK_ENV_KEYS = {
	ENABLED: "SLACK_NOTIFICATIONS_ENABLED",
	WEBHOOK_URL: "SLACK_WEBHOOK_URL",
} as const;

// Discord notification environment variable keys
const DISCORD_ENV_KEYS = {
	ENABLED: "DISCORD_NOTIFICATIONS_ENABLED",
	WEBHOOK_URL: "DISCORD_WEBHOOK_URL",
} as const;

// Google Chat notification environment variable keys
const GOOGLE_CHAT_ENV_KEYS = {
	ENABLED: "GOOGLE_CHAT_NOTIFICATIONS_ENABLED",
	WEBHOOK_URL: "GOOGLE_CHAT_WEBHOOK_URL",
} as const;

// Generic webhook notification environment variable keys
const NOTIFY_WEBHOOK_ENV_KEYS = {
	ENABLED: "NOTIFY_WEBHOOK_ENABLED",
	WEBHOOK_URL: "NOTIFY_WEBHOOK_URL",
} as const;

/** A memory conflict a teammate's sync queued, on the same channels (opt-in, #352). */
const MEMORY_CONFLICT_NOTIFY_KEY = "WORKPILOT_MEMORY_CONFLICT_NOTIFY";

// CI/CD pipeline loop environment variable keys (« Build rouge »)
// Read by ci-pipeline-service.ts / ci-pipeline-providers.ts. Azure DevOps,
// GitHub and GitLab credentials are reused from their own sections above.
const CICD_ENV_KEYS = {
	PROVIDER: "CICD_PROVIDER",
	AUTO_FIX: "CICD_AUTO_FIX",
	POLL_SECONDS: "CICD_POLL_SECONDS",
	JENKINS_URL: "CICD_JENKINS_URL",
	JENKINS_JOB: "CICD_JENKINS_JOB",
	JENKINS_USER: "CICD_JENKINS_USER",
	JENKINS_TOKEN: "CICD_JENKINS_TOKEN",
} as const;

/**
 * The `ProjectEnvConfig` fields that hold a secret. ENV_GET never hands their
 * value to the renderer (rule S6): a set one reads as MASKED_SECRET.
 */
export const PROJECT_ENV_SECRET_FIELDS = [
	"claudeOAuthToken",
	"linearApiKey",
	"githubToken",
	"gitlabToken",
	"bitbucketToken",
	"azureDevOpsPat",
	"jiraApiToken",
	"cicdJenkinsToken",
	"openaiApiKey",
	"teamsWebhookUrl",
	"slackWebhookUrl",
	"discordWebhookUrl",
	"googleChatWebhookUrl",
	"notifyWebhookUrl",
] as const satisfies readonly (keyof ProjectEnvConfig)[];

/**
 * The `.workpilot/.env` tokens sent to an address the settings name: kept
 * behind the mask, a token stays with the address it was saved for.
 */
export const PROJECT_SECRET_ENDPOINTS: readonly SecretEndpoint[] = [
	{
		secret: GITLAB_ENV_KEYS.TOKEN,
		endpoint: GITLAB_ENV_KEYS.INSTANCE_URL,
		defaultEndpoint: "https://gitlab.com",
	},
	{ secret: AZURE_DEVOPS_ENV_KEYS.PAT, endpoint: AZURE_DEVOPS_ENV_KEYS.ORG_URL },
	{ secret: JIRA_ENV_KEYS.API_TOKEN, endpoint: JIRA_ENV_KEYS.INSTANCE_URL },
	{ secret: CICD_ENV_KEYS.JENKINS_TOKEN, endpoint: CICD_ENV_KEYS.JENKINS_URL },
];

/** `config` as the renderer may see it: every set secret replaced by the mask. */
export function maskProjectEnvSecrets(
	config: ProjectEnvConfig,
): ProjectEnvConfig {
	const masked: ProjectEnvConfig = { ...config };
	for (const field of PROJECT_ENV_SECRET_FIELDS) {
		if (masked[field]) masked[field] = MASKED_SECRET;
	}
	if (masked.mcpServers?.context7ApiKey) {
		masked.mcpServers = {
			...masked.mcpServers,
			context7ApiKey: MASKED_SECRET,
		};
	}
	if (masked.customMcpServers) {
		masked.customMcpServers = maskCustomMcpServers(masked.customMcpServers);
	}
	return masked;
}

/**
 * `config` from the renderer with masked secrets dropped, so they keep their
 * stored value. The header and environment values of custom MCP servers come
 * back whole, so a masked one is taken from `storedServers` (the servers the
 * file holds now).
 */
export function unmaskProjectEnvUpdate(
	config: Partial<ProjectEnvConfig>,
	storedServers: CustomMcpServer[] = [],
): Partial<ProjectEnvConfig> {
	const result: Partial<ProjectEnvConfig> = { ...config };
	for (const field of PROJECT_ENV_SECRET_FIELDS) {
		if (!(field in result)) continue;
		const value = unmaskSecret(result[field]);
		if (value === undefined) delete result[field];
		else result[field] = value;
	}
	if (result.mcpServers && "context7ApiKey" in result.mcpServers) {
		const mcpServers = { ...result.mcpServers };
		const value = unmaskSecret(mcpServers.context7ApiKey);
		if (value === undefined) delete mcpServers.context7ApiKey;
		else mcpServers.context7ApiKey = value;
		result.mcpServers = mcpServers;
	}
	if (result.customMcpServers) {
		result.customMcpServers = unmaskCustomMcpServers(
			result.customMcpServers,
			storedServers,
		);
	}
	return result;
}

/** Notification channel (as the backend names it) → the `.workpilot/.env` key of its webhook URL. */
const NOTIFICATION_WEBHOOK_KEYS: Readonly<Record<string, string>> = {
	teams: TEAMS_ENV_KEYS.WEBHOOK_URL,
	slack: SLACK_ENV_KEYS.WEBHOOK_URL,
	discord: DISCORD_ENV_KEYS.WEBHOOK_URL,
	google_chat: GOOGLE_CHAT_ENV_KEYS.WEBHOOK_URL,
	webhook: NOTIFY_WEBHOOK_ENV_KEYS.WEBHOOK_URL,
};

/**
 * Helper to generate .env line (DRY)
 * Uses explicit undefined/null check instead of truthiness to avoid
 * commenting out values that are empty strings (e.g., from cleared inputs).
 */
function envLine(
	vars: Record<string, string>,
	key: string,
	defaultVal: string = "",
): string {
	return vars[key] != null && vars[key] !== ""
		? `${key}=${vars[key]}`
		: `# ${key}=${defaultVal}`;
}

type ResolvedClaudeCliInvocation =
	| { command: string; env: Record<string, string> }
	| { error: string };

function _resolveClaudeCliInvocation(): ResolvedClaudeCliInvocation {
	try {
		const invocation = getClaudeCliInvocation();
		if (!invocation?.command) {
			throw new Error("Claude CLI path not resolved");
		}
		return { command: invocation.command, env: invocation.env };
	} catch (error) {
		debugError("[IPC] Failed to resolve Claude CLI path:", error);
		return {
			error:
				error instanceof Error
					? error.message
					: "Failed to resolve Claude CLI path",
		};
	}
}

/**
 * Async version of resolveClaudeCliInvocation - non-blocking for main process
 */
async function resolveClaudeCliInvocationAsync(): Promise<ResolvedClaudeCliInvocation> {
	try {
		const invocation = await getClaudeCliInvocationAsync();
		if (!invocation?.command) {
			throw new Error("Claude CLI path not resolved");
		}
		return { command: invocation.command, env: invocation.env };
	} catch (error) {
		debugError("[IPC] Failed to resolve Claude CLI path:", error);
		return {
			error:
				error instanceof Error
					? error.message
					: "Failed to resolve Claude CLI path",
		};
	}
}

/**
 * Register all env-related IPC handlers
 */
export function registerEnvHandlers(
	_getMainWindow: () => BrowserWindow | null,
): void {
	// ============================================
	// Environment Configuration Operations
	// ============================================

	/**
	 * Generate .env file content from config
	 */
	const generateEnvContent = (
		config: Partial<ProjectEnvConfig>,
		existingContent?: string,
	): string => {
		// Parse existing content to preserve comments and structure
		const existingVars = existingContent ? parseEnvFile(existingContent) : {};

		// Update with new values
		if (config.claudeOAuthToken !== undefined) {
			existingVars.CLAUDE_CODE_OAUTH_TOKEN = config.claudeOAuthToken;
		}
		if (config.autoBuildModel !== undefined) {
			existingVars.AUTO_BUILD_MODEL = config.autoBuildModel;
		}
		if (config.linearEnabled !== undefined) {
			existingVars.LINEAR_ENABLED = config.linearEnabled ? "true" : "false";
		}
		// Guard: don't overwrite existing non-empty values with empty strings
		if (
			config.linearApiKey !== undefined &&
			(config.linearApiKey || !existingVars.LINEAR_API_KEY)
		) {
			existingVars.LINEAR_API_KEY = config.linearApiKey;
		}
		if (
			config.linearTeamId !== undefined &&
			(config.linearTeamId || !existingVars.LINEAR_TEAM_ID)
		) {
			existingVars.LINEAR_TEAM_ID = config.linearTeamId;
		}
		if (
			config.linearProjectId !== undefined &&
			(config.linearProjectId || !existingVars.LINEAR_PROJECT_ID)
		) {
			existingVars.LINEAR_PROJECT_ID = config.linearProjectId;
		}
		if (config.linearRealtimeSync !== undefined) {
			existingVars.LINEAR_REALTIME_SYNC = config.linearRealtimeSync
				? "true"
				: "false";
		}
		// The saved forge account each forge uses (forge/forge-account-env.ts)
		applyForgeAccountIds(config, existingVars);
		// GitHub Integration
		if (config.githubEnabled !== undefined) {
			existingVars.GITHUB_ENABLED = config.githubEnabled ? "true" : "false";
		}
		// Guard: don't overwrite existing non-empty values with empty strings
		if (
			config.githubToken !== undefined &&
			(config.githubToken || !existingVars.GITHUB_TOKEN)
		) {
			existingVars.GITHUB_TOKEN = config.githubToken;
		}
		// The repository is no secret and an empty one is a choice: the settings
		// page clears a repository that is not the project's own (one copied
		// from another project into a project with no remote). The token keeps
		// the guard above: the renderer holds only its mask.
		if (config.githubRepo !== undefined) {
			existingVars.GITHUB_REPO = config.githubRepo;
		}
		if (config.githubAutoSync !== undefined) {
			existingVars.GITHUB_AUTO_SYNC = config.githubAutoSync ? "true" : "false";
		}
		// GitLab Integration
		// Guard: don't overwrite existing non-empty values with empty strings
		if (config.gitlabEnabled !== undefined) {
			existingVars[GITLAB_ENV_KEYS.ENABLED] = config.gitlabEnabled
				? "true"
				: "false";
		}
		if (
			config.gitlabToken !== undefined &&
			(config.gitlabToken || !existingVars[GITLAB_ENV_KEYS.TOKEN])
		) {
			existingVars[GITLAB_ENV_KEYS.TOKEN] = config.gitlabToken;
		}
		if (
			config.gitlabInstanceUrl !== undefined &&
			(config.gitlabInstanceUrl || !existingVars[GITLAB_ENV_KEYS.INSTANCE_URL])
		) {
			existingVars[GITLAB_ENV_KEYS.INSTANCE_URL] = config.gitlabInstanceUrl;
		}
		// Like the GitHub repository: no secret, and an empty one is the
		// settings page clearing a GitLab project that is not the project's own.
		if (config.gitlabProject !== undefined) {
			existingVars[GITLAB_ENV_KEYS.PROJECT] = config.gitlabProject;
		}
		if (config.gitlabAutoSync !== undefined) {
			existingVars[GITLAB_ENV_KEYS.AUTO_SYNC] = config.gitlabAutoSync
				? "true"
				: "false";
		}

		applyBitbucketEnvUpdate(existingVars, config);

		// Azure DevOps Integration
		// Guard: don't overwrite existing non-empty values with empty strings.
		// This prevents data loss when partial configs are sent (e.g., from auto-detection).
		if (config.azureDevOpsEnabled !== undefined) {
			existingVars[AZURE_DEVOPS_ENV_KEYS.ENABLED] = config.azureDevOpsEnabled
				? "true"
				: "false";
			// Enable auto-sync by default when Azure DevOps is enabled
			if (
				config.azureDevOpsEnabled &&
				config.azureDevOpsAutoSync === undefined
			) {
				existingVars[AZURE_DEVOPS_ENV_KEYS.AUTO_SYNC] = "true";
			}
		}
		if (
			config.azureDevOpsPat !== undefined &&
			(config.azureDevOpsPat || !existingVars[AZURE_DEVOPS_ENV_KEYS.PAT])
		) {
			existingVars[AZURE_DEVOPS_ENV_KEYS.PAT] = config.azureDevOpsPat;
		}
		if (
			config.azureDevOpsOrgUrl !== undefined &&
			(config.azureDevOpsOrgUrl || !existingVars[AZURE_DEVOPS_ENV_KEYS.ORG_URL])
		) {
			existingVars[AZURE_DEVOPS_ENV_KEYS.ORG_URL] = config.azureDevOpsOrgUrl;
		}
		// The project and repository are no secrets: an empty one is the
		// settings page clearing values copied from another project.
		if (config.azureDevOpsProject !== undefined) {
			existingVars[AZURE_DEVOPS_ENV_KEYS.PROJECT] = config.azureDevOpsProject;
		}
		if (config.azureDevOpsRepository !== undefined) {
			existingVars[AZURE_DEVOPS_ENV_KEYS.REPOSITORY] =
				config.azureDevOpsRepository;
		}
		if (config.azureDevOpsAutoSync !== undefined) {
			existingVars[AZURE_DEVOPS_ENV_KEYS.AUTO_SYNC] = config.azureDevOpsAutoSync
				? "true"
				: "false";
		}

		// Jira Integration
		// Guard: don't overwrite existing non-empty values with empty strings
		if (config.jiraEnabled !== undefined) {
			existingVars[JIRA_ENV_KEYS.ENABLED] = config.jiraEnabled
				? "true"
				: "false";
		}
		if (
			config.jiraInstanceUrl !== undefined &&
			(config.jiraInstanceUrl || !existingVars[JIRA_ENV_KEYS.INSTANCE_URL])
		) {
			existingVars[JIRA_ENV_KEYS.INSTANCE_URL] = config.jiraInstanceUrl;
		}
		if (
			config.jiraEmail !== undefined &&
			(config.jiraEmail || !existingVars[JIRA_ENV_KEYS.EMAIL])
		) {
			existingVars[JIRA_ENV_KEYS.EMAIL] = config.jiraEmail;
		}
		if (
			config.jiraApiToken !== undefined &&
			(config.jiraApiToken || !existingVars[JIRA_ENV_KEYS.API_TOKEN])
		) {
			existingVars[JIRA_ENV_KEYS.API_TOKEN] = config.jiraApiToken;
		}
		if (
			config.jiraProjectKey !== undefined &&
			(config.jiraProjectKey || !existingVars[JIRA_ENV_KEYS.PROJECT_KEY])
		) {
			existingVars[JIRA_ENV_KEYS.PROJECT_KEY] = config.jiraProjectKey;
		}
		if (config.jiraDeployment !== undefined) {
			// `auto` is the default: the line stays commented out.
			existingVars[JIRA_ENV_KEYS.DEPLOYMENT] =
				config.jiraDeployment === "auto" ? "" : config.jiraDeployment;
		}
		// Write-back and agents' MCP server (docs/architecture/jira-integration.md).
		Object.assign(existingVars, jiraWriteBackVars(config, JIRA_ENV_KEYS));
		// CI/CD pipeline loop (« Build rouge »)
		if (config.cicdProvider !== undefined) {
			existingVars[CICD_ENV_KEYS.PROVIDER] = config.cicdProvider;
		}
		if (config.cicdAutoFix !== undefined) {
			existingVars[CICD_ENV_KEYS.AUTO_FIX] = config.cicdAutoFix
				? "true"
				: "false";
		}
		if (config.cicdPollSeconds !== undefined) {
			existingVars[CICD_ENV_KEYS.POLL_SECONDS] = config.cicdPollSeconds
				? String(config.cicdPollSeconds)
				: "";
		}
		if (
			config.cicdJenkinsUrl !== undefined &&
			(config.cicdJenkinsUrl || !existingVars[CICD_ENV_KEYS.JENKINS_URL])
		) {
			existingVars[CICD_ENV_KEYS.JENKINS_URL] = config.cicdJenkinsUrl;
		}
		if (
			config.cicdJenkinsJob !== undefined &&
			(config.cicdJenkinsJob || !existingVars[CICD_ENV_KEYS.JENKINS_JOB])
		) {
			existingVars[CICD_ENV_KEYS.JENKINS_JOB] = config.cicdJenkinsJob;
		}
		if (config.cicdJenkinsUser !== undefined) {
			existingVars[CICD_ENV_KEYS.JENKINS_USER] = config.cicdJenkinsUser;
		}
		// Guard: don't overwrite an existing token with an empty string
		if (
			config.cicdJenkinsToken !== undefined &&
			(config.cicdJenkinsToken || !existingVars[CICD_ENV_KEYS.JENKINS_TOKEN])
		) {
			existingVars[CICD_ENV_KEYS.JENKINS_TOKEN] = config.cicdJenkinsToken;
		}
		// Channel Notifications (Teams / Slack / Discord / Google Chat / webhook)
		// Guard: don't overwrite existing non-empty webhook URLs with empty strings
		if (config.teamsNotificationsEnabled !== undefined) {
			existingVars[TEAMS_ENV_KEYS.ENABLED] = config.teamsNotificationsEnabled
				? "true"
				: "false";
		}
		if (
			config.teamsWebhookUrl !== undefined &&
			(config.teamsWebhookUrl || !existingVars[TEAMS_ENV_KEYS.WEBHOOK_URL])
		) {
			existingVars[TEAMS_ENV_KEYS.WEBHOOK_URL] = config.teamsWebhookUrl;
		}
		if (config.slackNotificationsEnabled !== undefined) {
			existingVars[SLACK_ENV_KEYS.ENABLED] = config.slackNotificationsEnabled
				? "true"
				: "false";
		}
		if (
			config.slackWebhookUrl !== undefined &&
			(config.slackWebhookUrl || !existingVars[SLACK_ENV_KEYS.WEBHOOK_URL])
		) {
			existingVars[SLACK_ENV_KEYS.WEBHOOK_URL] = config.slackWebhookUrl;
		}
		if (config.discordNotificationsEnabled !== undefined) {
			existingVars[DISCORD_ENV_KEYS.ENABLED] = config.discordNotificationsEnabled
				? "true"
				: "false";
		}
		if (
			config.discordWebhookUrl !== undefined &&
			(config.discordWebhookUrl || !existingVars[DISCORD_ENV_KEYS.WEBHOOK_URL])
		) {
			existingVars[DISCORD_ENV_KEYS.WEBHOOK_URL] = config.discordWebhookUrl;
		}
		if (config.googleChatNotificationsEnabled !== undefined) {
			existingVars[GOOGLE_CHAT_ENV_KEYS.ENABLED] =
				config.googleChatNotificationsEnabled ? "true" : "false";
		}
		if (
			config.googleChatWebhookUrl !== undefined &&
			(config.googleChatWebhookUrl ||
				!existingVars[GOOGLE_CHAT_ENV_KEYS.WEBHOOK_URL])
		) {
			existingVars[GOOGLE_CHAT_ENV_KEYS.WEBHOOK_URL] =
				config.googleChatWebhookUrl;
		}
		if (config.notifyWebhookEnabled !== undefined) {
			existingVars[NOTIFY_WEBHOOK_ENV_KEYS.ENABLED] = config.notifyWebhookEnabled
				? "true"
				: "false";
		}
		if (
			config.notifyWebhookUrl !== undefined &&
			(config.notifyWebhookUrl ||
				!existingVars[NOTIFY_WEBHOOK_ENV_KEYS.WEBHOOK_URL])
		) {
			existingVars[NOTIFY_WEBHOOK_ENV_KEYS.WEBHOOK_URL] = config.notifyWebhookUrl;
		}
		if (config.memoryConflictNotify !== undefined) {
			existingVars[MEMORY_CONFLICT_NOTIFY_KEY] = config.memoryConflictNotify
				? "true"
				: "false";
		}
		// Git/Worktree Settings
		if (config.defaultBranch !== undefined) {
			existingVars.DEFAULT_BRANCH = config.defaultBranch;
		}
		if (config.openaiApiKey !== undefined) {
			existingVars.OPENAI_API_KEY = config.openaiApiKey;
		}
		if (config.enableFancyUi !== undefined) {
			existingVars.ENABLE_FANCY_UI = config.enableFancyUi ? "true" : "false";
		}

		// MCP Server Configuration
		if (config.mcpServers) {
			if (config.mcpServers.context7Enabled !== undefined) {
				existingVars.CONTEXT7_ENABLED = config.mcpServers.context7Enabled
					? "true"
					: "false";
			}
			if (config.mcpServers.context7ApiKey !== undefined) {
				existingVars.CONTEXT7_API_KEY = config.mcpServers.context7ApiKey;
			}
			if (config.mcpServers.linearMcpEnabled !== undefined) {
				existingVars.LINEAR_MCP_ENABLED = config.mcpServers.linearMcpEnabled
					? "true"
					: "false";
			}
			if (config.mcpServers.electronEnabled !== undefined) {
				existingVars.ELECTRON_MCP_ENABLED = config.mcpServers.electronEnabled
					? "true"
					: "false";
			}
			if (config.mcpServers.puppeteerEnabled !== undefined) {
				existingVars.PUPPETEER_MCP_ENABLED = config.mcpServers.puppeteerEnabled
					? "true"
					: "false";
			}
			if (config.mcpServers.chromeDevtoolsEnabled !== undefined) {
				existingVars.CHROME_DEVTOOLS_MCP_ENABLED = config.mcpServers
					.chromeDevtoolsEnabled
					? "true"
					: "false";
			}
		}

		// Token savings (rtk). Written to the same .workpilot/.env the backend
		// reads, so the toggle reaches the agent hook, the awareness paragraph
		// and WorkPilot's own captures from one place.
		if (config.tokenSavings) {
			if (config.tokenSavings.rtkEnabled !== undefined) {
				existingVars.RTK_ENABLED = config.tokenSavings.rtkEnabled
					? "true"
					: "false";
			}
			if (config.tokenSavings.rtkModelFacing !== undefined) {
				existingVars.RTK_MODEL_FACING = config.tokenSavings.rtkModelFacing
					? "true"
					: "false";
			}
		}

		// ui-ux-pro-max. Same file, same reason: `uiux/settings.py` reads it,
		// and the environment still wins over it.
		if (config.uiux) {
			if (config.uiux.enabled !== undefined) {
				existingVars.UIUX_ENABLED = config.uiux.enabled ? "true" : "false";
			}
			if (config.uiux.persistMaster !== undefined) {
				existingVars.UIUX_PERSIST_MASTER = config.uiux.persistMaster
					? "true"
					: "false";
			}
		}

		// Captures of a task for its PR (`pr_captures/settings.py`), shaped
		// for the backend before they reach the file (`task-captures/captures-env.ts`).
		applyCapturesToEnv(existingVars, config.captures);

		// Per-agent MCP overrides (add/remove MCPs from specific agents)
		if (config.agentMcpOverrides) {
			// First, clear any existing AGENT_MCP_* entries
			Object.keys(existingVars).forEach((key) => {
				if (key.startsWith("AGENT_MCP_")) {
					delete existingVars[key];
				}
			});

			// Add new overrides
			Object.entries(config.agentMcpOverrides).forEach(
				([agentId, override]) => {
					if (override.add && override.add.length > 0) {
						existingVars[`AGENT_MCP_${agentId}_ADD`] = override.add.join(",");
					}
					if (override.remove && override.remove.length > 0) {
						existingVars[`AGENT_MCP_${agentId}_REMOVE`] =
							override.remove.join(",");
					}
				},
			);
		}

		// Custom MCP servers (user-defined)
		if (config.customMcpServers !== undefined) {
			if (config.customMcpServers.length > 0) {
				existingVars.CUSTOM_MCP_SERVERS = JSON.stringify(
					config.customMcpServers,
				);
			} else {
				delete existingVars.CUSTOM_MCP_SERVERS;
			}
		}

		// Generate content with sections
		const content = `# WorkPilot AI Framework Environment Variables
# Managed by WorkPilot AI UI

# Claude Code OAuth Token (REQUIRED)
CLAUDE_CODE_OAUTH_TOKEN=${existingVars.CLAUDE_CODE_OAUTH_TOKEN || ""}

# Model override (OPTIONAL)
${existingVars.AUTO_BUILD_MODEL ? `AUTO_BUILD_MODEL=${existingVars.AUTO_BUILD_MODEL}` : "# AUTO_BUILD_MODEL=claude-opus-4-5-20251101"}

# =============================================================================
# LINEAR INTEGRATION (OPTIONAL)
# =============================================================================
${existingVars.LINEAR_ENABLED ? `LINEAR_ENABLED=${existingVars.LINEAR_ENABLED}` : "# LINEAR_ENABLED=false"}
${existingVars.LINEAR_API_KEY ? `LINEAR_API_KEY=${existingVars.LINEAR_API_KEY}` : "# LINEAR_API_KEY="}
${existingVars.LINEAR_TEAM_ID ? `LINEAR_TEAM_ID=${existingVars.LINEAR_TEAM_ID}` : "# LINEAR_TEAM_ID="}
${existingVars.LINEAR_PROJECT_ID ? `LINEAR_PROJECT_ID=${existingVars.LINEAR_PROJECT_ID}` : "# LINEAR_PROJECT_ID="}
${existingVars.LINEAR_REALTIME_SYNC ? `LINEAR_REALTIME_SYNC=${existingVars.LINEAR_REALTIME_SYNC}` : "# LINEAR_REALTIME_SYNC=false"}

# =============================================================================
# GITHUB INTEGRATION (OPTIONAL)
# =============================================================================
${existingVars.GITHUB_ENABLED ? `GITHUB_ENABLED=${existingVars.GITHUB_ENABLED}` : "# GITHUB_ENABLED=false"}
${existingVars.GITHUB_TOKEN ? `GITHUB_TOKEN=${existingVars.GITHUB_TOKEN}` : "# GITHUB_TOKEN="}
${existingVars.GITHUB_REPO ? `GITHUB_REPO=${existingVars.GITHUB_REPO}` : "# GITHUB_REPO=owner/repo"}
${envLine(existingVars, "GITHUB_ACCOUNT_ID")}
${existingVars.GITHUB_AUTO_SYNC ? `GITHUB_AUTO_SYNC=${existingVars.GITHUB_AUTO_SYNC}` : "# GITHUB_AUTO_SYNC=false"}

# =============================================================================
# GITLAB INTEGRATION (OPTIONAL)
# =============================================================================
${existingVars[GITLAB_ENV_KEYS.ENABLED] ? `${GITLAB_ENV_KEYS.ENABLED}=${existingVars[GITLAB_ENV_KEYS.ENABLED]}` : `# ${GITLAB_ENV_KEYS.ENABLED}=true`}
${envLine(existingVars, GITLAB_ENV_KEYS.INSTANCE_URL, "https://gitlab.com")}
${envLine(existingVars, GITLAB_ENV_KEYS.TOKEN)}
${envLine(existingVars, "GITLAB_ACCOUNT_ID")}
${envLine(existingVars, GITLAB_ENV_KEYS.PROJECT, "group/project")}
${envLine(existingVars, GITLAB_ENV_KEYS.AUTO_SYNC, "false")}

${bitbucketEnvSection(existingVars)}

# =============================================================================
# AZURE DEVOPS INTEGRATION (OPTIONAL)
# =============================================================================
${existingVars[AZURE_DEVOPS_ENV_KEYS.ENABLED] ? `${AZURE_DEVOPS_ENV_KEYS.ENABLED}=${existingVars[AZURE_DEVOPS_ENV_KEYS.ENABLED]}` : `# ${AZURE_DEVOPS_ENV_KEYS.ENABLED}=true`}
${envLine(existingVars, AZURE_DEVOPS_ENV_KEYS.ORG_URL, "https://dev.azure.com/your-org")}
${envLine(existingVars, AZURE_DEVOPS_ENV_KEYS.PAT)}
${envLine(existingVars, "AZURE_DEVOPS_ACCOUNT_ID")}
${existingVars[AZURE_DEVOPS_ENV_KEYS.ENABLED] === "true" ? `${AZURE_DEVOPS_ENV_KEYS.PROJECT}=${existingVars[AZURE_DEVOPS_ENV_KEYS.PROJECT] || ""}` : envLine(existingVars, AZURE_DEVOPS_ENV_KEYS.PROJECT, "MyProject")}
${existingVars[AZURE_DEVOPS_ENV_KEYS.ENABLED] === "true" ? `${AZURE_DEVOPS_ENV_KEYS.REPOSITORY}=${existingVars[AZURE_DEVOPS_ENV_KEYS.REPOSITORY] || ""}` : envLine(existingVars, AZURE_DEVOPS_ENV_KEYS.REPOSITORY, "MyRepository")}
${existingVars[AZURE_DEVOPS_ENV_KEYS.AUTO_SYNC] ? `${AZURE_DEVOPS_ENV_KEYS.AUTO_SYNC}=${existingVars[AZURE_DEVOPS_ENV_KEYS.AUTO_SYNC]}` : `# ${AZURE_DEVOPS_ENV_KEYS.AUTO_SYNC}=false`}

# =============================================================================
# JIRA INTEGRATION (OPTIONAL)
# =============================================================================
${existingVars[JIRA_ENV_KEYS.ENABLED] ? `${JIRA_ENV_KEYS.ENABLED}=${existingVars[JIRA_ENV_KEYS.ENABLED]}` : `# ${JIRA_ENV_KEYS.ENABLED}=false`}
${envLine(existingVars, JIRA_ENV_KEYS.INSTANCE_URL, "https://your-domain.atlassian.net")}
${envLine(existingVars, JIRA_ENV_KEYS.EMAIL)}
${envLine(existingVars, JIRA_ENV_KEYS.API_TOKEN)}
${envLine(existingVars, JIRA_ENV_KEYS.PROJECT_KEY, "PROJ")}
${envLine(existingVars, JIRA_ENV_KEYS.DEPLOYMENT, "auto")}
${envLine(existingVars, JIRA_ENV_KEYS.PR_COMMENT, "true")}
${envLine(existingVars, JIRA_ENV_KEYS.STATUS_ON_PR, "10001")}
${envLine(existingVars, JIRA_ENV_KEYS.STATUS_ON_MERGE, "10002")}
${envLine(existingVars, JIRA_ENV_KEYS.MCP_SERVER, "auto")}
${envLine(existingVars, JIRA_ENV_KEYS.MCP_WRITE, "false")}
${envLine(existingVars, "JIRA_ACCOUNT_ID")}

# =============================================================================
# CI/CD PIPELINE LOOP (OPTIONAL) — « Build rouge » column + auto-repair
# Provider: azure | github | gitlab | jenkins | none (empty = auto-detect).
# Azure/GitHub/GitLab credentials are reused from their sections above.
# =============================================================================
${envLine(existingVars, CICD_ENV_KEYS.PROVIDER, "azure")}
${existingVars[CICD_ENV_KEYS.AUTO_FIX] ? `${CICD_ENV_KEYS.AUTO_FIX}=${existingVars[CICD_ENV_KEYS.AUTO_FIX]}` : `# ${CICD_ENV_KEYS.AUTO_FIX}=true`}
${envLine(existingVars, CICD_ENV_KEYS.POLL_SECONDS, "60")}
${envLine(existingVars, CICD_ENV_KEYS.JENKINS_URL, "https://jenkins.example.com")}
${envLine(existingVars, CICD_ENV_KEYS.JENKINS_JOB, "my-multibranch-job")}
${envLine(existingVars, CICD_ENV_KEYS.JENKINS_USER)}
${envLine(existingVars, CICD_ENV_KEYS.JENKINS_TOKEN)}

# =============================================================================
# CHANNEL NOTIFICATIONS (OPTIONAL)
# Announce on your channels when a task is done and its PR is created.
# Each channel needs a webhook URL (Incoming Webhook / channel webhook).
# =============================================================================
# Microsoft Teams
${existingVars[TEAMS_ENV_KEYS.ENABLED] ? `${TEAMS_ENV_KEYS.ENABLED}=${existingVars[TEAMS_ENV_KEYS.ENABLED]}` : `# ${TEAMS_ENV_KEYS.ENABLED}=false`}
${envLine(existingVars, TEAMS_ENV_KEYS.WEBHOOK_URL, "https://xxx.webhook.office.com/webhookb2/...")}
# Slack
${existingVars[SLACK_ENV_KEYS.ENABLED] ? `${SLACK_ENV_KEYS.ENABLED}=${existingVars[SLACK_ENV_KEYS.ENABLED]}` : `# ${SLACK_ENV_KEYS.ENABLED}=false`}
${envLine(existingVars, SLACK_ENV_KEYS.WEBHOOK_URL, "https://hooks.slack.com/services/...")}
# Discord
${existingVars[DISCORD_ENV_KEYS.ENABLED] ? `${DISCORD_ENV_KEYS.ENABLED}=${existingVars[DISCORD_ENV_KEYS.ENABLED]}` : `# ${DISCORD_ENV_KEYS.ENABLED}=false`}
${envLine(existingVars, DISCORD_ENV_KEYS.WEBHOOK_URL, "https://discord.com/api/webhooks/...")}
# Google Chat
${existingVars[GOOGLE_CHAT_ENV_KEYS.ENABLED] ? `${GOOGLE_CHAT_ENV_KEYS.ENABLED}=${existingVars[GOOGLE_CHAT_ENV_KEYS.ENABLED]}` : `# ${GOOGLE_CHAT_ENV_KEYS.ENABLED}=false`}
${envLine(existingVars, GOOGLE_CHAT_ENV_KEYS.WEBHOOK_URL, "https://chat.googleapis.com/v1/spaces/...")}
# Generic webhook (flat JSON POST)
${existingVars[NOTIFY_WEBHOOK_ENV_KEYS.ENABLED] ? `${NOTIFY_WEBHOOK_ENV_KEYS.ENABLED}=${existingVars[NOTIFY_WEBHOOK_ENV_KEYS.ENABLED]}` : `# ${NOTIFY_WEBHOOK_ENV_KEYS.ENABLED}=false`}
${envLine(existingVars, NOTIFY_WEBHOOK_ENV_KEYS.WEBHOOK_URL, "https://example.com/webhook")}
# Also announce a memory conflict a teammate's sync brought (titles, a short preview, authors' names)
${existingVars[MEMORY_CONFLICT_NOTIFY_KEY] ? `${MEMORY_CONFLICT_NOTIFY_KEY}=${existingVars[MEMORY_CONFLICT_NOTIFY_KEY]}` : `# ${MEMORY_CONFLICT_NOTIFY_KEY}=false`}

# =============================================================================
# GIT/WORKTREE SETTINGS (OPTIONAL)
# =============================================================================
# Default base branch for worktree creation
# If not set, WorkPilot AI will auto-detect main/master, or fall back to current branch
${existingVars.DEFAULT_BRANCH ? `DEFAULT_BRANCH=${existingVars.DEFAULT_BRANCH}` : "# DEFAULT_BRANCH=main"}

# =============================================================================
# UI SETTINGS (OPTIONAL)
# =============================================================================
${existingVars.ENABLE_FANCY_UI ? `ENABLE_FANCY_UI=${existingVars.ENABLE_FANCY_UI}` : "# ENABLE_FANCY_UI=true"}

# =============================================================================
# MCP SERVER CONFIGURATION (per-project overrides)
# =============================================================================
# Context7 documentation lookup (default: enabled)
${existingVars.CONTEXT7_ENABLED ? `CONTEXT7_ENABLED=${existingVars.CONTEXT7_ENABLED}` : "# CONTEXT7_ENABLED=true"}
# Context7 API key - optional; without it the quota is the anonymous per-IP one
${existingVars.CONTEXT7_API_KEY ? `CONTEXT7_API_KEY=${existingVars.CONTEXT7_API_KEY}` : "# CONTEXT7_API_KEY="}
# Linear MCP integration (default: follows LINEAR_API_KEY)
${existingVars.LINEAR_MCP_ENABLED ? `LINEAR_MCP_ENABLED=${existingVars.LINEAR_MCP_ENABLED}` : "# LINEAR_MCP_ENABLED=true"}
# Electron desktop automation - QA agents only (default: disabled)
${existingVars.ELECTRON_MCP_ENABLED ? `ELECTRON_MCP_ENABLED=${existingVars.ELECTRON_MCP_ENABLED}` : "# ELECTRON_MCP_ENABLED=false"}
# Puppeteer browser automation - QA agents only (default: disabled)
${existingVars.PUPPETEER_MCP_ENABLED ? `PUPPETEER_MCP_ENABLED=${existingVars.PUPPETEER_MCP_ENABLED}` : "# PUPPETEER_MCP_ENABLED=false"}
# Chrome DevTools browser automation - coder and QA agents (default: disabled)
${existingVars.CHROME_DEVTOOLS_MCP_ENABLED ? `CHROME_DEVTOOLS_MCP_ENABLED=${existingVars.CHROME_DEVTOOLS_MCP_ENABLED}` : "# CHROME_DEVTOOLS_MCP_ENABLED=false"}

# =============================================================================
# TOKEN SAVINGS (rtk)
# Condensed command output, for the models only (default: enabled)
# =============================================================================
${existingVars.RTK_ENABLED ? `RTK_ENABLED=${existingVars.RTK_ENABLED}` : "# RTK_ENABLED=true"}
${existingVars.RTK_MODEL_FACING ? `RTK_MODEL_FACING=${existingVars.RTK_MODEL_FACING}` : "# RTK_MODEL_FACING=true"}

# =============================================================================
# UI/UX DESIGN SYSTEM (ui-ux-pro-max)
# Only on tasks that touch an interface (default: enabled)
# =============================================================================
${existingVars.UIUX_ENABLED ? `UIUX_ENABLED=${existingVars.UIUX_ENABLED}` : "# UIUX_ENABLED=true"}
${existingVars.UIUX_PERSIST_MASTER ? `UIUX_PERSIST_MASTER=${existingVars.UIUX_PERSIST_MASTER}` : "# UIUX_PERSIST_MASTER=true"}

# =============================================================================
# TASK CAPTURES FOR THE PULL REQUEST
# Before/after screenshots, personal data replaced by fakes (default: auto)
# =============================================================================
${capturesTemplateLines(existingVars)}

# =============================================================================
# PER-AGENT MCP OVERRIDES
# Add or remove MCP servers for specific agents
# Format: AGENT_MCP_<agent_type>_ADD=server1,server2
# Format: AGENT_MCP_<agent_type>_REMOVE=server1,server2
# =============================================================================
${
	Object.entries(existingVars)
		.filter(([key]) => key.startsWith("AGENT_MCP_"))
		.map(([key, value]) => `${key}=${value}`)
		.join("\n") || "# No per-agent overrides configured"
}

# =============================================================================
# CUSTOM MCP SERVERS
# User-defined MCP servers (command-based or HTTP-based)
# JSON format: [{"id":"...","name":"...","type":"command|http",...}]
# =============================================================================
${existingVars.CUSTOM_MCP_SERVERS ? `CUSTOM_MCP_SERVERS=${existingVars.CUSTOM_MCP_SERVERS}` : "# CUSTOM_MCP_SERVERS=[]"}

# =============================================================================
# PROVIDER KEYS
# Read by provider clients and the local OCR / Ollama engines.
# =============================================================================
${existingVars.OPENAI_API_KEY ? `OPENAI_API_KEY=${existingVars.OPENAI_API_KEY}` : "# OPENAI_API_KEY="}
${existingVars.AZURE_OPENAI_API_KEY ? `AZURE_OPENAI_API_KEY=${existingVars.AZURE_OPENAI_API_KEY}` : "# AZURE_OPENAI_API_KEY="}
${existingVars.AZURE_OPENAI_BASE_URL ? `AZURE_OPENAI_BASE_URL=${existingVars.AZURE_OPENAI_BASE_URL}` : "# AZURE_OPENAI_BASE_URL="}
${existingVars.VOYAGE_API_KEY ? `VOYAGE_API_KEY=${existingVars.VOYAGE_API_KEY}` : "# VOYAGE_API_KEY="}
${existingVars.GOOGLE_API_KEY ? `GOOGLE_API_KEY=${existingVars.GOOGLE_API_KEY}` : "# GOOGLE_API_KEY="}
${existingVars.OLLAMA_BASE_URL ? `OLLAMA_BASE_URL=${existingVars.OLLAMA_BASE_URL}` : "# OLLAMA_BASE_URL=http://localhost:11434"}
`;

		// A key the template does not print belongs to someone else: the Figma
		// token (figma-handlers.ts), the docintel / watermarks / verify / libdocs
		// switches, AI_PROVIDER, a line written by hand. Carried over as written,
		// since parseEnvFile strips quotes. AGENT_MCP_* is the template's even
		// when it prints none: an override update may have just removed them.
		const templateKeys = envTemplateKeys(content);
		const otherLines = existingContent
			? unownedEnvLines(
					existingContent,
					(key) => templateKeys.has(key) || key.startsWith("AGENT_MCP_"),
				)
			: [];
		if (otherLines.length === 0) {
			return content;
		}

		return `${content}
# =============================================================================
# OTHER SETTINGS
# Not managed by this screen, kept as written
# =============================================================================
${otherLines.join("\n")}
`;
	};

	ipcMain.handle(
		IPC_CHANNELS.ENV_GET,
		async (_, projectId: string): Promise<IPCResult<ProjectEnvConfig>> => {
			const project = projectStore.getProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}

			if (!project.autoBuildPath) {
				return { success: false, error: "Project not initialized" };
			}

			const envPath = path.join(project.path, project.autoBuildPath, ".env");

			// Load global settings for fallbacks — through settings-utils, which
			// decrypts the stored keys.
			const globalSettings: AppSettings = {
				...DEFAULT_APP_SETTINGS,
				...readSettingsFile(),
			};

			// Default config
			const config: ProjectEnvConfig = {
				claudeAuthStatus: "not_configured",
				linearEnabled: false,
				githubEnabled: false,
				gitlabEnabled: false,
				azureDevOpsEnabled: false,
				jiraEnabled: false,
				teamsNotificationsEnabled: false,
				enableFancyUi: true,
				claudeTokenIsGlobal: false,
				openaiKeyIsGlobal: false,
			};

			// Parse project-specific .env if it exists, tokens decrypted
			const vars = readProjectEnvFile(envPath);

			// Claude OAuth Token: project-specific takes precedence, then global
			if (vars.CLAUDE_CODE_OAUTH_TOKEN) {
				config.claudeOAuthToken = vars.CLAUDE_CODE_OAUTH_TOKEN;
				config.claudeAuthStatus = "token_set";
				config.claudeTokenIsGlobal = false;
			} else if (globalSettings.globalClaudeOAuthToken) {
				config.claudeOAuthToken = globalSettings.globalClaudeOAuthToken;
				config.claudeAuthStatus = "token_set";
				config.claudeTokenIsGlobal = true;
			}

			if (vars.AUTO_BUILD_MODEL) {
				config.autoBuildModel = vars.AUTO_BUILD_MODEL;
			}

			if (vars.LINEAR_API_KEY) {
				config.linearApiKey = vars.LINEAR_API_KEY;
			}
			// Explicit LINEAR_ENABLED wins; fall back to API-key presence (legacy .env files)
			if (vars.LINEAR_ENABLED !== undefined) {
				config.linearEnabled = vars.LINEAR_ENABLED.toLowerCase() === "true";
			} else if (vars.LINEAR_API_KEY) {
				config.linearEnabled = true;
			}
			if (vars.LINEAR_TEAM_ID) {
				config.linearTeamId = vars.LINEAR_TEAM_ID;
			}
			if (vars.LINEAR_PROJECT_ID) {
				config.linearProjectId = vars.LINEAR_PROJECT_ID;
			}
			if (vars.LINEAR_REALTIME_SYNC?.toLowerCase() === "true") {
				config.linearRealtimeSync = true;
			}

			// GitHub config
			if (vars.GITHUB_TOKEN) {
				config.githubToken = vars.GITHUB_TOKEN;
			}
			// Explicit GITHUB_ENABLED wins; fall back to token presence (legacy .env files)
			if (vars.GITHUB_ENABLED !== undefined) {
				config.githubEnabled = vars.GITHUB_ENABLED.toLowerCase() === "true";
			} else if (vars.GITHUB_TOKEN) {
				config.githubEnabled = true;
			}
			if (vars.GITHUB_REPO) {
				config.githubRepo = vars.GITHUB_REPO;
			}
			if (vars.GITHUB_AUTO_SYNC?.toLowerCase() === "true") {
				config.githubAutoSync = true;
			}

			readForgeAccountIds(vars, config);

			// GitLab config
			if (vars[GITLAB_ENV_KEYS.TOKEN]) {
				config.gitlabToken = vars[GITLAB_ENV_KEYS.TOKEN];
				// Enable by default if token exists and GITLAB_ENABLED is not explicitly false
				config.gitlabEnabled =
					vars[GITLAB_ENV_KEYS.ENABLED]?.toLowerCase() !== "false";
			}
			if (vars[GITLAB_ENV_KEYS.INSTANCE_URL]) {
				config.gitlabInstanceUrl = vars[GITLAB_ENV_KEYS.INSTANCE_URL];
			}
			if (vars[GITLAB_ENV_KEYS.PROJECT]) {
				config.gitlabProject = vars[GITLAB_ENV_KEYS.PROJECT];
			}
			if (vars[GITLAB_ENV_KEYS.AUTO_SYNC]?.toLowerCase() === "true") {
				config.gitlabAutoSync = true;
			}

			Object.assign(config, readBitbucketEnvConfig(vars));

			// Azure DevOps config
			if (vars[AZURE_DEVOPS_ENV_KEYS.PAT]) {
				config.azureDevOpsPat = vars[AZURE_DEVOPS_ENV_KEYS.PAT];
			}
			// Azure DevOps integration
			if (vars[AZURE_DEVOPS_ENV_KEYS.ENABLED]?.toLowerCase() === "true") {
				config.azureDevOpsEnabled = true;
			}
			if (vars[AZURE_DEVOPS_ENV_KEYS.ORG_URL]) {
				config.azureDevOpsOrgUrl = vars[AZURE_DEVOPS_ENV_KEYS.ORG_URL];
			}
			if (vars[AZURE_DEVOPS_ENV_KEYS.PROJECT]) {
				config.azureDevOpsProject = vars[AZURE_DEVOPS_ENV_KEYS.PROJECT];
			}
			if (vars[AZURE_DEVOPS_ENV_KEYS.REPOSITORY]) {
				config.azureDevOpsRepository = vars[AZURE_DEVOPS_ENV_KEYS.REPOSITORY];
			}
			// Backward compat: if REPOSITORY is not set but PROJECT looks like a repo name
			// (contains spaces or doesn't match project name), treat it as repository
			if (!config.azureDevOpsRepository && config.azureDevOpsProject) {
				// Will be overridden once project name is auto-detected
				config.azureDevOpsRepository = config.azureDevOpsProject;
			}
			// Auto-sync defaults to true if Azure DevOps is enabled and not explicitly set
			if (vars[AZURE_DEVOPS_ENV_KEYS.AUTO_SYNC] !== undefined) {
				config.azureDevOpsAutoSync =
					vars[AZURE_DEVOPS_ENV_KEYS.AUTO_SYNC]?.toLowerCase() === "true";
			} else if (config.azureDevOpsEnabled) {
				config.azureDevOpsAutoSync = true;
			}

			// Jira config
			if (vars[JIRA_ENV_KEYS.ENABLED]?.toLowerCase() === "true") {
				config.jiraEnabled = true;
			}
			if (vars[JIRA_ENV_KEYS.INSTANCE_URL]) {
				config.jiraInstanceUrl = vars[JIRA_ENV_KEYS.INSTANCE_URL];
			}
			if (vars[JIRA_ENV_KEYS.EMAIL]) {
				config.jiraEmail = vars[JIRA_ENV_KEYS.EMAIL];
			}
			if (vars[JIRA_ENV_KEYS.API_TOKEN]) {
				config.jiraApiToken = vars[JIRA_ENV_KEYS.API_TOKEN];
			}
			if (vars[JIRA_ENV_KEYS.PROJECT_KEY]) {
				config.jiraProjectKey = vars[JIRA_ENV_KEYS.PROJECT_KEY];
			}
			const jiraDeployment = vars[JIRA_ENV_KEYS.DEPLOYMENT];
			if (jiraDeployment === "cloud" || jiraDeployment === "datacenter") {
				config.jiraDeployment = jiraDeployment;
			}
			Object.assign(config, jiraWriteBackConfig(vars, JIRA_ENV_KEYS));

			// CI/CD pipeline loop (« Build rouge »)
			if (vars[CICD_ENV_KEYS.PROVIDER] !== undefined) {
				config.cicdProvider = vars[
					CICD_ENV_KEYS.PROVIDER
				] as ProjectEnvConfig["cicdProvider"];
			}
			// Default true: only an explicit "false" disables the auto-repair
			config.cicdAutoFix =
				vars[CICD_ENV_KEYS.AUTO_FIX]?.toLowerCase() !== "false";
			if (vars[CICD_ENV_KEYS.POLL_SECONDS]) {
				const pollSeconds = Number.parseInt(
					vars[CICD_ENV_KEYS.POLL_SECONDS],
					10,
				);
				if (Number.isFinite(pollSeconds) && pollSeconds > 0) {
					config.cicdPollSeconds = pollSeconds;
				}
			}
			if (vars[CICD_ENV_KEYS.JENKINS_URL]) {
				config.cicdJenkinsUrl = vars[CICD_ENV_KEYS.JENKINS_URL];
			}
			if (vars[CICD_ENV_KEYS.JENKINS_JOB]) {
				config.cicdJenkinsJob = vars[CICD_ENV_KEYS.JENKINS_JOB];
			}
			if (vars[CICD_ENV_KEYS.JENKINS_USER]) {
				config.cicdJenkinsUser = vars[CICD_ENV_KEYS.JENKINS_USER];
			}
			if (vars[CICD_ENV_KEYS.JENKINS_TOKEN]) {
				config.cicdJenkinsToken = vars[CICD_ENV_KEYS.JENKINS_TOKEN];
			}

			// Channel Notifications (Teams / Slack / Discord / Google Chat / webhook)
			if (vars[TEAMS_ENV_KEYS.ENABLED]?.toLowerCase() === "true") {
				config.teamsNotificationsEnabled = true;
			}
			if (vars[TEAMS_ENV_KEYS.WEBHOOK_URL]) {
				config.teamsWebhookUrl = vars[TEAMS_ENV_KEYS.WEBHOOK_URL];
			}
			if (vars[SLACK_ENV_KEYS.ENABLED]?.toLowerCase() === "true") {
				config.slackNotificationsEnabled = true;
			}
			if (vars[SLACK_ENV_KEYS.WEBHOOK_URL]) {
				config.slackWebhookUrl = vars[SLACK_ENV_KEYS.WEBHOOK_URL];
			}
			if (vars[DISCORD_ENV_KEYS.ENABLED]?.toLowerCase() === "true") {
				config.discordNotificationsEnabled = true;
			}
			if (vars[DISCORD_ENV_KEYS.WEBHOOK_URL]) {
				config.discordWebhookUrl = vars[DISCORD_ENV_KEYS.WEBHOOK_URL];
			}
			if (vars[GOOGLE_CHAT_ENV_KEYS.ENABLED]?.toLowerCase() === "true") {
				config.googleChatNotificationsEnabled = true;
			}
			if (vars[GOOGLE_CHAT_ENV_KEYS.WEBHOOK_URL]) {
				config.googleChatWebhookUrl = vars[GOOGLE_CHAT_ENV_KEYS.WEBHOOK_URL];
			}
			if (vars[NOTIFY_WEBHOOK_ENV_KEYS.ENABLED]?.toLowerCase() === "true") {
				config.notifyWebhookEnabled = true;
			}
			if (vars[NOTIFY_WEBHOOK_ENV_KEYS.WEBHOOK_URL]) {
				config.notifyWebhookUrl = vars[NOTIFY_WEBHOOK_ENV_KEYS.WEBHOOK_URL];
			}
			if (vars[MEMORY_CONFLICT_NOTIFY_KEY]?.toLowerCase() === "true") {
				config.memoryConflictNotify = true;
			}

			// Git/Worktree config
			if (vars.DEFAULT_BRANCH) {
				config.defaultBranch = vars.DEFAULT_BRANCH;
			}

			// OpenAI API Key: project-specific takes precedence, then global
			if (vars.OPENAI_API_KEY) {
				config.openaiApiKey = vars.OPENAI_API_KEY;
				config.openaiKeyIsGlobal = false;
			} else if (globalSettings.globalOpenAIApiKey) {
				config.openaiApiKey = globalSettings.globalOpenAIApiKey;
				config.openaiKeyIsGlobal = true;
			}

			if (vars.ENABLE_FANCY_UI?.toLowerCase() === "false") {
				config.enableFancyUi = false;
			}

			// MCP Server Configuration (per-project overrides)
			// Default: context7=true, linear=true (if API key set), electron/puppeteer=false
			config.mcpServers = {
				context7Enabled: vars.CONTEXT7_ENABLED?.toLowerCase() !== "false", // default true
				context7ApiKey: vars.CONTEXT7_API_KEY,
				linearMcpEnabled: vars.LINEAR_MCP_ENABLED?.toLowerCase() !== "false", // default true
				electronEnabled: vars.ELECTRON_MCP_ENABLED?.toLowerCase() === "true", // default false
				puppeteerEnabled: vars.PUPPETEER_MCP_ENABLED?.toLowerCase() === "true", // default false
				chromeDevtoolsEnabled:
					vars.CHROME_DEVTOOLS_MCP_ENABLED?.toLowerCase() === "true", // default false
			};

			// Token savings (rtk) — both default true, because "on" costs
			// nothing on a machine without rtk: every backend entry point
			// answers "not installed" before doing any work.
			config.tokenSavings = {
				rtkEnabled: vars.RTK_ENABLED?.toLowerCase() !== "false",
				rtkModelFacing: vars.RTK_MODEL_FACING?.toLowerCase() !== "false",
			};

			// ui-ux-pro-max — both default true: relevance is decided per
			// task, and a backend task gets nothing whatever these say.
			config.uiux = {
				enabled: vars.UIUX_ENABLED?.toLowerCase() !== "false",
				persistMaster: vars.UIUX_PERSIST_MASTER?.toLowerCase() !== "false",
			};

			// Task captures for the PR: the defaults of `pr_captures/settings.py`.
			config.captures = capturesFromEnv(vars);

			// Parse per-agent MCP overrides (AGENT_MCP_<agent>_ADD/REMOVE)
			const agentMcpOverrides: Record<
				string,
				{ add?: string[]; remove?: string[] }
			> = {};
			Object.entries(vars).forEach(([key, value]) => {
				if (key.startsWith("AGENT_MCP_") && key.endsWith("_ADD")) {
					const agentId = key.replace("AGENT_MCP_", "").replace("_ADD", "");
					if (!agentMcpOverrides[agentId]) agentMcpOverrides[agentId] = {};
					agentMcpOverrides[agentId].add = value
						.split(",")
						.map((s) => s.trim())
						.filter(Boolean);
				} else if (key.startsWith("AGENT_MCP_") && key.endsWith("_REMOVE")) {
					const agentId = key.replace("AGENT_MCP_", "").replace("_REMOVE", "");
					if (!agentMcpOverrides[agentId]) agentMcpOverrides[agentId] = {};
					agentMcpOverrides[agentId].remove = value
						.split(",")
						.map((s) => s.trim())
						.filter(Boolean);
				}
			});

			if (Object.keys(agentMcpOverrides).length > 0) {
				config.agentMcpOverrides = agentMcpOverrides;
			}

			// Parse custom MCP servers (user-defined)
			if (vars.CUSTOM_MCP_SERVERS) {
				config.customMcpServers = parseCustomMcpServers(vars.CUSTOM_MCP_SERVERS);
			}

			// Secrets stay in the main process: the renderer learns which are set.
			return { success: true, data: maskProjectEnvSecrets(config) };
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.ENV_UPDATE,
		async (
			_,
			projectId: string,
			config: Partial<ProjectEnvConfig>,
		): Promise<IPCResult> => {
			// Checked before anything is touched: the renderer is not trusted,
			// and a value holding a line break would write lines of its own.
			const lineBreakAt = findEnvLineBreak(config);
			if (lineBreakAt !== null) {
				return {
					success: false,
					error: `Line breaks are not allowed in project settings (${lineBreakAt})`,
				};
			}
			const accountRefusal = forgeAccountIdRefusal(config);
			if (accountRefusal) return { success: false, error: accountRefusal };

			const project = projectStore.getProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}

			// If the project hasn't been initialized yet (no .workpilot/ on disk yet),
			// bootstrap autoBuildPath so integration config set at creation time (e.g. Azure/Jira
			// from AddProjectModal) can still be persisted. The .workpilot/ directory itself is
			// created below by writeProjectEnvFile when writing the .env file.
			let autoBuildPath = project.autoBuildPath;
			if (!autoBuildPath) {
				autoBuildPath = ".workpilot";
				projectStore.updateAutoBuildPath(project.id, autoBuildPath);
			}

			const envPath = path.join(project.path, autoBuildPath, ".env");

			try {
				// Read existing content if file exists (atomic read, no TOCTOU)
				let existingContent: string | undefined;
				try {
					existingContent = readFileSync(envPath, "utf-8");
				} catch (readErr: unknown) {
					if ((readErr as NodeJS.ErrnoException).code !== "ENOENT")
						throw readErr;
					// File doesn't exist yet - existingContent stays undefined
				}

				// Generate new content
				// A secret sent back as the mask ENV_GET showed keeps its stored value;
				// the mask of a gh or glab sign-in stands for the token it holds now.
				const storedServers = parseCustomMcpServers(
					existingContent ? parseEnvFile(existingContent).CUSTOM_MCP_SERVERS : undefined,
				);
				const unmasked = unmaskProjectEnvUpdate(config, storedServers);
				// The project's MCP install policy (#369): a server added or changed
				// is checked here, whatever the renderer showed.
				const refusal = await mcpInstallRefusal(
					project.path,
					storedServers,
					unmasked.customMcpServers,
					installGuardDeps(),
				);
				if (refusal) {
					return {
						success: false,
						error: refusalMessage(refusal),
						data: { mcpPolicyRefusal: refusal },
					};
				}
				// A low-score server is written confined (`confineBelow`, #369 lot 5).
				if (unmasked.customMcpServers) {
					unmasked.customMcpServers = await withMcpConfinement(
						project.path,
						unmasked.customMcpServers,
						installGuardDeps(),
					);
				}
				const newContent = generateEnvContent(
					await withGlabCliToken(config, await withGhCliToken(config, unmasked)),
					existingContent,
				);
				// A token kept behind the mask is not sent to a new address.
				if (
					secretKeptForNewAddress(
						PROJECT_SECRET_ENDPOINTS,
						existingContent ? parseEnvFile(existingContent) : {},
						parseEnvFile(newContent),
					)
				) {
					return { success: false, error: SECRET_FOR_NEW_ADDRESS };
				}

				// A .env written before initialization has no .gitignore entry yet
				await ensureProjectEnvIgnored(project.path, autoBuildPath);
				// Tokens encrypted, file owner-only, parent directory created when
				// .workpilot was deleted or never made (project-env-file)
				writeProjectEnvFile(envPath, newContent);

				return { success: true };
			} catch (error) {
				console.error("[ENV_UPDATE] Error updating .env file:", error);
				return {
					success: false,
					error:
						error instanceof Error
							? error.message
							: "Failed to update .env file",
				};
			}
		},
	);

	/**
	 * Send a test message to a notification channel. The URL is the one stored
	 * in the project's `.workpilot/.env`: the renderer only holds the mask. A
	 * URL the renderer passes is used only when it is a new one (not the mask).
	 * The backend validates it and posts it (a renderer fetch would hit CORS).
	 */
	ipcMain.handle(
		IPC_CHANNELS.ENV_TEST_NOTIFICATION_WEBHOOK,
		async (
			_,
			projectId: unknown,
			channel: unknown,
			url?: unknown,
		): Promise<IPCResult<{ delivered: boolean }>> => {
			const project =
				typeof projectId === "string"
					? projectStore.getProject(projectId)
					: undefined;
			if (!project) return { success: false, error: "Project not found" };
			const key =
				typeof channel === "string"
					? NOTIFICATION_WEBHOOK_KEYS[channel]
					: undefined;
			if (!key) return { success: false, error: "Unknown channel" };

			const typed =
				typeof url === "string" ? unmaskSecret(url.trim()) : undefined;
			const webhookUrl =
				typed ||
				readProjectEnv(project)[key] ||
				"";
			if (!webhookUrl) return { success: false, error: "No webhook URL" };

			const result = await backendFetch<{ success?: boolean; error?: string }>(
				"/api/notifications/test",
				// backendFetch sets the JSON content type (and auth in server mode).
				{ method: "POST", body: JSON.stringify({ channel, url: webhookUrl }) },
			);
			if (!result.success) return { success: false, error: result.error };
			return { success: true, data: { delivered: true } };
		},
	);

	// Helper function to check Claude CLI availability
	const checkClaudeCliAvailability = (
		claudeCmd: string,
		claudeEnv: Record<string, string>,
		projectPath: string,
	): Promise<ClaudeAuthResult> => {
		return new Promise((resolve) => {
			const proc = spawn(
				getSpawnCommand(claudeCmd),
				["--version"],
				getSpawnOptions(claudeCmd, {
					cwd: projectPath,
					env: claudeEnv,
				}),
			);

			let _stdout = "";
			let _stderr = "";

			proc.stdout?.on("data", (data: Buffer) => {
				_stdout += data.toString("utf-8");
			});

			proc.stderr?.on("data", (data: Buffer) => {
				_stderr += data.toString("utf-8");
			});

			proc.on("close", (code: number | null) => {
				if (code === 0) {
					checkClaudeAuthentication(claudeCmd, claudeEnv, projectPath, resolve);
				} else {
					resolve({
						success: false,
						authenticated: false,
						error: "Claude CLI not found. Please install it first.",
					});
				}
			});

			proc.on("error", () => {
				resolve({
					success: false,
					authenticated: false,
					error: "Claude CLI not found. Please install it first.",
				});
			});
		});
	};

	// Helper function to check Claude authentication
	const checkClaudeAuthentication = (
		claudeCmd: string,
		claudeEnv: Record<string, string>,
		projectPath: string,
		resolve: (value: ClaudeAuthResult) => void,
	): void => {
		const authCheck = spawn(
			getSpawnCommand(claudeCmd),
			["api", "--help"],
			getSpawnOptions(claudeCmd, {
				cwd: projectPath,
				env: claudeEnv,
			}),
		);

		authCheck.on("close", (authCode: number | null) => {
			resolve({
				success: true,
				authenticated: authCode === 0,
			});
		});

		authCheck.on("error", () => {
			resolve({
				success: true,
				authenticated: false,
				error: "Could not verify authentication",
			});
		});
	};

	ipcMain.handle(
		IPC_CHANNELS.ENV_CHECK_CLAUDE_AUTH,
		async (_, projectId: string): Promise<IPCResult<ClaudeAuthResult>> => {
			const project = projectStore.getProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}

			// Use async version to avoid blocking main process during CLI detection
			const resolved = await resolveClaudeCliInvocationAsync();
			if ("error" in resolved) {
				return { success: false, error: resolved.error };
			}
			const claudeCmd = resolved.command;
			const claudeEnv = resolved.env;

			try {
				// Check if Claude CLI is available and authenticated
				const result = await checkClaudeCliAvailability(
					claudeCmd,
					claudeEnv,
					project.path,
				);

				if (!result.success) {
					return {
						success: false,
						error: result.error || "Failed to check Claude auth",
					};
				}
				return { success: true, data: result };
			} catch (error) {
				return {
					success: false,
					error:
						error instanceof Error
							? error.message
							: "Failed to check Claude auth",
				};
			}
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.ENV_INVOKE_CLAUDE_SETUP,
		async (_, projectId: string): Promise<IPCResult<ClaudeAuthResult>> => {
			const project = projectStore.getProject(projectId);
			if (!project) {
				return { success: false, error: "Project not found" };
			}

			// Use async version to avoid blocking main process during CLI detection
			const resolved = await resolveClaudeCliInvocationAsync();
			if ("error" in resolved) {
				return { success: false, error: resolved.error };
			}
			const claudeCmd = resolved.command;
			const claudeEnv = resolved.env;

			try {
				// Run claude setup-token which will open browser for OAuth
				const result = await new Promise<ClaudeAuthResult>((resolve) => {
					const proc = spawn(
						getSpawnCommand(claudeCmd),
						["setup-token"],
						getSpawnOptions(claudeCmd, {
							cwd: project.path,
							env: claudeEnv,
							stdio: "inherit", // This allows the terminal to handle the interactive auth
						}),
					);

					proc.on("close", (code: number | null) => {
						if (code === 0) {
							resolve({
								success: true,
								authenticated: true,
							});
						} else {
							resolve({
								success: false,
								authenticated: false,
								error: "Setup cancelled or failed",
							});
						}
					});

					proc.on("error", (err: Error) => {
						resolve({
							success: false,
							authenticated: false,
							error: err.message,
						});
					});
				});

				if (!result.success) {
					return {
						success: false,
						error: result.error || "Failed to invoke Claude setup",
					};
				}
				return { success: true, data: result };
			} catch (error) {
				return {
					success: false,
					error:
						error instanceof Error
							? error.message
							: "Failed to invoke Claude setup",
				};
			}
		},
	);
}
