import { buildJevEnvironment } from "../jev/environment";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { app } from "electron";


import type { EventEmitter } from "node:events";
import type { CompletablePhase } from "../../shared/constants/phase-protocol";
import { isPausePhase } from "../../shared/constants/phase-protocol";
import { stripAnsiCodes } from "../../shared/utils/ansi-sanitizer";
import { processAccountsEnv } from "../ai-accounts/account-attribution";
import { servedAccountPins } from "../ai-accounts/pinned-account-env";
import { appLog } from "../app-logger";
import { clearKeychainCache } from "../claude-profile/credential-utils";
import { getProfileSelectionLock } from "../claude-profile/profile-selection-lock";
import {
	ensureValidToken,
	markAgentRunning,
	markAgentStopped,
} from "../claude-profile/token-refresh";
import { getClaudeProfileManager } from "../claude-profile-manager";
import { getToolInfo } from "../cli-tool-manager";
import { getAugmentedEnv } from "../env-utils";
import { isWindows, killProcessGracefully } from "../platform";
import { readProjectForgeEnv } from "../forge/forge-credentials";
import { withJiraMcpAccount } from "../forge/jira-mcp-env";
import { projectStore } from "../project-store";
import {
	chainHasOtherProvider,
	FAILOVER_REQUEST_EVENT,
	type FailoverReason,
	taskPhaseProvider,
} from "../provider-failover/task-phase-provider";
import { agentSafetyEnv } from "./agent-safety-env";
import { codeModeEnv } from "./code-mode-env";
import { pinnedClaudeProfile, pinnedClaudeProfileEnv } from "./pinned-claude-profile";
import { buildTaskProviderEnv, type TaskProviderPlan } from "./task-provider-env";
import { parsePythonCommand, validatePythonPath } from "../python-detector";
import {
	getConfiguredPythonPath,
	pythonEnvManager,
} from "../python-env-manager";
import {
	createSDKRateLimitInfo,
	detectAuthFailure,
	detectBillingFailure,
	detectRateLimit,
	getBestAvailableProfileEnv,
} from "../rate-limit-detector";
import { credentialManager } from "../services/credential-manager";
import { getAPIProfileEnv } from "../services/profile";
import { loadBackendEnv } from "../source-env";
import type { AgentEvents } from "./agent-events";
import type { AgentState } from "./agent-state";
import { crossReviewEnv, getOAuthModeClearVars, specByExampleEnv } from "./env-utils";
import { suitePlacementEnv } from "../suite-placement/build-env";
import { ciRouteAvailable } from "../suite-placement/ci-route";
import { forwardTaskEventToHooks } from "./hook-bridge";
import { PERMISSION_CHANNEL_ENV } from "../task-permissions";
import { parseTaskEvent } from "./task-event-parser";
import type { ExecutionProgressData, ProcessType } from "./types";
import { autoSplitEnv } from "../../shared/utils/task-split";
import { isClaudeProvider } from "../../shared/utils/task-engine";

/**
 * Détermine si l'arrêt du processus backend doit être signalé comme un échec.
 *
 * Le pipeline ne se termine proprement que lorsqu'il émet une phase terminale
 * (`complete` ou `failed`). Si le processus se termine — y compris avec le code
 * 0 (arrêt « propre » au milieu du pipeline, crash silencieux ou kill externe) —
 * sans avoir atteint une phase terminale, la tâche resterait bloquée sur une
 * phase « active » côté UI, ce qui ressemble à des logs qui ne se rafraîchissent
 * plus. On force alors une transition vers `failed` pour débloquer l'interface.
 *
 * @returns le message d'échec à émettre, ou `null` si l'arrêt est légitime.
 */
export function resolveExitFailure(
	code: number | null,
	currentPhase: ExecutionProgressData["phase"],
): { message: string } | null {
	if (currentPhase === "complete" || currentPhase === "failed") {
		return null;
	}

	// Une tâche en pause (rate limit / auth) attend volontairement : un arrêt
	// du processus dans cet état ne doit pas être traité comme un échec dur.
	if (isPausePhase(currentPhase)) {
		return null;
	}

	const message =
		code === 0 || code === null
			? "Le processus backend s'est arrêté avant la fin du pipeline"
			: `Process exited with code ${code}`;

	return { message };
}

/**
 * Type for supported CLI tools
 */
type CliTool = "claude" | "gh" | "glab";

/**
 * Mapping of CLI tools to their environment variable names
 * This ensures type safety - tools cannot be mismatched with env vars.
 */
const CLI_TOOL_ENV_MAP: Readonly<Record<CliTool, string>> = {
	claude: "CLAUDE_CLI_PATH",
	gh: "GITHUB_CLI_PATH",
	glab: "GITLAB_CLI_PATH",
} as const;

function deriveGitBashPath(gitExePath: string): string | null {
	if (!isWindows()) {
		return null;
	}

	try {
		const gitDir = path.dirname(gitExePath); // e.g., D:\...\Git\mingw64\bin
		const gitDirName = path.basename(gitDir).toLowerCase();

		// Find Git installation root
		let gitRoot: string;

		if (gitDirName === "cmd") {
			// .../Git/cmd/git.exe -> .../Git
			gitRoot = path.dirname(gitDir);
		} else if (gitDirName === "bin") {
			// Could be .../Git/bin/git.exe OR .../Git/mingw64/bin/git.exe
			const parent = path.dirname(gitDir);
			const parentName = path.basename(parent).toLowerCase();
			if (parentName === "mingw64" || parentName === "mingw32") {
				// .../Git/mingw64/bin/git.exe -> .../Git
				gitRoot = path.dirname(parent);
			} else {
				// .../Git/bin/git.exe -> .../Git
				gitRoot = parent;
			}
		} else {
			// Unknown structure - try to find 'bin' sibling
			gitRoot = path.dirname(gitDir);
		}

		// Bash.exe is in Git/bin/bash.exe
		const bashPath = path.join(gitRoot, "bin", "bash.exe");

		if (existsSync(bashPath)) {
			appLog.info("[AgentProcess] Derived git-bash path:", bashPath);
			return bashPath;
		}

		// Fallback: check one level up if gitRoot didn't work
		const altBashPath = path.join(path.dirname(gitRoot), "bin", "bash.exe");
		if (existsSync(altBashPath)) {
			appLog.info(
				"[AgentProcess] Found git-bash at alternate path:",
				altBashPath,
			);
			return altBashPath;
		}

		appLog.warn(
			"[AgentProcess] Could not find bash.exe from git path:",
			gitExePath,
		);
		return null;
	} catch (error) {
		appLog.error("[AgentProcess] Error deriving git-bash path:", error);
		return null;
	}
}

/**
 * Process spawning and lifecycle management
 */
