/**
 * Claude Code CLI Handlers
 * IPC handlers for Claude Code CLI version checking and installation.
 * Provides functionality to:
 * - Check installed vs latest version
 * - Open terminal with installation command
 */

import { debugLog } from "../../shared/utils/debug-logger";
import { execFile, spawn } from "node:child_process";
import { existsSync, promises as fsPromises, readFileSync } from "node:fs";
import { mkdir, rename, unlink } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { ipcMain } from "electron";
import semver from "semver";
import { DEFAULT_APP_SETTINGS, IPC_CHANNELS } from "../../shared/constants";
import type { IPCResult } from "../../shared/types";
import type {
	ClaudeCodeVersionInfo,
	ClaudeInstallationInfo,
	ClaudeInstallationList,
} from "../../shared/types/cli";
import {
	clearKeychainCache,
	getCredentialsFromKeychain,
	updateProfileSubscriptionMetadata,
} from "../claude-profile/credential-utils";
import { getUsageMonitor } from "../claude-profile/usage-monitor";
import { getClaudeProfileManager } from "../claude-profile-manager";
import {
	clearToolCache,
	updateToolConfig,
	type ExecFileAsyncOptionsWithVerbatim,
	getClaudeDetectionPaths,
	getToolInfo,
	sortNvmVersionDirs,
} from "../cli-tool-manager";
import { isLinux, isMacOS, isWindows } from "../platform";
import { readSettingsFile, writeSettingsFile } from "../settings-utils";
import { coalesceInFlight } from "../utils/coalesce-in-flight";
import {
	createLatestVersionSource,
	fetchJsonWithRetry,
	npmVersionOf,
} from "../utils/latest-version-source";
import { isValidConfigDir } from "../utils/config-path-validator";
import { isSecurePath } from "../utils/windows-paths";
import { openTerminalWithCommand } from "./open-terminal-command";

const execFileAsync = promisify(execFile);

const CLAUDE_CODE_NPM = "https://registry.npmjs.org/@anthropic-ai/claude-code";

// Latest version and version list on the npm registry (avoid hammering it)
const claudeLatest = createLatestVersionSource({
	label: "[Claude Code]",
	what: "the latest version on npm",
	ttlMs: 24 * 60 * 60 * 1000,
	load: async () =>
		npmVersionOf(
			await fetchJsonWithRetry(`${CLAUDE_CODE_NPM}/latest`, {
				"User-Agent": "Claude-Code-App/1.0",
			}),
		),
});

// The version picker is opened on purpose: a failure is retried on the next ask.
const claudeVersionList = createLatestVersionSource({
	label: "[Claude Code]",
	what: "the available versions on npm",
	ttlMs: 60 * 60 * 1000,
	failureBackoffMs: 0,
	load: async () => {
		const data = (await fetchJsonWithRetry(CLAUDE_CODE_NPM, {}, 15000)) as {
			versions?: Record<string, unknown>;
		};
		// Newest first, 20 at most
		const versions = Object.keys(data?.versions ?? {})
			.filter((v) => semver.valid(v))
			.sort((a, b) => semver.rcompare(a, b))
			.slice(0, 20);
		if (versions.length === 0) {
			throw new TypeError("no valid version in the npm registry answer");
		}
		return versions;
	},
});

/**

 * Validate a Claude CLI path and get its version

 * @param cliPath - Path to the Claude CLI executable

 * @returns Tuple of [isValid, version or null]

 */

