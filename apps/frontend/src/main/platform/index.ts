/**
 * Platform Abstraction Layer
 *
 * Centralized platform-specific operations. All code that checks
 * process.platform or handles OS differences should go here.
 *
 * Design principles:
 * - Single source of truth for platform detection
 * - Feature detection over platform detection when possible
 * - Clear, intention-revealing names
 * - Immutable configurations
 */

import { type ChildProcess, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import {
	type BinaryDirectories,
	OS,
	type PathConfig,
} from "./types";

// Re-export from paths.ts for backward compatibility
export {
	getOllamaExecutablePaths,
	getOllamaInstallCommand,
	getWhichCommand,
	getWindowsShellPaths,
} from "./paths";

/**
 * Get the current operating system
 *
 * Returns the OS enum if running on a supported platform (Windows, macOS, Linux),
 * otherwise defaults to Linux for other Unix-like systems (e.g., FreeBSD, SunOS).
 */
export function getCurrentOS(): OS {
	const platform = process.platform;
	if (
		platform === OS.Windows ||
		platform === OS.macOS ||
		platform === OS.Linux
	) {
		return platform as OS;
	}
	// Default to Linux for other Unix-like systems
	return OS.Linux;
}

/**
 * Check if running on Windows
 */
export function isWindows(): boolean {
	return process.platform === OS.Windows;
}

/**
 * Check if running on macOS
 */
export function isMacOS(): boolean {
	return process.platform === OS.macOS;
}

/**
 * Check if running on Linux
 */
export function isLinux(): boolean {
	return process.platform === OS.Linux;
}

/**
 * Check if running on a Unix-like system (macOS or Linux)
 */
export function isUnix(): boolean {
	return !isWindows();
}

/**
 * Get path configuration for the current platform
 */
export function getPathConfig(): PathConfig {
	if (isWindows()) {
		return {
			separator: path.sep,
			delimiter: ";",
			executableExtensions: [".exe", ".cmd", ".bat", ".ps1"],
		};
	}

	return {
		separator: path.sep,
		delimiter: ":",
		executableExtensions: [""],
	};
}

/**
 * Get the path separator for environment variables
 */
export function getPathDelimiter(): string {
	return isWindows() ? ";" : ":";
}

/**
 * Get the default file extension for executables
 */
export function getExecutableExtension(): string {
	return isWindows() ? ".exe" : "";
}

/**
 * Add executable extension to a base name if needed
 */
export function withExecutableExtension(baseName: string): string {
	// Handle empty string - return unchanged
	if (!baseName) return baseName;

	const ext = path.extname(baseName);
	if (ext) return baseName;

	const exeExt = getExecutableExtension();
	return exeExt ? `${baseName}${exeExt}` : baseName;
}

/**
 * Get common binary directories for the current platform
 */
export function getBinaryDirectories(): BinaryDirectories {
	const homeDir = os.homedir();

	if (isWindows()) {
		return {
			user: [
				path.join(homeDir, "AppData", "Local", "Programs"),
				path.join(homeDir, "AppData", "Roaming", "npm"),
				path.join(homeDir, ".local", "bin"),
			],
			system: [
				process.env.ProgramFiles || "C:\\Program Files",
				process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)",
				path.join(process.env.SystemRoot || "C:\\Windows", "System32"),
			],
		};
	}

	if (isMacOS()) {
		return {
			user: [path.join(homeDir, ".local", "bin"), path.join(homeDir, "bin")],
			system: ["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"],
		};
	}

	// Linux
	return {
		user: [path.join(homeDir, ".local", "bin"), path.join(homeDir, "bin")],
		system: ["/usr/bin", "/usr/local/bin", "/snap/bin"],
	};
}

/**
 * Check if a command requires shell execution on Windows
 *
 * Windows needs shell execution for .cmd and .bat files
 */
export function requiresShell(command: string): boolean {
	if (!isWindows()) return false;

	const ext = path.extname(command).toLowerCase();
	return [".cmd", ".bat", ".ps1"].includes(ext);
}

/**
 * Get the npm command name for the current platform
 */
export function getNpmCommand(): string {
	return isWindows() ? "npm.cmd" : "npm";
}

/**
 * Check if a path is secure (prevents command injection attacks)
 *
 * Rejects paths with shell metacharacters, directory traversal patterns,
 * or environment variable expansion.
 */