export class AgentProcessManager {
	private readonly state: AgentState;
	private readonly events: AgentEvents;
	private readonly emitter: EventEmitter;
	// Python path will be configured by pythonEnvManager after venv is ready
	// Use null to indicate not yet configured - getPythonPath() will use fallback
	private _pythonPath: string | null = null;
	private autoBuildSourcePath: string = "";
	/**
	 * Task → the Claude profile its card or project pins, so that a rate limit
	 * or a failed sign-in in its output is charged to that profile, and the
	 * auto-swap looks for another one than it.
	 */
	private readonly pinnedProfiles = new Map<string, string>();

	constructor(state: AgentState, events: AgentEvents, emitter: EventEmitter) {
		this.state = state;
		this.events = events;
		this.emitter = emitter;
	}

	configure(pythonPath?: string, autoBuildSourcePath?: string): void {
		if (pythonPath) {
			const validation = validatePythonPath(pythonPath);
			if (validation.valid) {
				this._pythonPath = validation.sanitizedPath || pythonPath;
			} else {
				appLog.error(
					`[AgentProcess] Invalid Python path rejected: ${validation.reason}`,
				);
				appLog.error(
					`[AgentProcess] Falling back to getConfiguredPythonPath()`,
				);
				// Don't set _pythonPath - let getPythonPath() use getConfiguredPythonPath() fallback
			}
		}
		if (autoBuildSourcePath) {
			this.autoBuildSourcePath = autoBuildSourcePath;
		}
	}

	/**
	 * Detects and sets CLI tool path in environment variables.
	 * Common issue: CLI tools installed via Homebrew or other non-standard locations
	 * are not in subprocess PATH when app launches from Finder/Dock.
	 *
	 * For 'claude' tool, uses getToolPath() to get the detected path.
	 * The path is prioritized to use ~/.local/bin/claude.exe (native install with latest version).
	 *
	 * @param toolName - Name of the CLI tool (e.g., 'claude', 'gh')
	 * @returns Record with env var set if tool was detected
	 */
	private detectAndSetCliPath(toolName: CliTool): Record<string, string> {
		const env: Record<string, string> = {};
		const envVarName = CLI_TOOL_ENV_MAP[toolName];
		if (!process.env[envVarName]) {
			try {
				// Use standard detection for all tools including claude
				const toolInfo = getToolInfo(toolName);
				if (toolInfo.found && toolInfo.path) {
					env[envVarName] = toolInfo.path;
					appLog.info(
						`[AgentProcess] Setting ${envVarName}:`,
						toolInfo.path,
						`(source: ${toolInfo.source})`,
					);
				}
			} catch (error) {
				appLog.warn(
					`[AgentProcess] Failed to detect ${toolName} CLI path:`,
					error instanceof Error ? error.message : String(error),
				);
			}
		}
		return env;
	}

	private setupProcessEnvironment(
		extraEnv: Record<string, string>,
		taskProviders?: TaskProviderPlan,
	): NodeJS.ProcessEnv {
		// Get best available Claude profile environment (automatically handles rate limits)
		// A Claude account pinned by the card or its project wins (ai-account-pins.ts).
		const profileResult =
			pinnedClaudeProfileEnv(taskProviders) ?? getBestAvailableProfileEnv();
		const profileEnv = profileResult.env;
		// Use getAugmentedEnv() to ensure common tool paths (dotnet, homebrew, etc.)
		// are available even when app is launched from Finder/Dock
		const augmentedEnv = getAugmentedEnv();

		// On Windows, detect and pass git-bash path for Claude Code CLI
		// Electron can detect git via where.exe, but Python subprocess may not have the same PATH
		const gitBashEnv: Record<string, string> = {};
		if (isWindows() && !process.env.CLAUDE_CODE_GIT_BASH_PATH) {
			try {
				const gitInfo = getToolInfo("git");
				if (gitInfo.found && gitInfo.path) {
					const bashPath = deriveGitBashPath(gitInfo.path);
					if (bashPath) {
						gitBashEnv.CLAUDE_CODE_GIT_BASH_PATH = bashPath;
						appLog.info(
							"[AgentProcess] Setting CLAUDE_CODE_GIT_BASH_PATH:",
							bashPath,
						);
					}
				}
			} catch (error) {
				appLog.warn("[AgentProcess] Failed to detect git-bash path:", error);
			}
		}

		// Detect and pass CLI tool paths to Python backend
		const claudeCliEnv = this.detectAndSetCliPath("claude");
		const ghCliEnv = this.detectAndSetCliPath("gh");
		const glabCliEnv = this.detectAndSetCliPath("glab");

		// Get provider credentials (e.g., WINDSURF_API_KEY, SELECTED_LLM_PROVIDER).
		// A Kanban task names its own providers (task-engine.ts): the credentials
		// of each of them, never those of the app's default provider. Any other
		// process keeps the active provider's.
		const providerEnv = taskProviders
			? buildTaskProviderEnv(taskProviders)
			: credentialManager.getEnvironmentVariables();
		appLog.info("[AgentProcess] Provider env vars from CredentialManager:", {
			SELECTED_LLM_PROVIDER: providerEnv.SELECTED_LLM_PROVIDER || "(not set)",
			hasWindsurfApiKey: !!providerEnv.WINDSURF_API_KEY,
			hasWindsurfBaseUrl: !!providerEnv.WINDSURF_BASE_URL,
			activeCredential:
				credentialManager.getActiveCredential()?.provider || "(none)",
			keys: Object.keys(providerEnv),
		});

		// When using a non-Claude provider (e.g., OpenAI, Mistral), clear Claude/Anthropic
		// auth env vars so Claude Code CLI doesn't authenticate to Anthropic and then reject
		// provider-specific model names (e.g., gpt-4o is unknown to Anthropic).
		// A task keeps Claude's auth as soon as one of its phases runs on Claude.
		const nonClaudeProvider = taskProviders
			? !taskProviders.usesClaude &&
				!taskProviders.providers.includes("copilot")
			: providerEnv.SELECTED_LLM_PROVIDER &&
				!["claude", "anthropic"].includes(providerEnv.SELECTED_LLM_PROVIDER) &&
				providerEnv.SELECTED_LLM_PROVIDER !== "copilot"; // copilot uses its own gh CLI auth
		const claudeAuthClearVars: Record<string, undefined> = nonClaudeProvider
			? {
					CLAUDE_CODE_OAUTH_TOKEN: undefined,
					CLAUDE_CONFIG_DIR: undefined,
					ANTHROPIC_API_KEY: undefined,
					ANTHROPIC_AUTH_TOKEN: undefined,
				}
			: {};

		return {
			...augmentedEnv,
			...gitBashEnv,
			...claudeCliEnv,
			...ghCliEnv,
			...glabCliEnv,
			...extraEnv,
			...profileEnv,
			...claudeAuthClearVars,
			...providerEnv,
			// The AI accounts this process runs on, for the spend per account.
			// A pinned account is charged only when the process runs on it.
			...processAccountsEnv(
				profileResult.profileId,
				!nonClaudeProvider,
				servedAccountPins(taskProviders?.accounts),
			),
			PYTHONUNBUFFERED: "1",
			PYTHONIOENCODING: "utf-8",
			PYTHONUTF8: "1",
		} as NodeJS.ProcessEnv;
	}