async function validateClaudeCliAsync(
	cliPath: string,
): Promise<[boolean, string | null]> {
	try {
		// Security validation: reject paths with shell metacharacters or directory traversal

		if (isWindows() && !isSecurePath(cliPath)) {
			throw new Error(`Claude CLI path failed security validation: ${cliPath}`);
		}

		// Augment PATH with the CLI directory for proper resolution

		const cliDir = path.dirname(cliPath);

		const env = {
			...process.env,

			PATH: cliDir
				? `${cliDir}${path.delimiter}${process.env.PATH || ""}`
				: process.env.PATH,
		};

		let stdout: string;

		// For Windows .cmd/.bat files, use cmd.exe with proper quoting

		// /d = disable AutoRun registry commands

		// /s = strip first and last quotes, preserving inner quotes

		// /c = run command then terminate

		if (isWindows() && /\.(cmd|bat)$/i.test(cliPath)) {
			// Get cmd.exe path from environment or use default

			const cmdExe =
				process.env.ComSpec ||
				path.join(
					process.env.SystemRoot || "C:\\Windows",
					"System32",
					"cmd.exe",
				);

			// Use double-quoted command line for paths with spaces

			const cmdLine = `""${cliPath}" --version"`;

			const execOptions: ExecFileAsyncOptionsWithVerbatim = {
				encoding: "utf-8",

				timeout: 5000,

				windowsHide: true,

				windowsVerbatimArguments: true,

				env,
			};

			const result = await execFileAsync(
				cmdExe,
				["/d", "/s", "/c", cmdLine],
				execOptions,
			);

			stdout = result.stdout;
		} else {
			// For .exe files, try direct execution first

			try {
				const result = await execFileAsync(cliPath, ["--version"], {
					encoding: "utf-8",

					timeout: 5000,

					windowsHide: true,

					env,
				});

				stdout = result.stdout;
			} catch (directError) {
				// Fallback: on Windows, some executables (e.g., WinGet portable packages)

				// may fail with direct execution in Electron. Retry via cmd.exe.

				if (isWindows() && isSecurePath(cliPath)) {
					console.warn(
						"[Claude Code] Direct exec failed, retrying via cmd.exe:",
						directError instanceof Error
							? directError.message
							: String(directError),
					);

					const cmdExeFallback =
						process.env.ComSpec ||
						path.join(
							process.env.SystemRoot || "C:\\Windows",
							"System32",
							"cmd.exe",
						);

					const cmdLineFallback = `""${cliPath}" --version"`;

					const execOptionsFallback: ExecFileAsyncOptionsWithVerbatim = {
						encoding: "utf-8",

						timeout: 5000,

						windowsHide: true,

						windowsVerbatimArguments: true,

						env,
					};

					try {
						const result = await execFileAsync(
							cmdExeFallback,
							["/d", "/s", "/c", cmdLineFallback],
							execOptionsFallback,
						);

						stdout = result.stdout;
					} catch (cmdError) {
						// Last fallback: PowerShell with EncodedCommand — avoids backslash corruption in paths
						console.warn(
							"[Claude Code] cmd.exe fallback failed, retrying via PowerShell:",
							cmdError instanceof Error ? cmdError.message : String(cmdError),
						);

						const psExe = path.join(
							process.env.SystemRoot || "C:\\Windows",
							"System32",
							"WindowsPowerShell",
							"v1.0",
							"powershell.exe",
						);

						// Use EncodedCommand to avoid backslash corruption in WinGet paths
						const psScript = `$r = & '${cliPath.replace(/'/g, "''")}' --version 2>&1; Write-Output $r`;
						const encodedCmd = Buffer.from(psScript, "utf16le").toString(
							"base64",
						);

						const psResult = await execFileAsync(
							psExe,
							["-NoProfile", "-NonInteractive", "-EncodedCommand", encodedCmd],
							{
								encoding: "utf-8",
								timeout: 8000,
								windowsHide: true,
								env,
							},
						);

						stdout = psResult.stdout;
					}
				} else {
					throw directError;
				}
			}
		}

		const version = String(stdout).trim();

		const match = version.match(/(\d+\.\d+\.\d+)/);

		return [true, match ? match[1] : version.split("\n")[0]];
	} catch (error) {
		const errorMsg = error instanceof Error ? error.message : String(error);

		// Log validation errors to help debug CLI detection issues

		console.warn(
			"[Claude Code] CLI validation failed for",
			cliPath,
			":",
			errorMsg,
		);

		// Graceful fallback: if the executable physically exists on disk and passes

		// security checks, trust it as a valid Claude CLI even when --version

		// cannot be executed (common issue in Electron sandboxed environments,

		// WinGet portable installs, etc.). Version will be fetched lazily later.

		if (existsSync(cliPath) && (!isWindows() || isSecurePath(cliPath))) {
			console.warn(
				`[Claude Code] File exists at "${cliPath}" — accepting with unknown version (exec failed: ${errorMsg})`,
			);

			return [true, "unknown"];
		}

		return [false, null];
	}
}

/**

 * Scan all known locations for Claude CLI installations.

 * Returns all found installations with their paths, versions, and sources.

 *

 * Uses getClaudeDetectionPaths() from cli-tool-manager.ts as the single source

 * of truth for detection paths to avoid duplication and ensure consistency.

 *

 * @see cli-tool-manager.ts getClaudeDetectionPaths() for path configuration

 */

async function scanClaudeInstallations(
	activePath: string | null,
): Promise<ClaudeInstallationInfo[]> {
	const installations: ClaudeInstallationInfo[] = [];

	const seenPaths = new Set<string>();

	const homeDir = os.homedir();

	// Get detection paths from cli-tool-manager (single source of truth)

	const detectionPaths = getClaudeDetectionPaths(homeDir);

	const addInstallation = async (
		cliPath: string,

		source: ClaudeInstallationInfo["source"],
	) => {
		// Normalize path for comparison

		const normalizedPath = path.resolve(cliPath);

		if (seenPaths.has(normalizedPath)) return;

		if (!existsSync(cliPath)) return;

		// Security validation: reject paths with shell metacharacters or directory traversal

		if (!isSecurePath(cliPath)) {
			console.warn("[Claude Code] Rejecting insecure path:", cliPath);

			return;
		}

		const [isValid, version] = await validateClaudeCliAsync(cliPath);

		if (!isValid) return;

		seenPaths.add(normalizedPath);

		installations.push({
			path: normalizedPath,

			version,

			source,

			isActive: activePath
				? path.resolve(activePath) === normalizedPath
				: false,
		});
	};

	// 1. Check user-configured path first (if set)

	if (activePath && existsSync(activePath)) {
		await addInstallation(activePath, "user-config");
	}

	// 2. Check system PATH via which/where

	try {
		if (isWindows()) {
			const result = await execFileAsync("where", ["claude"], {
				timeout: 5000,
			});

			const paths = result.stdout
				.trim()
				.split("\n")
				.filter((p) => p.trim());

			for (const p of paths) {
				await addInstallation(p.trim(), "system-path");
			}
		} else {
			const result = await execFileAsync("which", ["-a", "claude"], {
				timeout: 5000,
			});

			const paths = result.stdout
				.trim()
				.split("\n")
				.filter((p) => p.trim());

			for (const p of paths) {
				await addInstallation(p.trim(), "system-path");
			}
		}
	} catch {
		// which/where failed, continue with other methods
	}

	// 3. Homebrew paths (macOS) - from getClaudeDetectionPaths

	if (isMacOS()) {
		for (const p of detectionPaths.homebrewPaths) {
			await addInstallation(p, "homebrew");
		}
	}

	// 4. NVM paths (Unix) - check Node.js version manager

	if (!isWindows() && existsSync(detectionPaths.nvmVersionsDir)) {
		try {
			const entries = await fsPromises.readdir(detectionPaths.nvmVersionsDir, {
				withFileTypes: true,
			});

			const versionDirs = sortNvmVersionDirs(entries);

			for (const versionName of versionDirs) {
				const nvmClaudePath = path.join(
					detectionPaths.nvmVersionsDir,
					versionName,
					"bin",
					"claude",
				);

				await addInstallation(nvmClaudePath, "nvm");
			}
		} catch {
			// Failed to read NVM directory
		}
	}

	// 5. Platform-specific standard locations - from getClaudeDetectionPaths

	for (const p of detectionPaths.platformPaths) {
		await addInstallation(p, "system-path");
	}

	// 6. Additional common paths not in getClaudeDetectionPaths (for broader scanning)

	const additionalPaths = isWindows()
		? [] // Windows paths are well covered by detectionPaths.platformPaths
		: [
				path.join(homeDir, ".npm-global", "bin", "claude"),

				path.join(homeDir, ".yarn", "bin", "claude"),

				path.join(homeDir, ".claude", "local", "claude"),

				path.join(homeDir, "node_modules", ".bin", "claude"),
			];

	for (const p of additionalPaths) {
		await addInstallation(p, "system-path");
	}

	// Mark the first installation as active if none is explicitly active

	if (installations.length > 0 && !installations.some((i) => i.isActive)) {
		installations[0].isActive = true;
	}

	return installations;
}