export function isSecurePath(candidatePath: string): boolean {
	// Reject empty or whitespace-only strings to maintain cross-platform consistency with backend
	if (!candidatePath?.trim()) return false;

	// Security validation: reject paths with dangerous patterns
	const dangerousPatterns = [
		/[;&|`${}[\]<>!"^]/, // Shell metacharacters
		/%[^%]+%/, // Windows environment variable expansion
		/\.\.\//, // Unix directory traversal
		/\.\.\\/, // Windows directory traversal
		// biome-ignore lint/suspicious/noControlCharactersInRegex: control chars are intentional
		/[\r\n\x00]/, // Newlines (command injection), null bytes (path truncation)
	];

	for (const pattern of dangerousPatterns) {
		if (pattern.test(candidatePath)) {
			return false;
		}
	}

	// On Windows, validate executable names additionally
	if (isWindows()) {
		const basename = path.basename(candidatePath, getExecutableExtension());
		// Allow only alphanumeric, dots, hyphens, and underscores in the name
		return /^[\w.-]+$/.test(basename);
	}

	return true;
}

/**
 * Normalize a path for the current platform
 */
export function normalizePath(inputPath: string): string {
	return path.normalize(inputPath);
}

/**
 * Join path parts using the platform separator
 */
export function joinPaths(...parts: string[]): string {
	return path.join(...parts);
}

/**
 * Get a platform-specific environment variable value
 */
export function getEnvVar(name: string): string | undefined {
	// Windows case-insensitive environment variables
	if (isWindows()) {
		for (const key of Object.keys(process.env)) {
			if (key.toLowerCase() === name.toLowerCase()) {
				return process.env[key];
			}
		}
		return undefined;
	}

	return process.env[name];
}

/**
 * Find an executable in standard locations
 *
 * Searches for an executable by name in:
 * 1. System PATH
 * 2. Platform-specific binary directories
 * 3. Common installation paths
 */
export function findExecutable(
	name: string,
	additionalPaths: string[] = [],
): string | null {
	const config = getPathConfig();
	const searchPaths: string[] = [];

	// Add PATH environment
	const pathEnv = getEnvVar("PATH") || "";
	searchPaths.push(...pathEnv.split(config.delimiter).filter(Boolean));

	// Add platform-specific directories
	const bins = getBinaryDirectories();
	searchPaths.push(...bins.user, ...bins.system);

	// Add custom paths
	searchPaths.push(...additionalPaths);

	// Search with all applicable extensions
	const extensions = [...config.executableExtensions];

	for (const searchDir of searchPaths) {
		for (const ext of extensions) {
			const fullPath = path.join(searchDir, `${name}${ext}`);
			if (existsSync(fullPath)) {
				return fullPath;
			}
		}
	}

	return null;
}

/**
 * Grace period (ms) before force-killing a process after graceful termination.
 * Used for SIGTERM->SIGKILL (Unix) and kill()->taskkill (Windows) patterns.
 */
export const GRACEFUL_KILL_TIMEOUT_MS = 5000;

export interface KillProcessOptions {
	/** Custom timeout in ms (defaults to GRACEFUL_KILL_TIMEOUT_MS) */
	timeoutMs?: number;
	/** Debug logging prefix */
	debugPrefix?: string;
	/** Whether debug logging is enabled */
	debug?: boolean;
}

/**
 * Platform-aware process termination with graceful shutdown and forced fallback.
 *
 * Windows: .kill() then taskkill /f /t as fallback
 * Unix: SIGTERM then SIGKILL as fallback
 *
 * IMPORTANT: Taskkill/SIGKILL runs OUTSIDE the .kill() try-catch to ensure
 * fallback executes even if graceful kill throws.
 */
export function killProcessGracefully(
	childProcess: ChildProcess,
	options: KillProcessOptions = {},
): void {
	const {
		timeoutMs = GRACEFUL_KILL_TIMEOUT_MS,
		debugPrefix = "[ProcessKill]",
		debug = false,
	} = options;

	const pid = childProcess.pid;
	const log = (...args: unknown[]) => {
		if (debug) console.warn(debugPrefix, ...args);
	};

	// Track if process exits before force-kill timeout
	let hasExited = false;
	let forceKillTimer: NodeJS.Timeout | null = null;

	const cleanup = () => {
		hasExited = true;
		if (forceKillTimer) {
			clearTimeout(forceKillTimer);
			forceKillTimer = null;
		}
	};

	if (typeof childProcess.once === "function") {
		childProcess.once("exit", cleanup);
		childProcess.once("error", cleanup); // Also cleanup on error
	} else {
		log("process.once unavailable, cannot track exit state");
	}

	// A spawn that failed (ENOENT, EACCES…) never had a process: nothing to stop.
	// Signalling it anyway is not harmless: on macOS its handle holds pid 0, and
	// kill(0, SIGTERM) reaches every process of our own process group.
	if (!pid) {
		log("No process was started, nothing to kill");
		return;
	}

	// Attempt graceful termination (may throw if process dead)
	try {
		if (isWindows()) {
			childProcess.kill(); // Windows: no signal argument
		} else {
			childProcess.kill("SIGTERM");
		}
		log("Graceful kill signal sent");
	} catch (err) {
		log(
			"Graceful kill failed (process likely dead):",
			err instanceof Error ? err.message : String(err),
		);
	}

	// ALWAYS schedule force-kill fallback OUTSIDE the try-catch
	// This ensures fallback runs even if .kill() threw
	if (pid) {
		forceKillTimer = setTimeout(() => {
			if (hasExited) {
				log("Process already exited, skipping force kill");
				return;
			}

			try {
				if (isWindows()) {
					log("Running taskkill for PID:", pid);
					spawn("taskkill", ["/pid", pid.toString(), "/f", "/t"], {
						stdio: "ignore",
						detached: true,
					}).unref();
				} else if (!childProcess.killed) {
					log("Sending SIGKILL to PID:", pid);
					childProcess.kill("SIGKILL");
				}
			} catch (err) {
				log(
					"Force kill failed:",
					err instanceof Error ? err.message : String(err),
				);
			}
		}, timeoutMs);

		// Unref timer so it doesn't prevent Node.js from exiting
		forceKillTimer.unref();
	}
}