	private handleProcessFailure(
		taskId: string,
		allOutput: string,
		processType: ProcessType,
	): boolean {
		appLog.info(
			"[AgentProcess] Checking for rate limit in output (last 500 chars):",
			allOutput.slice(-500),
		);

		const rateLimitDetection = detectRateLimit(allOutput, this.pinnedProfiles.get(taskId));
		appLog.info("[AgentProcess] Rate limit detection result:", {
			isRateLimited: rateLimitDetection.isRateLimited,
			resetTime: rateLimitDetection.resetTime,
			limitType: rateLimitDetection.limitType,
			profileId: rateLimitDetection.profileId,
			suggestedProfile: rateLimitDetection.suggestedProfile,
		});

		if (rateLimitDetection.isRateLimited) {
			const wasHandled = this.handleRateLimitWithAutoSwap(
				taskId,
				rateLimitDetection,
				processType,
			);
			if (wasHandled) return true;

			const source = processType === "spec-creation" ? "roadmap" : "task";
			const rateLimitInfo = createSDKRateLimitInfo(source, rateLimitDetection, {
				taskId,
			});
			appLog.info(
				"[AgentProcess] Emitting sdk-rate-limit event (manual):",
				rateLimitInfo,
			);
			this.emitter.emit("sdk-rate-limit", rateLimitInfo);
			return true;
		}
		if (this.handleSpentBalance(taskId, allOutput)) return true;

		return this.handleAuthFailure(taskId, allOutput);
	}

	/**
	 * A spent balance or credit (HTTP 402, "Insufficient Balance") stops the
	 * account like a limit does: off Claude, the task moves to the next
	 * account of the chain when the failover on limits is on.
	 */
	private handleSpentBalance(taskId: string, allOutput: string): boolean {
		if (!detectBillingFailure(allOutput).isBillingFailure) return false;
		const settings = getClaudeProfileManager().getAutoSwitchSettings();
		if (!settings.enabled || !settings.autoSwitchOnRateLimit) return false;
		return this.requestProviderFailover(taskId, "rate_limit", false);
	}

	private handleRateLimitWithAutoSwap(
		taskId: string,
		rateLimitDetection: ReturnType<typeof detectRateLimit>,
		processType: ProcessType,
	): boolean {
		const profileManager = getClaudeProfileManager();
		const autoSwitchSettings = profileManager.getAutoSwitchSettings();

		appLog.info("[AgentProcess] Auto-switch settings:", {
			enabled: autoSwitchSettings.enabled,
			autoSwitchOnRateLimit: autoSwitchSettings.autoSwitchOnRateLimit,
			proactiveSwapEnabled: autoSwitchSettings.proactiveSwapEnabled,
		});

		if (
			!autoSwitchSettings.enabled ||
			!autoSwitchSettings.autoSwitchOnRateLimit
		) {
			appLog.info("[AgentProcess] Auto-switch disabled - showing manual modal");
			return false;
		}
		if (this.requestProviderFailover(taskId, "rate_limit", false)) return true;

		const currentProfileId = rateLimitDetection.profileId;
		let bestProfile = profileManager.getBestAvailableProfile(currentProfileId);

		appLog.info(
			"[AgentProcess] Best available profile:",
			bestProfile
				? {
						id: bestProfile.id,
						name: bestProfile.name,
					}
				: "NONE",
		);

		if (!bestProfile) {
			// No other Claude account: the chain may still name another provider.
			if (this.requestProviderFailover(taskId, "rate_limit", true)) return true;
			// Single account case: let backend handle with intelligent pause
			// Don't show manual modal - backend will pause intelligently and resume when ready
			appLog.info(
				"[AgentProcess] No alternative profile - backend will handle with intelligent pause",
			);
			// Return false to let handleProcessFailure emit sdk-rate-limit event
			// The frontend can then show appropriate UI (e.g., "Paused until X time")
			return false;
		}

		// Try to acquire selection lock to prevent multiple agents switching to the same profile
		const lock = getProfileSelectionLock();
		if (!lock.tryAcquire(bestProfile.id, taskId)) {
			appLog.info(
				"[AgentProcess] Profile locked by another swap, trying next-best:",
				bestProfile.id,
			);
			// The best profile is being selected by another concurrent operation
			// Try to find next-best, excluding both current and locked profiles
			bestProfile = profileManager.getBestAvailableProfile(currentProfileId);
			if (!bestProfile || lock.isLocked(bestProfile.id)) {
				appLog.info("[AgentProcess] No unlocked alternative profile available");
				return false;
			}
			if (!lock.tryAcquire(bestProfile.id, taskId)) {
				appLog.info("[AgentProcess] Second-best also locked, giving up");
				return false;
			}
		}

		appLog.info(
			"[AgentProcess] AUTO-SWAP: Switching from",
			currentProfileId,
			"to",
			bestProfile.id,
		);
		profileManager.setActiveProfile(bestProfile.id);
		lock.release(bestProfile.id);

		const source = processType === "spec-creation" ? "roadmap" : "task";
		const rateLimitInfo = createSDKRateLimitInfo(source, rateLimitDetection, {
			taskId,
		});
		rateLimitInfo.wasAutoSwapped = true;
		rateLimitInfo.swappedToProfile = {
			id: bestProfile.id,
			name: bestProfile.name,
		};
		rateLimitInfo.swapReason = "reactive";

		appLog.info(
			"[AgentProcess] Emitting sdk-rate-limit event (auto-swapped):",
			rateLimitInfo,
		);
		this.emitter.emit("sdk-rate-limit", rateLimitInfo);

		appLog.info(
			"[AgentProcess] Emitting auto-swap-restart-task event for task:",
			taskId,
		);
		this.emitter.emit("auto-swap-restart-task", taskId, bestProfile.id);
		return true;
	}

	/**
	 * Hand the task to the cross-provider failover (main/provider-failover):
	 * always when its phase runs off Claude, and for a Claude task only when
	 * `noClaudeAccountLeft` and the chain names another provider.
	 */
	private requestProviderFailover(
		taskId: string,
		reason: FailoverReason,
		noClaudeAccountLeft: boolean,
	): boolean {
		const provider = taskPhaseProvider(taskId);
		if (!provider) return false;
		const offClaude = !isClaudeProvider(provider);
		if (!offClaude && !(noClaudeAccountLeft && chainHasOtherProvider())) {
			return false;
		}
		appLog.info(`[AgentProcess] Provider failover requested for ${taskId} (${provider})`);
		this.emitter.emit(FAILOVER_REQUEST_EVENT, taskId, reason);
		return true;
	}