/**
 * Latest Claude Code on npm, or `undefined` when the registry cannot be reached.
 * An installed version newer than the cached latest means the CLI was updated
 * while the app ran: the cache is stale, look again.
 */
async function fetchLatestVersion(
	currentInstalled?: string | null,
): Promise<string | undefined> {
	const cached = claudeLatest.peek();
	if (currentInstalled && cached) {
		const installed = currentInstalled.replace(/^v/, "");
		const latest = cached.replace(/^v/, "");
		if (
			semver.valid(installed) &&
			semver.valid(latest) &&
			semver.gt(installed, latest)
		) {
			debugLog(
				"[Claude Code] Installed version newer than cached latest, invalidating cache",
			);
			claudeLatest.invalidate();
		}
	}
	return claudeLatest.get();
}

/**

 * Get the platform-specific install command for a specific version of Claude Code

 * @param version - The version to install (e.g., "1.0.5")

 */

function getInstallVersionCommand(version: string): string {
	if (isWindows()) {
		// Windows: kill running Claude processes first, then install specific version

		return `taskkill /IM claude.exe /F 2>nul; claude install --force ${version}`;
	} else {
		// macOS/Linux: kill running Claude processes first, then install specific version

		return `pkill -x claude 2>/dev/null; sleep 1; claude install --force ${version}`;
	}
}

/**
 * Get the platform-specific install command for Claude Code
 * @param isUpdate - If true, Claude is already installed and we just need to update
 * @param claudePath - The path to the Claude executable (default: "claude")
 */

function getInstallCommand(isUpdate: boolean, claudePath: string = "claude"): string {
	if (isWindows()) {
		if (isUpdate) {
			// Update: kill running Claude processes first, then update with --force
			// Use the detected Claude path to ensure we use the correct executable

			return `taskkill /IM claude.exe /F 2>nul; ${claudePath} install --force latest`;
		}

		return "irm https://claude.ai/install.ps1 | iex";
	} else {
		if (isUpdate) {
			// Update: kill running Claude processes first, then update with --force

			// pkill sends SIGTERM to gracefully stop Claude processes

			return `pkill -x claude 2>/dev/null; sleep 1; ${claudePath} install --force latest`;
		}

		// Fresh install: use the full install script

		return "curl -fsSL https://claude.ai/install.sh | bash -s -- latest";
	}
}


/**
 * Check if an error message represents a transient network error that can be retried.
 */
export function isNetworkError(message: string): boolean {
	const networkErrorPatterns = [
		"ECONNRESET",
		"ECONNREFUSED",
		"ENOTFOUND",
		"ETIMEDOUT",
		"socket disconnected",
		"network error",
		"timeout",
	];
	const lower = message.toLowerCase();
	return networkErrorPatterns.some((pattern) =>
		lower.includes(pattern.toLowerCase()),
	);
}

/**
 * Create a fetch function that respects proxy environment variables.
 * Reads HTTPS_PROXY, HTTP_PROXY, and NO_PROXY from process.env at call time.
 */
export function createProxiedFetch(): typeof fetch {
	return async (input: RequestInfo | URL, init?: RequestInit) => {
		return fetch(input, init);
	};
}


/**

 * Result of authentication check

 */

interface AuthCheckResult {
	authenticated: boolean;

	email?: string;

	/** The full oauthAccount data from .claude.json (if available) */

	oauthAccount?: {
		emailAddress?: string;

		accessToken?: string;

		refreshToken?: string;

		expiresAt?: string;

		[key: string]: unknown;
	};
}