	private handleAuthFailure(taskId: string, allOutput: string): boolean {
		appLog.info(
			"[AgentProcess] No rate limit detected - checking for auth failure",
		);

		// FALSE POSITIVE GUARD: If the process output contains multiple phase completion
		// markers, it means the auth was working fine for earlier phases. The failure is
		// likely from something else (rate limit, model issue, validation error, etc.)
		// not an authentication problem. The auth patterns can match AI-generated content
		// that DISCUSSES authentication topics (e.g., in specs about auth features).
		const phaseMarkerCount = (allOutput.match(/__EXEC_PHASE__/g) || []).length;
		if (phaseMarkerCount >= 3) {
			appLog.info(
				"[AgentProcess] Skipping auth failure check: output contains",
				phaseMarkerCount,
				"phase markers — auth was working for earlier phases. Process failure is likely from another cause.",
			);
			return false;
		}

		const authFailureDetection = detectAuthFailure(allOutput, this.pinnedProfiles.get(taskId));

		if (!authFailureDetection.isAuthFailure) {
			appLog.info(
				"[AgentProcess] Process failed but no rate limit or auth failure detected",
			);
			return false;
		}

		appLog.info("[AgentProcess] Auth failure detected:", authFailureDetection);

		// Try auto-swap if enabled
		const wasHandled = this.handleAuthFailureWithAutoSwap(
			taskId,
			authFailureDetection,
		);

		if (!wasHandled) {
			// Fall back to UI notification
			this.emitter.emit("auth-failure", taskId, {
				profileId: authFailureDetection.profileId,
				failureType: authFailureDetection.failureType,
				message: authFailureDetection.message,
				originalError: authFailureDetection.originalError,
			});
		}

		return true;
	}

	/**
	 * The active profile's refresh token is refused for good (invalid_grant):
	 * the same prompt as a 401 in the run (AuthFailureModal, "Go to Settings"),
	 * unless auto-switch on auth failure will move the run to another profile
	 * when that 401 comes.
	 */
	private requestReauthBeforeSpawn(
		taskId: string,
		profileId: string,
		error: string | undefined,
	): void {
		const settings = getClaudeProfileManager().getAutoSwitchSettings();
		if (settings.enabled && settings.autoSwitchOnAuthFailure) return;
		this.emitter.emit("auth-failure", taskId, {
			profileId,
			failureType: "expired",
			message: "The refresh token expired: sign in again from Settings > Accounts.",
			originalError: error,
		});
	}

	/**
	 * Attempt to auto-swap to another profile on authentication failure.
	 * Only works when autoSwitchOnAuthFailure is enabled and an alternative
	 * authenticated profile is available.
	 */
	private handleAuthFailureWithAutoSwap(
		taskId: string,
		authFailureDetection: ReturnType<typeof detectAuthFailure>,
	): boolean {
		const profileManager = getClaudeProfileManager();
		const autoSwitchSettings = profileManager.getAutoSwitchSettings();

		appLog.info("[AgentProcess] Auth failure auto-switch settings:", {
			enabled: autoSwitchSettings.enabled,
			autoSwitchOnAuthFailure: autoSwitchSettings.autoSwitchOnAuthFailure,
		});

		// Check if auto-switch on auth failure is enabled
		if (
			!autoSwitchSettings.enabled ||
			!autoSwitchSettings.autoSwitchOnAuthFailure
		) {
			appLog.info(
				"[AgentProcess] Auth failure auto-switch disabled - falling back to UI",
			);
			return false;
		}
		if (this.requestProviderFailover(taskId, "auth_failure", false)) return true;

		const currentProfileId = authFailureDetection.profileId;
		const bestProfile =
			profileManager.getBestAvailableProfile(currentProfileId);

		appLog.info(
			"[AgentProcess] Best available profile for auth failure swap:",
			bestProfile
				? {
						id: bestProfile.id,
						name: bestProfile.name,
						isAuthenticated: bestProfile.isAuthenticated,
					}
				: "NONE",
		);

		// Verify the best profile is actually authenticated
		if (!bestProfile?.isAuthenticated) {
			if (this.requestProviderFailover(taskId, "auth_failure", true)) return true;
			appLog.info(
				"[AgentProcess] No authenticated alternative profile - falling back to UI",
			);
			return false;
		}

		appLog.info(
			"[AgentProcess] AUTH-FAILURE AUTO-SWAP:",
			currentProfileId,
			"->",
			bestProfile.id,
		);
		profileManager.setActiveProfile(bestProfile.id);

		// Emit auth-failure event with swap metadata for UI notification
		this.emitter.emit("auth-failure", taskId, {
			profileId: authFailureDetection.profileId,
			failureType: authFailureDetection.failureType,
			message: authFailureDetection.message,
			originalError: authFailureDetection.originalError,
			wasAutoSwapped: true,
			swappedToProfile: { id: bestProfile.id, name: bestProfile.name },
		});

		// Reuse existing restart event
		appLog.info(
			"[AgentProcess] Emitting auto-swap-restart-task event for auth failure:",
			taskId,
		);
		this.emitter.emit("auto-swap-restart-task", taskId, bestProfile.id);
		return true;
	}

	/**
	 * Get the configured Python path.
	 * Returns explicitly configured path, or falls back to getConfiguredPythonPath()
	 * which uses the venv Python if ready.
	 */
	getPythonPath(): string {
		// If explicitly configured (by pythonEnvManager), use that
		if (this._pythonPath) {
			return this._pythonPath;
		}
		// Otherwise use the global configured path (venv if ready, else bundled/system)
		return getConfiguredPythonPath();
	}

	/**
	 * Get the auto-claude source path (detects automatically if not configured)
	 */
	getAutoBuildSourcePath(): string | null {
		// Use runners/spec_runner.py as the validation marker - this is the file actually needed
		const validatePath = (p: string): boolean => {
			return (
				existsSync(p) && existsSync(path.join(p, "runners", "spec_runner.py"))
			);
		};

		// If manually configured AND valid, use that
		if (this.autoBuildSourcePath && validatePath(this.autoBuildSourcePath)) {
			return this.autoBuildSourcePath;
		}

		// Auto-detect from app location (configured path was invalid or not set)
		const possiblePaths = [
			// Packaged app: backend is in extraResources (process.resourcesPath/backend)
			...(app.isPackaged ? [path.join(process.resourcesPath, "backend")] : []),
			// Dev mode: from dist/main -> ../../backend (apps/frontend/out/main -> apps/backend)
			path.resolve(import.meta.dirname, "..", "..", "..", "backend"),
			// Alternative: from app root -> apps/backend
			path.resolve(app.getAppPath(), "..", "backend"),
			// If running from repo root with apps structure
			path.resolve(process.cwd(), "apps", "backend"),
		];

		for (const p of possiblePaths) {
			if (validatePath(p)) {
				return p;
			}
		}
		return null;
	}