/**

 * Check if a profile's config directory has authentication.

 * Checks multiple locations based on platform:

 * - macOS: .claude.json with oauthAccount containing emailAddress

 * - Linux: .credentials.json OR .claude.json (Claude uses different storage on Linux)

 * - Windows: .claude.json, .credentials.json, AND Windows Credential Manager

 *

 * Also returns the full oauthAccount data so we can update the profile token.

 */

function checkProfileAuthentication(configDir: string): AuthCheckResult {
	// Validate path to prevent reading arbitrary files

	if (!isValidConfigDir(configDir)) {
		console.error(
			"[Claude Code] Security: Rejected authentication check for invalid configDir:",
			configDir,
		);

		return { authenticated: false };
	}

	// Expand ~ to home directory

	const expandedConfigDir = configDir.startsWith("~")
		? path.join(os.homedir(), configDir.slice(1))
		: configDir;

	const claudeJsonPath = path.join(expandedConfigDir, ".claude.json");

	const credentialsJsonPath = path.join(expandedConfigDir, ".credentials.json");

	try {
		// First check .claude.json (primary on macOS/Windows, also used on some Linux setups)

		if (existsSync(claudeJsonPath)) {
			const content = readFileSync(claudeJsonPath, "utf-8");

			const data = JSON.parse(content);

			// Check for oauthAccount with emailAddress

			if (data.oauthAccount?.emailAddress) {
				return {
					authenticated: true,

					email: data.oauthAccount.emailAddress,

					oauthAccount: data.oauthAccount,
				};
			}
		}

		// On Linux and Windows, also check .credentials.json (Claude CLI stores tokens here)

		if ((isLinux() || isWindows()) && existsSync(credentialsJsonPath)) {
			const content = readFileSync(credentialsJsonPath, "utf-8");

			const data = JSON.parse(content);

			// .credentials.json may have different structure

			// Check for claudeAiOauth or oauthAccount

			if (data.claudeAiOauth) {
				// Extract email from claudeAiOauth if available

				const email =
					data.claudeAiOauth.email || data.claudeAiOauth.emailAddress;

				return {
					authenticated: true,

					email: email,

					oauthAccount: data.claudeAiOauth,
				};
			}

			if (data.oauthAccount?.emailAddress) {
				return {
					authenticated: true,

					email: data.oauthAccount.emailAddress,

					oauthAccount: data.oauthAccount,
				};
			}

			// If .credentials.json exists with any oauth-related content, consider it authenticated

			if (data.accessToken || data.refreshToken || data.token) {
				return {
					authenticated: true,

					email: undefined, // Email might not be available in this format

					oauthAccount: {
						accessToken: data.accessToken || data.token,

						refreshToken: data.refreshToken,
					},
				};
			}
		}

		// On Windows, also check Windows Credential Manager as a fallback

		// Credentials may be stored ONLY in Credential Manager (not in files)

		if (isWindows()) {
			const keychainCreds = getCredentialsFromKeychain(expandedConfigDir);

			if (keychainCreds.token) {
				return {
					authenticated: true,

					email: keychainCreds.email || undefined,

					oauthAccount: {
						accessToken: keychainCreds.token,

						emailAddress: keychainCreds.email || undefined,
					},
				};
			}
		}

		return { authenticated: false };
	} catch (error) {
		console.error("[Claude Code] Error checking authentication:", error);

		return { authenticated: false };
	}
}

/**

 * Register Claude Code IPC handlers

 */

export function registerClaudeCodeHandlers(): void {

	ipcMain.handle(
		IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION,

		coalesceInFlight(async (): Promise<IPCResult<ClaudeCodeVersionInfo>> => {
			try {
				debugLog("[Claude Code] Checking version...");

				// Get installed version via cli-tool-manager

				// biome-ignore lint/suspicious/noImplicitAnyLet: type inferred from assignment
				let detectionResult;

				try {
					detectionResult = getToolInfo("claude");

					debugLog(
						"[Claude Code] Detection result:",
						JSON.stringify(detectionResult, null, 2),
					);
				} catch (detectionError) {
					console.warn(
						"[Claude Code] Detection via cli-tool-manager failed, using empty result:",
						detectionError,
					);
					detectionResult = {
						found: false,
						source: "fallback" as const,
						message: "Detection failed",
					};
				}

				let installed = detectionResult.found
					? detectionResult.version || null
					: null;

				// If version is unknown or null, try multiple fallback strategies
				if (!installed || installed === "unknown") {
					// Preserve WinGet path if detected
					if (detectionResult.path?.includes("WinGet") || detectionResult.path?.includes("Microsoft")) {
						// Skip fallbacks to preserve WinGet path
					} else {
						// Strategy 1: Try ~/.local/bin/claude.exe directly (npm native install)
						if (isWindows()) {
							const localBinClaude = path.join(
								os.homedir(),
								".local",
								"bin",
								"claude.exe",
							);
							if (existsSync(localBinClaude)) {
								try {
									const directOut = (
										await execFileAsync(localBinClaude, ["--version"], {
											encoding: "utf-8",
											timeout: 5000,
											windowsHide: true,
										})
									).stdout;
									const directMatch = /(\d+\.\d+\.\d+)/.exec(directOut);
									if (directMatch) {
										installed = directMatch[1];
										detectionResult = {
											...detectionResult,
											found: true,
											path: localBinClaude,
										};
										console.warn(
											"[Claude Code] Version from ~/.local/bin (direct):",
											installed,
										);
									}
								} catch {
									// Direct exec failed, try PowerShell EncodedCommand
									try {
										const psExe = path.join(
											process.env.SystemRoot || "C:\\Windows",
											"System32",
											"WindowsPowerShell",
											"v1.0",
											"powershell.exe",
										);
										const psScript = `$r = & '${localBinClaude.replace(/'/g, "''")}' --version 2>&1; Write-Output $r`;
										const encodedCmd = Buffer.from(psScript, "utf16le").toString(
											"base64",
										);
										const psOut = (
											await execFileAsync(
												psExe,
												[
													"-NoProfile",
													"-NonInteractive",
													"-EncodedCommand",
													encodedCmd,
												],
												{ encoding: "utf-8", timeout: 8000, windowsHide: true },
											)
										).stdout;
										const psMatch = psOut.match(/(\d+\.\d+\.\d+)/);
										if (psMatch) {
											installed = psMatch[1];
											detectionResult = {
												...detectionResult,
												found: true,
												path: localBinClaude,
											};
											console.warn(
												"[Claude Code] Version from ~/.local/bin (PS):",
												installed,
											);
										}
									} catch (e) {
										console.warn(
											"[Claude Code] PS fallback for ~/.local/bin failed:",
											e,
										);
									}
								}
							}
						}

						// Strategy 2: Try `claude --version` with shell:true (uses system PATH)
						if (!installed || installed === "unknown") {
							try {
								const shellOut = (
									// No args array with shell:true (DEP0190)
									await execFileAsync("claude --version", {
										encoding: "utf-8",
										timeout: 5000,
										windowsHide: true,
										shell: true,
									})
								).stdout;
								const shellMatch = shellOut.match(/(\d+\.\d+\.\d+)/);
								if (shellMatch) {
									installed = shellMatch[1];
									if (!detectionResult.found) {
										detectionResult = { ...detectionResult, found: true };
									}
									debugLog("[Claude Code] Version from shell:", installed);
								}
							} catch (e) {
								console.warn("[Claude Code] shell fallback failed:", e);
							}
						}
					}
				}

				debugLog("[Claude Code] Installed version:", installed);

				// Fetch latest version from npm
				// Pass installed version to invalidate cache if installed > cached (handles CLI update while app running)

				debugLog("[Claude Code] Fetching latest version from npm...");
				const latest = (await fetchLatestVersion(installed)) ?? "unknown";
				debugLog("[Claude Code] Latest version:", latest);

				// Compare versions

				let isOutdated = false;

				if (installed && latest !== "unknown") {
					try {
						// Clean version strings (remove 'v' prefix if present)

						const cleanInstalled = installed.replace(/^v/, "");

						const cleanLatest = latest.replace(/^v/, "");

						isOutdated = semver.lt(cleanInstalled, cleanLatest);
					} catch {
						// If semver comparison fails, assume not outdated

						isOutdated = false;
					}
				}

				debugLog("[Claude Code] Check complete:", {
					installed,
					latest,
					isOutdated,
				});

				return {
					success: true,

					data: {
						installed,

						latest,

						isOutdated,

						path: detectionResult.path,

						detectionResult,
					},
				};
			} catch (error) {
				const errorMsg =
					error instanceof Error ? error.message : "Unknown error";

				console.error("[Claude Code] Check failed:", errorMsg, error);

				return {
					success: false,

					error: `Failed to check Claude Code version: ${errorMsg}`,
				};
			}
		}),
	);

	// Silent install/update of Claude Code — runs in background, no terminal.
	// Use this when the user is already on a version of Claude that supports
	// `claude install --force latest` (i.e. an update path). For fresh installs
	// we still need a terminal because the bootstrap script (`irm | iex` /
	// `curl | bash`) is interactive.
	ipcMain.handle(
		IPC_CHANNELS.CLAUDE_CODE_INSTALL_SILENT,
		async (): Promise<IPCResult<{ stdout: string; stderr: string }>> => {
			try {
				const detectionResult = getToolInfo("claude");
				const isUpdate = detectionResult.found && !!detectionResult.version;

				if (!isUpdate || !detectionResult.path) {
					// Fresh install requires the bootstrap script — caller should
					// fall back to the terminal-based flow.
					return {
						success: false,
						error:
							"silent_install_unavailable: Claude is not installed; fresh install requires a terminal.",
					};
				}

				// Self-update path: `<claude> install --force latest`. This is
				// non-interactive and works on Windows / macOS / Linux.
				const child = spawn(
					detectionResult.path,
					["install", "--force", "latest"],
					{
						shell: false,
						windowsHide: true,
						env: { ...process.env, CI: "1" },
					},
				);

				let stdout = "";
				let stderr = "";
				child.stdout?.on("data", (chunk: Buffer) => {
					stdout += chunk.toString("utf-8");
				});
				child.stderr?.on("data", (chunk: Buffer) => {
					stderr += chunk.toString("utf-8");
				});

				const result = await new Promise<{
					code: number | null;
					stdout: string;
					stderr: string;
				}>((resolve, reject) => {
					const timeout = setTimeout(
						() => {
							child.kill("SIGKILL");
							reject(new Error("Claude install timed out after 5 minutes"));
						},
						5 * 60 * 1000,
					);
					child.on("error", (err) => {
						clearTimeout(timeout);
						reject(err);
					});
					child.on("close", (code) => {
						clearTimeout(timeout);
						resolve({ code, stdout, stderr });
					});
				});

				// Invalidate the latest-version cache so the next check sees
				// the freshly-installed binary.
				claudeLatest.invalidate();
				// Also invalidate the cli-tool-manager cache so getToolInfo
				// re-detects the freshly-installed claude version.
				clearToolCache();

				if (result.code !== 0) {
					return {
						success: false,
						error: `Claude install exited with code ${result.code}: ${
							(result.stderr || result.stdout).trim().slice(0, 500) ||
							"unknown error"
						}`,
					};
				}

				return {
					success: true,
					data: { stdout: result.stdout, stderr: result.stderr },
				};
			} catch (error) {
				const errorMsg =
					error instanceof Error ? error.message : "Unknown error";
				console.error("[Claude Code] Silent install failed:", errorMsg, error);
				return { success: false, error: errorMsg };
			}
		},
	);

	// Install Claude Code (open terminal with install command)

	ipcMain.handle(
		IPC_CHANNELS.CLAUDE_CODE_INSTALL,

		async (): Promise<IPCResult<{ command: string }>> => {
			console.warn("[Claude Code] INSTALL HANDLER CALLED");
			try {
				// Check if Claude is already installed to determine if this is an update

				let isUpdate = false;
				let claudePath = "claude"; // Default to using PATH

				try {
					const detectionResult = getToolInfo("claude");

					console.warn(
						"[Claude Code] Detection result for install:",
						JSON.stringify(detectionResult, null, 2),
					);

					isUpdate = detectionResult.found && !!detectionResult.version;


					console.warn(
						"[Claude Code] WinGet path NOT detected, using claude install",
					);

					// Use the detected path if available
					if (detectionResult.path) {
						claudePath = `"${detectionResult.path}"`;
					}

					console.warn(
						"[Claude Code] Is update:",
						isUpdate,
						"detected version:",
						detectionResult.version,
						"detected path:",
						detectionResult.path,
					);
				} catch {
					// Detection failed, assume fresh install

					isUpdate = false;
				}

				const command = getInstallCommand(isUpdate, claudePath);

				console.warn("[Claude Code] Install command:", command);

				console.warn("[Claude Code] Opening terminal...");

				await openTerminalWithCommand(command);

				console.warn("[Claude Code] Terminal opened successfully");

				return {
					success: true,

					data: { command },
				};
			} catch (error) {
				const errorMsg =
					error instanceof Error ? error.message : "Unknown error";

				console.error("[Claude Code] Install failed:", errorMsg, error);

				return {
					success: false,

					error: `Failed to open terminal for installation: ${errorMsg}`,
				};
			}
		},
	);

	// Get available Claude Code versions

	ipcMain.handle(
		IPC_CHANNELS.CLAUDE_CODE_GET_VERSIONS,

		async (): Promise<IPCResult<{ versions: string[] }>> => {
			const versions = await claudeVersionList.get();
			if (!versions) {
				return {
					success: false,
					error: `Failed to fetch available versions: ${claudeVersionList.lastFailure() ?? "unknown error"}`,
				};
			}
			return { success: true, data: { versions } };
		},
	);

	// Install a specific version of Claude Code

	ipcMain.handle(
		IPC_CHANNELS.CLAUDE_CODE_INSTALL_VERSION,

		async (
			_event,
			version: string,
		): Promise<IPCResult<{ command: string; version: string }>> => {
			try {
				// Validate version format

				if (!version || typeof version !== "string") {
					throw new Error("Invalid version specified");
				}

				// Basic semver validation

				if (!semver.valid(version)) {
					throw new Error(`Invalid version format: ${version}`);
				}

				const command = getInstallVersionCommand(version);

				await openTerminalWithCommand(command);

				return {
					success: true,

					data: { command, version },
				};
			} catch (error) {
				const errorMsg =
					error instanceof Error ? error.message : "Unknown error";

				console.error("[Claude Code] Install version failed:", errorMsg, error);

				return {
					success: false,

					error: `Failed to install version: ${errorMsg}`,
				};
			}
		},
	);

	// Get all Claude CLI installations found on the system

	ipcMain.handle(
		IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS,

		async (): Promise<IPCResult<ClaudeInstallationList>> => {
			try {
				// Get current active path from settings

				const settings = readSettingsFile();

				const activePath = settings?.claudePath as string | undefined;

				const installations = await scanClaudeInstallations(activePath || null);

				return {
					success: true,

					data: {
						installations,

						activePath:
							activePath ||
							(installations.length > 0 ? installations[0].path : null),
					},
				};
			} catch (error) {
				const errorMsg =
					error instanceof Error ? error.message : "Unknown error";

				console.error(
					"[Claude Code] Failed to scan installations:",
					errorMsg,
					error,
				);

				return {
					success: false,

					error: `Failed to scan Claude CLI installations: ${errorMsg}`,
				};
			}
		},
	);

	// Set the active Claude CLI path

	ipcMain.handle(
		IPC_CHANNELS.CLAUDE_CODE_SET_ACTIVE_PATH,

		async (_event, cliPath: string): Promise<IPCResult<{ path: string }>> => {
			try {
				// Security validation: reject paths with shell metacharacters or directory traversal

				if (!isSecurePath(cliPath)) {
					throw new Error(
						"Invalid path: contains potentially unsafe characters",
					);
				}

				// Normalize path to prevent directory traversal

				const normalizedPath = path.resolve(cliPath);

				// Validate the path exists and is executable

				if (!existsSync(normalizedPath)) {
					throw new Error("Claude CLI not found at specified path");
				}

				// Only an installation the main process found itself: the
				// renderer picks from that list, it never names an executable
				// (security.md, S6), and validating runs the file.
				const detected = await scanClaudeInstallations(
					(readSettingsFile()?.claudePath as string | undefined) ?? null,
				);
				if (!detected.some((found) => path.resolve(found.path) === normalizedPath)) {
					throw new Error("Claude CLI not among the detected installations");
				}

				const [isValid, _version] =
					await validateClaudeCliAsync(normalizedPath);

				if (!isValid) {
					throw new Error(
						"Claude CLI at specified path is not valid or not executable",
					);
				}

				// Save to settings using established pattern: merge with DEFAULT_APP_SETTINGS

				const currentSettings = readSettingsFile() || {};

				const mergedSettings = {
					...DEFAULT_APP_SETTINGS,
					...currentSettings,
					claudePath: normalizedPath,
				} as Record<string, unknown>;

				writeSettingsFile(mergedSettings);

				// Update CLI tool manager cache
				updateToolConfig({ claudePath: normalizedPath });

				return {
					success: true,

					data: { path: normalizedPath },
				};
			} catch (error) {
				const errorMsg =
					error instanceof Error ? error.message : "Unknown error";

				console.error(
					"[Claude Code] Failed to set active path:",
					errorMsg,
					error,
				);

				return {
					success: false,

					error: `Failed to set active Claude CLI path: ${errorMsg}`,
				};
			}
		},
	);

	// Authenticate Claude profile - returns terminal config for embedded terminal

	// The frontend creates an embedded terminal with CLAUDE_CONFIG_DIR set,

	// and the terminal ID pattern enables automatic token capture on /login

	ipcMain.handle(
		IPC_CHANNELS.CLAUDE_PROFILE_AUTHENTICATE,

		async (
			_event,
			profileId: string,
		): Promise<IPCResult<{ terminalId: string; configDir: string }>> => {
			try {
				console.warn("[Claude Code] Authenticating profile:", profileId);

				const profileManager = getClaudeProfileManager();

				const profile = profileManager.getProfile(profileId);

				if (!profile) {
					return {
						success: false,

						error: `Profile not found: ${profileId}`,
					};
				}

				// For default profile, use the default Claude config dir

				const configDir = profile.configDir || "~/.claude";

				// Validate path to prevent operations on arbitrary directories

				if (!isValidConfigDir(configDir)) {
					return {
						success: false,

						error: `Invalid config directory path: ${configDir}. Config directories must be within the user's home directory.`,
					};
				}

				// Ensure the config directory exists

				const expandedConfigDir = configDir.startsWith("~")
					? path.join(os.homedir(), configDir.slice(1))
					: configDir;

				// Create directory if it doesn't exist

				await mkdir(expandedConfigDir, { recursive: true });

				console.warn("[Claude Code] Config directory:", expandedConfigDir);

				// Backwards compatibility: If re-authenticating an existing profile that was

				// set up with the old setup-token system, we need to clear the existing

				// credentials so that /login opens the browser for fresh OAuth.

				// We back up the existing .claude.json to .claude.json.bak

				const claudeJsonPath = path.join(expandedConfigDir, ".claude.json");

				const claudeJsonBakPath = path.join(
					expandedConfigDir,
					".claude.json.bak",
				);

				// NOTE: We intentionally do NOT clean up .claude.json.bak here.

				// If both files exist, we cannot assume the previous auth succeeded - the app

				// may have crashed after /login wrote an incomplete .claude.json but before

				// VERIFY_AUTH ran. The backup may contain valid credentials needed for rollback.

				//

				// Backup cleanup happens safely in two places:

				// 1. VERIFY_AUTH handler (lines ~1339-1347): After confirming valid credentials

				// 2. Below (lines ~1229-1231): When creating a new backup (removes old backup first)

				if (existsSync(claudeJsonPath)) {
					try {
						const content = readFileSync(claudeJsonPath, "utf-8");

						const data = JSON.parse(content);

						// Check if this has OAuth credentials (old setup-token or previous /login)

						if (data.oauthAccount) {
							console.warn(
								"[Claude Code] Found existing OAuth credentials, backing up for re-authentication",
							);

							// Remove old backup if exists

							if (existsSync(claudeJsonBakPath)) {
								await unlink(claudeJsonBakPath);
							}

							// Backup current credentials

							await rename(claudeJsonPath, claudeJsonBakPath);

							console.warn(
								"[Claude Code] Backed up .claude.json to .claude.json.bak",
							);
						}
					} catch (backupError) {
						// Non-fatal: if backup fails, /login might still work or show "already logged in"

						console.warn(
							"[Claude Code] Could not backup existing credentials:",
							backupError,
						);
					}
				}

				// Generate terminal ID with pattern: claude-login-{profileId}-{timestamp}

				// This pattern is used by claude-integration-handler.ts to identify

				// which profile to save captured OAuth tokens to

				const terminalId = `claude-login-${profileId}-${Date.now()}`;

				console.warn("[Claude Code] Generated terminal ID:", terminalId);

				return {
					success: true,

					data: {
						terminalId,

						configDir: expandedConfigDir,
					},
				};
			} catch (error) {
				const errorMsg =
					error instanceof Error ? error.message : "Unknown error";

				console.error("[Claude Code] Authentication failed:", errorMsg, error);

				return {
					success: false,

					error: `Failed to prepare authentication: ${errorMsg}`,
				};
			}
		},
	);

	// Verify if a profile has been authenticated

	ipcMain.handle(
		IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH,

		async (
			_event,
			profileId: string,
		): Promise<IPCResult<{ authenticated: boolean; email?: string }>> => {
			try {
				console.warn("[Claude Code] Verifying auth for profile:", profileId);

				const profileManager = getClaudeProfileManager();

				const profile = profileManager.getProfile(profileId);

				if (!profile) {
					return {
						success: false,

						error: `Profile not found: ${profileId}`,
					};
				}

				const configDir = profile.configDir || "~/.claude";

				const result = checkProfileAuthentication(configDir);

				console.warn(
					"[Claude Code] Auth verification result:",
					result.authenticated,
				);

				// Expand configDir for backup restoration check

				const expandedConfigDir = configDir.startsWith("~")
					? path.join(os.homedir(), configDir.slice(1))
					: configDir;

				const claudeJsonPath = path.join(expandedConfigDir, ".claude.json");

				const claudeJsonBakPath = path.join(
					expandedConfigDir,
					".claude.json.bak",
				);

				// If NOT authenticated AND backup exists, restore the backup

				// This handles cases where authentication was cancelled or failed

				if (!result.authenticated && existsSync(claudeJsonBakPath)) {
					try {
						console.warn(
							"[Claude Code] Authentication failed and backup exists, restoring .claude.json.bak",
						);

						// Remove incomplete .claude.json if it exists

						if (existsSync(claudeJsonPath)) {
							await unlink(claudeJsonPath);
						}

						// Restore the backup

						await rename(claudeJsonBakPath, claudeJsonPath);

						console.warn("[Claude Code] Restored .claude.json from backup");
					} catch (restoreError) {
						console.warn(
							"[Claude Code] Failed to restore backup:",
							restoreError,
						);

						// Non-fatal: user can manually restore from .claude.json.bak
					}
				}

				// If authenticated, update the profile with metadata from credentials

				// NOTE: We intentionally do NOT store the OAuth token in the profile.

				// Storing the token causes AutoClaude to use a stale cached token instead of

				// letting Claude CLI read fresh tokens from Keychain (which auto-refreshes).

				// By only storing metadata, we ensure getProfileEnv() uses CLAUDE_CONFIG_DIR,

				// which allows Claude CLI's working token refresh mechanism to be used.

				// See: docs/LONG_LIVED_AUTH_PLAN.md for full context.

				if (result.authenticated) {
					profile.isAuthenticated = true;

					if (result.email) {
						profile.email = result.email;
					}

					// Update subscription metadata from Keychain credentials

					// These are needed to display "Max" vs "Pro" in the UI

					updateProfileSubscriptionMetadata(profile, expandedConfigDir);

					// Save profile metadata (email, isAuthenticated, subscriptionType, rateLimitTier) but NOT the OAuth token

					profileManager.saveProfile(profile);

					// CRITICAL: Clear keychain cache for this profile's configDir

					// This ensures the new token is read from keychain instead of using a stale cached token

					// Without this, UsageMonitor would use the old cached token and show incorrect usage data

					clearKeychainCache(expandedConfigDir);

					console.warn(
						"[Claude Code] Cleared keychain cache for profile after re-authentication:",
						profileId,
					);

					// CRITICAL: Also clear the UsageMonitor's usage cache for this profile

					// This ensures fresh usage data is fetched from the API instead of using stale cached data

					// The keychain cache clear alone is not enough - we also need to clear the usage cache

					const usageMonitor = getUsageMonitor();

					usageMonitor.clearProfileUsageCache(profileId);

					console.warn(
						"[Claude Code] Cleared usage cache for profile after re-authentication:",
						profileId,
					);

					// Clean up backup file after successful authentication

					if (existsSync(claudeJsonBakPath)) {
						try {
							await unlink(claudeJsonBakPath);

							console.warn(
								"[Claude Code] Cleaned up .claude.json.bak after successful auth",
							);
						} catch (cleanupError) {
							console.warn(
								"[Claude Code] Failed to clean up backup:",
								cleanupError,
							);

							// Non-fatal: backup file can remain for safety
						}
					}
				}

				// The renderer gets the verdict and the account name only.
				const { authenticated, email } = result;
				return { success: true, data: { authenticated, email } };
			} catch (error) {
				const errorMsg =
					error instanceof Error ? error.message : "Unknown error";
				console.error(
					"[Claude Code] Auth verification failed:",
					errorMsg,
					error,
				);

				return {
					success: false,

					error: `Failed to verify authentication: ${errorMsg}`,
				};
			}
		},
	);

	// Get usage for a specific provider (or active profile if no provider specified)

	ipcMain.handle(IPC_CHANNELS.USAGE_GET, async (_event, providerName?: string) => {
		const usageMonitor = getUsageMonitor();

		try {
			if (providerName) {
				// Fetch usage for the specified provider

				const usage = await usageMonitor.getUsageForProvider(providerName);

				return { success: true, data: usage };
			}

			// No provider specified — return current active profile usage (backward compat)

			const currentUsage = usageMonitor.getCurrentUsage();

			return { success: true, data: currentUsage ?? null };
		} catch (e) {
			return { success: false, error: String(e) };
		}
	});

	debugLog("[IPC] Claude Code handlers registered");
}