	/**
	 * Ensure Python environment is ready before spawning processes.
	 * This is a shared method used by AgentManager and AgentQueueManager
	 * to prevent race conditions where tasks start before venv initialization completes.
	 *
	 * @param context - Context identifier for logging (e.g., 'AgentManager', 'AgentQueue')
	 * @returns Object with ready status and optional error message
	 */
	async ensurePythonEnvReady(
		context: string,
	): Promise<{ ready: boolean; error?: string }> {
		if (pythonEnvManager.isEnvReady()) {
			return { ready: true };
		}

		appLog.info(
			`[${context}] Python environment not ready, waiting for initialization...`,
		);

		const autoBuildSource = this.getAutoBuildSourcePath();
		if (!autoBuildSource) {
			const error = "auto-build source not found";
			appLog.error(`[${context}] Cannot initialize Python - ${error}`);
			return { ready: false, error };
		}

		const status = await pythonEnvManager.initialize(autoBuildSource);
		if (!status.ready) {
			appLog.error(
				`[${context}] Python environment initialization failed:`,
				status.error,
			);
			return { ready: false, error: status.error || "initialization failed" };
		}

		appLog.info(`[${context}] Python environment now ready`);
		return { ready: true };
	}

	/**
	 * Get project-specific environment variables based on project settings
	 */
	private getProjectEnvVars(projectPath: string): Record<string, string> {
		const env: Record<string, string> = {};

		// Find project by path
		const projects = projectStore.getProjects();
		const project = projects.find((p) => p.path === projectPath);

		if (project?.settings) {
			// CLAUDE.md integration (enabled by default). Sent either way: the
			// backend reads an absent variable as on, so "off" must be said.
			env.USE_CLAUDE_MD =
				project.settings.useClaudeMd !== false ? "true" : "false";

			// Strict TDD (Red-Green-Refactor) mode (opt-in)
			if (project.settings.tddMode) {
				env.TDD_MODE = "true";
			}

			// Verification loop (on by default): the project can turn it off;
			// a card's own choice (WORKPILOT_VERIFY_LOOP) still wins.
			if (project.settings.verifyLoop === false) {
				env.VERIFY_ENABLED = "false";
			}

			// The cross review's second engine (off when absent). The backend
			// refuses one equal to the build's provider (`cross_review/`).
			Object.assign(env, crossReviewEnv(project.settings.crossReview));

			// Integration tests before code, for an ASP.NET Core API (off when absent).
			Object.assign(env, specByExampleEnv(project.settings.specByExample));

			// The ceilings a task's plan is split against (on when absent).
			Object.assign(env, autoSplitEnv(project.settings.autoSplit));
		}

		// Where the full suite of a QA review runs, and whether the app follows
		// the project's CI after the build (`suite-placement/`).
		if (project) {
			Object.assign(
				env,
				suitePlacementEnv(project.settings, ciRouteAvailable(project.id)),
			);
		}

		return env;
	}

	/**
	 * Load environment variables from project's .workpilot/.env file
	 * This contains frontend-configured settings (integrations, MCP toggles).
	 * Its tokens are stored encrypted: this is where they become plaintext
	 * again, in the subprocess environment, never on disk.
	 */
	private loadProjectEnv(projectPath: string): Record<string, string> {
		// Find project by path to get autoBuildPath
		const projects = projectStore.getProjects();
		const project = projects.find((p) => p.path === projectPath);

		if (!project?.autoBuildPath) {
			return {};
		}

		// Skip empty values to prevent overriding valid values from other sources
		return Object.fromEntries(
			Object.entries(withJiraMcpAccount(readProjectForgeEnv(project))).filter(([, value]) => value),
		);
	}

	/**
	 * Load environment variables from the backend's .env, plus the copy the UI
	 * saves when packaged, secrets decrypted (../source-env.ts)
	 */
	loadAutoBuildEnv(): Record<string, string> {
		const autoBuildSource = this.getAutoBuildSourcePath();
		if (!autoBuildSource) {
			return {};
		}

		return loadBackendEnv(autoBuildSource);
	}

	/**
	 * Spawn a Python process for task execution
	 */
	async spawnProcess(
		taskId: string,
		cwd: string,
		args: string[],
		extraEnv: Record<string, string> = {},
		processType: ProcessType = "task-execution",
		projectId?: string,
		taskProviders?: TaskProviderPlan,
	): Promise<void> {
		const isSpecRunner = processType === "spec-creation";
		this.killProcess(taskId);

		const spawnId = this.state.generateSpawnId();

		// IMPORTANT: Add to tracking IMMEDIATELY, before async operations.
		// This ensures getRunningTasks() returns the task right away, preventing
		// flaky tests on slower Windows CI where async setup may take longer than
		// vi.waitFor timeout (ACS-392).
		this.state.addProcess(taskId, {
			taskId,
			process: null, // Will be set after spawn() call completes below
			startedAt: new Date(),
			spawnId,
		});

		// Skip Claude OAuth token refresh when a non-Claude provider is active.
		// For providers like Windsurf, the backend handles its own authentication
		// (SSO token from state.vscdb or API key) and doesn't need Claude OAuth tokens.
		// Use getEnvironmentVariables() as the source of truth since it handles all
		// fallback paths (activeCredential, globalWindsurfApiKey in settings, etc.)
		//
		// A Kanban task answers from its own engine: the refresh is skipped only
		// when none of its phases runs on Claude.
		const providerCheckRaw = taskProviders
			? buildTaskProviderEnv(taskProviders)
			: credentialManager.getEnvironmentVariables();
		// If Claude Code OAuth is active (agentConfigDir set) and windsurf is being injected
		// only via the globalWindsurfApiKey fallback (no explicit windsurf activeCredential),
		// treat it as a Claude provider so OAuth token refresh still happens.
		const isWindsurfViaFallback =
			!taskProviders &&
			providerCheckRaw.SELECTED_LLM_PROVIDER === "windsurf" &&
			credentialManager.getActiveCredential()?.provider !== "windsurf";
		const providerCheck = isWindsurfViaFallback ? {} : providerCheckRaw;
		const selectedLlmProvider =
			providerCheck.SELECTED_LLM_PROVIDER?.toLowerCase();
		const isNonClaudeProvider = taskProviders
			? !taskProviders.usesClaude
			: selectedLlmProvider &&
				!["anthropic", "claude"].includes(selectedLlmProvider);

		if (isNonClaudeProvider) {
			appLog.info(
				"[AgentProcess] Skipping Claude OAuth token refresh — active provider is:",
				selectedLlmProvider,
			);
		} else {
			// CRITICAL: Force-refresh OAuth token BEFORE reading credentials for env setup.
			//
			// Why forceRefresh: true?
			// A token can be revoked on Anthropic's side while its local expiresAt timestamp
			// still says it's valid. This happens when:
			// - The UsageMonitor previously refreshed the token mid-run (Bug #8, now fixed)
			// - The user authenticated from another device/session
			// - Any other process called the refresh endpoint
			//
			// By force-refreshing, we exchange the refresh_token for a guaranteed-fresh access_token
			// BEFORE the agent process starts. This eliminates the "revoked but not expired" gap.
			//
			// If the refresh_token is also revoked (invalid_grant), the error code is propagated
			// and the UI should prompt re-authentication.
			try {
				const profileManager = getClaudeProfileManager();
				const activeProfile = pinnedClaudeProfile(taskProviders) ?? profileManager.getActiveProfile();
				if (activeProfile?.configDir) {
					const tokenResult = await ensureValidToken(
						activeProfile.configDir,
						undefined,
						{ forceRefresh: true },
					);
					if (tokenResult.wasRefreshed) {
						// Clear credential cache so getProfileEnv() reads the fresh token, not a stale cached one
						clearKeychainCache(activeProfile.configDir);
						appLog.warn(
							"[AgentProcess] Force-refreshed OAuth token before agent spawn for profile:",
							activeProfile.name,
							"| new fingerprint:",
							tokenResult.token
								? `${tokenResult.token.slice(0, 8)}...${tokenResult.token.slice(-4)}`
								: "(none)",
						);
					} else if (
						tokenResult.errorCode === "invalid_grant" ||
						tokenResult.errorCode === "invalid_client"
					) {
						// Permanent error — the refresh_token is also revoked. User must re-authenticate.
						appLog.error(
							"[AgentProcess] PERMANENT TOKEN ERROR:",
							tokenResult.error,
							"- the refresh token is revoked. User must re-authenticate from the Accounts page.",
						);
						// Still proceed (another profile or an API key may serve the run),
						// but ask for the sign-in now: the prompt used to wait for the run's
						// 401, and never came when its output matched no auth pattern.
						this.requestReauthBeforeSpawn(
							taskId,
							activeProfile.id,
							tokenResult.error,
						);
					} else if (tokenResult.error) {
						appLog.warn(
							"[AgentProcess] Token refresh warning:",
							tokenResult.error,
							"- proceeding with existing credentials",
						);
					}
				}
			} catch (error) {
				// Non-fatal: if refresh fails, we still try with the existing token.
				// The backend may succeed if it has its own refresh mechanism, or the error
				// will be caught and reported as a 401 by the normal error handling flow.
				appLog.warn(
					"[AgentProcess] Pre-spawn token refresh failed (non-fatal):",
					error instanceof Error ? error.message : String(error),
				);
			}
		}

		const env = this.setupProcessEnvironment(extraEnv, taskProviders);

		// CRITICAL: Mark this profile's token as "in use" by an agent process.
		// While marked, the UsageMonitor's ensureValidToken() will SKIP refresh for this
		// configDir, preventing token revocation that would cause 401 in the subprocess.
		const profileManager = getClaudeProfileManager();
		const pinnedProfile = pinnedClaudeProfile(taskProviders);
		if (pinnedProfile) this.pinnedProfiles.set(taskId, pinnedProfile.id);
		else this.pinnedProfiles.delete(taskId);
		const agentConfigDir = (pinnedProfile ?? profileManager.getActiveProfile())?.configDir;
		if (agentConfigDir) {
			markAgentRunning(agentConfigDir);
			appLog.info(
				"[AgentProcess] Marked profile token as in-use for agent:",
				agentConfigDir,
			);
		}

		// Get Python environment (PYTHONPATH for bundled packages, etc.)
		const pythonEnv = pythonEnvManager.getPythonEnv();

		// Get active API profile environment variables
		// BUG FIX #11: Only load API profile env when NOT using OAuth authentication.
		// When the active Claude profile has OAuth credentials (agentConfigDir is set),
		// any active API profile in profiles.json would inject ANTHROPIC_BASE_URL
		// (e.g., https://api.anthropic.com) which forces the CLI to use an endpoint
		// that doesn't support OAuth bearer tokens, causing 401 errors.
		let apiProfileEnv: Record<string, string> = {};
		if (!agentConfigDir) {
			try {
				apiProfileEnv = await getAPIProfileEnv();
			} catch (error) {
				appLog.error("[Agent Process] Failed to get API profile env:", error);
				// Continue with empty profile env (falls back to OAuth mode)
			}
		}

		// Get OAuth mode clearing vars (clears stale ANTHROPIC_* vars when in OAuth mode)
		const oauthModeClearVars = getOAuthModeClearVars(apiProfileEnv);

		// Get provider-specific env vars (WINDSURF_API_KEY, SELECTED_LLM_PROVIDER, etc.)
		// Skip windsurf fallback env when Claude Code OAuth is active without an explicit windsurf credential.
		const providerSpecificEnv = isWindsurfViaFallback ? {} : providerCheckRaw;

		// Parse Python commandto handle space-separated commands like "py -3"
		const [pythonCommand, pythonBaseArgs] = parsePythonCommand(
			this.getPythonPath(),
		);
		// biome-ignore lint/suspicious/noImplicitAnyLet: type inferred from assignment
		let childProcess;
		try {
			childProcess = spawn(pythonCommand, [...pythonBaseArgs, ...args], {
				cwd,
				env: buildJevEnvironment(
					{
						...env, // Already includes process.env, extraEnv, profileEnv, PYTHONUNBUFFERED, PYTHONUTF8
						...pythonEnv, // Include Python environment (PYTHONPATH for bundled packages)
						...oauthModeClearVars, // Clear stale ANTHROPIC_* vars when in OAuth mode
						...apiProfileEnv, // Include active API profile config (highest priority for ANTHROPIC_* vars)
						...providerSpecificEnv, // Include provider credentials (WINDSURF_API_KEY, SELECTED_LLM_PROVIDER)
						...PERMISSION_CHANNEL_ENV, // An ACP agent's questions go to the card; answers come back on stdin
						...agentSafetyEnv(), // Settings, Sandbox and Anomaly detection (agents/safety_watch.py)
						...codeModeEnv(), // Settings, Code mode (apps/backend/code_mode)
					},
					processType === "task-execution" ? "feature-build" : undefined,
				),
			});
		} catch (err) {
			// spawn() failed synchronously (e.g., command not found, permission denied)
			// Clean up tracking entry and propagate error
			this.state.deleteProcess(taskId);
			this.emitter.emit(
				"error",
				taskId,
				err instanceof Error ? err.message : String(err),
				projectId,
			);
			throw err;
		}

		// Update the tracked process with the actual spawned ChildProcess
		this.state.updateProcess(taskId, { process: childProcess });

		// Check if this spawn was killed during async setup (before spawn() completed).
		// If so, terminate the newly created process immediately to prevent orphaned processes.
		// Note: wasSpawnKilled() is checked AFTER updateProcess() because killProcess()
		// marks the spawn as killed before deleting the tracking entry.
		//
		// CRITICAL: The `?? spawnId` fallback is essential here because if killProcess()
		// was called during the async setup window, the taskId entry may have been deleted
		// from the process map. In that case, getProcess(taskId) returns undefined, so we
		// fall back to the local spawnId variable to check if this specific spawn was killed.
		const currentSpawnId = this.state.getProcess(taskId)?.spawnId ?? spawnId;
		if (this.state.wasSpawnKilled(currentSpawnId)) {
			appLog.info(
				`[AgentProcess] Task ${taskId} was killed during spawn setup. Terminating newly created process.`,
			);
			killProcessGracefully(childProcess, {
				debugPrefix: "[AgentProcess]",
				debug:
					process.env.DEBUG === "true" ||
					process.env.NODE_ENV === "development",
			});
			this.state.deleteProcess(taskId);
			this.state.clearKilledSpawn(currentSpawnId);
			return; // Do not proceed with this spawn
		}

		let currentPhase: ExecutionProgressData["phase"] = "planning";
		let phaseProgress = 0;
		let currentSubtask: string | undefined;
		let lastMessage: string | undefined;
		let allOutput = "";
		let stdoutBuffer = "";
		let stderrBuffer = "";
		let sequenceNumber = 0;
		// Suppress repetitive "Error in hook callback hook_0: Stream closed" noise.
		// These come from Claude Code CLI's internal skill-improvement hook firing on an
		// already-closed IPC stream. They are harmless but pollute agent logs every ~5s.
		let hookErrorSuppressionLines = 0;
		// FIX (ACS-203): Track completed phases to prevent phase overlaps
		// When a phase completes, it's added to this array before transitioning to the next phase
		const completedPhases: CompletablePhase[] = [];

		this.emitter.emit(
			"execution-progress",
			taskId,
			{
				phase: currentPhase,
				phaseProgress: 0,
				overallProgress: this.events.calculateOverallProgress(currentPhase, 0),
				message: isSpecRunner
					? "Starting spec creation..."
					: "Starting build process...",
				sequenceNumber: ++sequenceNumber,
				completedPhases: [...completedPhases],
			},
			projectId,
		);

		const isDebug = ["true", "1", "yes", "on"].includes(
			process.env.DEBUG?.toLowerCase() ?? "",
		);

		const processLog = (line: string) => {
			allOutput = (allOutput + line).slice(-10000);

			const hasMarker = line.includes("__EXEC_PHASE__");
			if (isDebug && hasMarker) {
				appLog.debug(
					`[PhaseDebug:${taskId}] Found marker in line: "${line.substring(0, 200)}"`,
				);
			}

			// Log all task event markers for debugging
			if (line.includes("__TASK_EVENT__")) {
				appLog.debug(
					`[AgentProcess:${taskId}] Found __TASK_EVENT__ marker in line:`,
					line.substring(0, 300),
				);
			}

			const taskEvent = parseTaskEvent(line);
			if (taskEvent) {
				appLog.debug(
					`[AgentProcess:${taskId}] Parsed task event:`,
					taskEvent.type,
					taskEvent,
				);
				this.emitter.emit("task-event", taskId, taskEvent, projectId);
				// Same event, second consumer: the hooks bus, which can turn it
				// into a spec, an agent run or a pipeline. Fire-and-forget —
				// see hook-bridge.ts.
				forwardTaskEventToHooks(taskEvent, projectId);
			}

			const phaseUpdate = this.events.parseExecutionPhase(
				line,
				currentPhase,
				isSpecRunner,
			);

			if (isDebug && hasMarker) {
				appLog.debug(`[PhaseDebug:${taskId}] Parse result:`, phaseUpdate);
			}

			if (phaseUpdate) {
				const phaseChanged = phaseUpdate.phase !== currentPhase;

				if (isDebug) {
					appLog.debug(
						`[PhaseDebug:${taskId}] Phase update: ${currentPhase} -> ${phaseUpdate.phase} (changed: ${phaseChanged})`,
					);
				}

				// FIX (ACS-203): Manage completedPhases when phases transition
				// When leaving a non-terminal phase (not complete/failed), add it to completedPhases
				if (
					phaseChanged &&
					currentPhase !== "idle" &&
					currentPhase !== phaseUpdate.phase
				) {
					// Type guard to narrow currentPhase to CompletablePhase
					const isCompletablePhase = (
						phase: ExecutionProgressData["phase"],
					): phase is CompletablePhase => {
						return ["planning", "coding", "qa_review", "qa_fixing"].includes(
							phase,
						);
					};
					if (
						isCompletablePhase(currentPhase) &&
						!completedPhases.includes(currentPhase)
					) {
						completedPhases.push(currentPhase);
						if (isDebug) {
							appLog.debug(
								`[PhaseDebug:${taskId}] Marked phase as completed:`,
								{ phase: currentPhase, completedPhases },
							);
						}
					}
				}

				currentPhase = phaseUpdate.phase;

				if (phaseUpdate.currentSubtask) {
					currentSubtask = phaseUpdate.currentSubtask;
				}
				if (phaseUpdate.message) {
					lastMessage = phaseUpdate.message;
				}

				if (phaseChanged) {
					phaseProgress = 10;
				} else {
					phaseProgress = Math.min(90, phaseProgress + 5);
				}

				const overallProgress = this.events.calculateOverallProgress(
					currentPhase,
					phaseProgress,
				);

				if (isDebug) {
					appLog.debug(`[PhaseDebug:${taskId}] Emitting execution-progress:`, {
						phase: currentPhase,
						phaseProgress,
						overallProgress,
						completedPhases,
					});
				}

				this.emitter.emit(
					"execution-progress",
					taskId,
					{
						phase: currentPhase,
						phaseProgress,
						overallProgress,
						currentSubtask,
						message: lastMessage,
						sequenceNumber: ++sequenceNumber,
						completedPhases: [...completedPhases],
					},
					projectId,
				);
			}
		};

		const processLine = (rawLine: string): void => {
			// Strip the terminal colouring the backend writes for a TTY, once, at
			// the boundary where raw output becomes a line. The log view is a DOM
			// node, not a terminal: an unstripped `\x1b[1m` renders as an invisible
			// control character followed by a literal "[1m", which is what users
			// were reading in the task logs.
			//
			// The same stripped string feeds the parsers below. The protocol
			// markers carry no colour so nothing changes for them, and the
			// fallback text matching stops having to see through escape codes —
			// a coloured line that should have matched previously did not.
			const line = stripAnsiCodes(rawLine);

			// Detect the start of a hook_0 Stream-closed error block and suppress it.
			// Pattern: "Error in hook callback hook_0:" kicks off a multi-line Bun
			// error dump (source snippet + "error: Stream closed" + stack frames).
			if (line.includes("Error in hook callback hook_0:")) {
				hookErrorSuppressionLines = 8; // suppress this line + up to 7 follow-up Bun error lines
			}
			if (hookErrorSuppressionLines > 0) {
				hookErrorSuppressionLines--;
				return;
			}
			this.emitter.emit("log", taskId, `${line}\n`, projectId);
			processLog(line);
			if (isDebug) {
				appLog.debug(`[Agent:${taskId}] ${line}`);
			}
		};

		const processBufferedOutput = (buffer: string, newData: string): string => {
			if (isDebug && newData.includes("__EXEC_PHASE__")) {
				appLog.debug(
					`[PhaseDebug:${taskId}] Raw chunk with marker (${newData.length} bytes): "${newData.substring(0, 300)}"`,
				);
				appLog.debug(
					`[PhaseDebug:${taskId}] Current buffer before append (${buffer.length} bytes): "${buffer.substring(0, 100)}"`,
				);
			}

			buffer += newData;
			const lines = buffer.split("\n");
			const remaining = lines.pop() || "";

			if (isDebug && newData.includes("__EXEC_PHASE__")) {
				appLog.debug(
					`[PhaseDebug:${taskId}] Split into ${lines.length} complete lines, remaining buffer: "${remaining.substring(0, 100)}"`,
				);
			}

			for (const line of lines) {
				if (line.trim()) {
					processLine(line);
				}
			}

			return remaining;
		};

		childProcess.stdout?.on("data", (data: Buffer) => {
			stdoutBuffer = processBufferedOutput(
				stdoutBuffer,
				data.toString("utf-8"),
			);
		});

		childProcess.stderr?.on("data", (data: Buffer) => {
			stderrBuffer = processBufferedOutput(
				stderrBuffer,
				data.toString("utf-8"),
			);
		});

		childProcess.on("exit", (code: number | null) => {
			// CRITICAL: Unmark this profile's token as "in use" so the UsageMonitor
			// can resume normal token refresh operations for this profile.
			if (agentConfigDir) {
				markAgentStopped(agentConfigDir);
				appLog.info(
					"[AgentProcess] Unmarked profile token after agent exit:",
					agentConfigDir,
				);
			}

			// Same treatment for the unterminated tail flushed at exit — it is the
			// last thing shown for a crashed run, so it is the line most worth
			// being readable.
			if (stdoutBuffer.trim()) {
				const tail = stripAnsiCodes(stdoutBuffer);
				this.emitter.emit("log", taskId, `${tail}\n`, projectId);
				processLog(tail);
			}
			if (stderrBuffer.trim()) {
				const tail = stripAnsiCodes(stderrBuffer);
				this.emitter.emit("log", taskId, `${tail}\n`, projectId);
				processLog(tail);
			}

			this.state.deleteProcess(taskId);

			if (this.state.wasSpawnKilled(spawnId)) {
				this.state.clearKilledSpawn(spawnId);
				return;
			}

			if (code !== 0) {
				appLog.info(
					"[AgentProcess] Process failed with code:",
					code,
					"for task:",
					taskId,
				);
				const wasHandled = this.handleProcessFailure(
					taskId,
					allOutput,
					processType,
				);
				if (wasHandled) {
					this.emitter.emit("exit", taskId, code, processType, projectId);
					return;
				}
			}

			// Si le backend s'est arrêté sans atteindre une phase terminale
			// (y compris avec le code 0), on émet une phase `failed` afin que
			// la tâche ne reste pas figée sur une phase « active » côté UI.
			const exitFailure = resolveExitFailure(code, currentPhase);
			if (exitFailure) {
				this.emitter.emit(
					"execution-progress",
					taskId,
					{
						phase: "failed",
						phaseProgress: 0,
						overallProgress: this.events.calculateOverallProgress(
							currentPhase,
							phaseProgress,
						),
						message: exitFailure.message,
						sequenceNumber: ++sequenceNumber,
						completedPhases: [...completedPhases],
					},
					projectId,
				);
			}

			this.emitter.emit("exit", taskId, code, processType, projectId);
		});

		// Handle process error
		childProcess.on("error", (err: Error) => {
			appLog.error("[AgentProcess] Process error:", err.message);
			this.state.deleteProcess(taskId);

			this.emitter.emit(
				"execution-progress",
				taskId,
				{
					phase: "failed",
					phaseProgress: 0,
					overallProgress: 0,
					message: `Error: ${err.message}`,
					sequenceNumber: ++sequenceNumber,
					completedPhases: [...completedPhases],
				},
				projectId,
			);

			this.emitter.emit("error", taskId, err.message, projectId);
		});
	}

	/**
	 * Kill a specific task's process
	 */
	killProcess(taskId: string): boolean {
		const agentProcess = this.state.getProcess(taskId);
		if (!agentProcess) return false;

		// Mark this specific spawn as killed so its exit handler knows to ignore
		this.state.markSpawnAsKilled(agentProcess.spawnId);

		// If process hasn't been spawned yet (still in async setup phase, before spawn() returns),
		// just remove from tracking. The spawn() call will still complete, but the spawned process
		// will be terminated by the post-spawn wasSpawnKilled() check (see spawnProcess() after updateProcess).
		if (!agentProcess.process) {
			this.state.deleteProcess(taskId);
			return true;
		}

		// Use shared platform-aware kill utility
		killProcessGracefully(agentProcess.process, {
			debugPrefix: "[AgentProcess]",
			debug:
				process.env.DEBUG === "true" || process.env.NODE_ENV === "development",
		});

		this.state.deleteProcess(taskId);
		return true;
	}

	/**
	 * Kill all running processes and wait for them to exit
	 */
	async killAllProcesses(): Promise<void> {
		const KILL_TIMEOUT_MS = 10000; // 10 seconds max wait

		const killPromises = this.state.getRunningTaskIds().map((taskId) => {
			return new Promise<void>((resolve) => {
				const agentProcess = this.state.getProcess(taskId);

				if (!agentProcess) {
					resolve();
					return;
				}

				// If process hasn't been spawned yet (still in async setup phase before spawn() returns),
				// just resolve immediately. The spawn() call will still complete, but the spawned process
				// will be terminated by the post-spawn wasSpawnKilled() check (see spawnProcess() after updateProcess).
				if (!agentProcess.process) {
					this.killProcess(taskId);
					resolve();
					return;
				}

				// Set up timeout to not block forever
				const timeoutId = setTimeout(() => {
					resolve();
				}, KILL_TIMEOUT_MS);

				// Listen for exit event if the process supports it
				// (process.once is available on real ChildProcess objects, but may not be in test mocks)
				if (typeof agentProcess.process.once === "function") {
					agentProcess.process.once("exit", () => {
						clearTimeout(timeoutId);
						resolve();
					});
				}

				// Kill the process
				this.killProcess(taskId);
			});
		});

		await Promise.all(killPromises);
	}

	/**
	 * Get combined environment variables for a project
	 *
	 * Priority (later sources override earlier):
	 * 1. Backend source .env (apps/backend/.env) - CLI defaults
	 * 2. Project's .workpilot/.env - Frontend-configured settings (integrations)
	 * 3. Project settings (useClaudeMd) - Runtime overrides
	 */
	getCombinedEnv(projectPath: string): Record<string, string> {
		const autoBuildEnv = this.loadAutoBuildEnv();
		const projectFileEnv = this.loadProjectEnv(projectPath);
		const projectSettingsEnv = this.getProjectEnvVars(projectPath);

		// Priority: backend .env -> project .env -> project settings
		// Later sources override earlier ones
		return {
			...autoBuildEnv,
			...projectFileEnv,
			...projectSettingsEnv,
		};
	}
}
