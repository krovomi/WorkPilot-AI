/**
 * Opens the user's terminal on a command the main process built (install and
 * update commands of Claude Code, Ollama, glab), in the terminal chosen in the
 * settings (`preferredTerminal`), on macOS, Windows and Linux.
 */

import { execFileSync, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import path from "node:path";
import { isMacOS, isWindows } from "../platform";
import { readSettingsFile } from "../settings-utils";

/**
 * Starts a detached terminal. `spawn` reports an executable that cannot start
 * (ENOENT) as an `error` event, not a throw: unheard, that event is an
 * uncaught exception of the main process.
 */
export function spawnDetached(
	cmd: string,
	args: string[],
	options: { cwd?: string } = {},
): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn(cmd, args, {
			detached: true,
			stdio: "ignore",
			...options,
		});
		child.once("error", reject);
		child.once("spawn", () => {
			child.removeListener("error", reject);
			child.on("error", () => {
				// The terminal runs on its own now: a later error is not ours to report.
			});
			child.unref();
			resolve();
		});
	});
}

/**

 * Escape a string for use inside AppleScript double-quoted strings.

 * In AppleScript:

 * - Backslashes must be escaped: \ → \\

 * - Double quotes must be escaped: " → \"

 * - Single quotes do NOT need escaping inside double-quoted strings

 */
export function escapeAppleScriptString(str: string): string {
	return str
		.replaceAll(/\\/g, "\\\\") // Escape backslashes first
		.replaceAll(/"/g, '\\"'); // Escape double quotes
}

/**

 * Escape a string for safe use in PowerShell -Command context.

 * PowerShell requires escaping backticks, double quotes, dollar signs,

 * parentheses, semicolons, and ampersands.

 */

export function escapePowerShellCommand(str: string): string {
	return str
		.replaceAll(/`/g, "``") // Escape backticks (PowerShell escape char)
		.replaceAll(/"/g, '`"') // Escape double quotes
		.replaceAll(/\$/g, "`$") // Escape dollar signs (variable expansion)
		.replaceAll(/\(/g, "`(") // Escape opening parentheses
		.replaceAll(/\)/g, "`)") // Escape closing parentheses
		.replaceAll(/;/g, "`;") // Escape semicolons (statement separator)
		.replaceAll(/&/g, "`&") // Escape ampersands (call operator)
		.replaceAll(/\r/g, "`r") // Escape carriage returns
		.replaceAll(/\n/g, "`n"); // Escape newlines
}

/**

 * Escape a string for safe use in Git Bash -c context.

 * Bash requires escaping single quotes, double quotes, backslashes, and other metacharacters.

 */

export function escapeGitBashCommand(str: string): string {
	// For bash -c with double quotes, escape: backslash, double quote, dollar, backtick,

	// semicolon, pipe, and exclamation mark (all bash metacharacters that could allow command injection)

	return str
		.replaceAll(/\\/g, "\\\\") // Escape backslashes first
		.replaceAll(/"/g, '\\"') // Escape double quotes
		.replaceAll(/\$/g, "\\$") // Escape dollar signs
		.replaceAll(/`/g, "\\`") // Escape backticks
		.replaceAll(/;/g, "\\;") // Escape semicolons (command separator)
		.replaceAll(/\|/g, "\\|") // Escape pipes (command piping)
		.replaceAll(/!/g, "\\!"); // Escape exclamation marks (history expansion)
}

/**

 * Escape a string for safe use in bash -c context (Linux terminals).

 * Uses the same escaping rules as escapeGitBashCommand for consistency.

 * Defense-in-depth: Currently all commands come from trusted sources (getInstallCommand,

 * getInstallVersionCommand), but this prevents potential command injection if future

 * code adds new call sites with less controlled input.

 */

export function escapeBashCommand(str: string): string {
	// Reuse the same escaping logic as Git Bash

	return escapeGitBashCommand(str);
}

/**

 * Open a terminal with the given command

 * Uses the user's preferred terminal from settings

 * Supports macOS, Windows, and Linux terminals

 */

export async function openTerminalWithCommand(command: string): Promise<void> {
	const settings = readSettingsFile();
	const preferredTerminal = settings?.preferredTerminal as string | undefined;

	let platform: string;
	if (isWindows()) {
		platform = "Windows";
	} else if (isMacOS()) {
		platform = "macOS";
	} else {
		platform = "Linux";
	}

	console.warn("[Claude Code] Platform:", platform);

	console.warn("[Claude Code] Preferred terminal:", preferredTerminal);

	if (isMacOS()) {
		// macOS: Use AppleScript to open terminal with command

		const escapedCommand = escapeAppleScriptString(command);

		let script: string;

		// Map SupportedTerminal values to terminal handling

		// Values come from settings.preferredTerminal (SupportedTerminal type)

		const terminalId = preferredTerminal?.toLowerCase() || "terminal";

		console.warn("[Claude Code] Using terminal:", terminalId);

		if (terminalId === "iterm2") {
			// iTerm2 - handle both running and not-running cases to prevent double windows

			script = `

        if application "iTerm" is running then

          tell application "iTerm"

            create window with default profile

            tell current session of current window

              write text "${escapedCommand}"

            end tell

            activate

          end tell

        else

          tell application "iTerm"

            activate

          end tell

          delay 0.5

          tell application "iTerm"

            tell current session of current window

              write text "${escapedCommand}"

            end tell

          end tell

        end if

      `;
		} else if (terminalId === "warp") {
			// Warp - open and send command

			script = `

        tell application "Warp"

          activate

        end tell

        delay 0.5

        tell application "System Events"

          keystroke "${escapedCommand}"

          keystroke return

        end tell

      `;
		} else if (terminalId === "kitty") {
			// Kitty - use command line

			await spawnDetached("kitty", ["--", "bash", "-c", command]);

			return;
		} else if (terminalId === "alacritty") {
			// Alacritty - use command line

			await spawnDetached("open", [
				"-a",
				"Alacritty",
				"--args",
				"-e",
				"bash",
				"-c",
				command,
			]);

			return;
		} else if (terminalId === "wezterm") {
			// WezTerm - use command line

			await spawnDetached("wezterm", ["start", "--", "bash", "-c", command]);

			return;
		} else if (terminalId === "ghostty") {
			// Ghostty

			script = `

        tell application "Ghostty"

          activate

        end tell

        delay 0.3

        tell application "System Events"

          keystroke "${escapedCommand}"

          keystroke return

        end tell

      `;
		} else if (terminalId === "hyper") {
			// Hyper

			script = `

        tell application "Hyper"

          activate

        end tell

        delay 0.3

        tell application "System Events"

          keystroke "${escapedCommand}"

          keystroke return

        end tell

      `;
		} else if (terminalId === "tabby") {
			// Tabby (formerly Terminus)

			script = `

        tell application "Tabby"

          activate

        end tell

        delay 0.3

        tell application "System Events"

          keystroke "${escapedCommand}"

          keystroke return

        end tell

      `;
		} else {
			// Default: Terminal.app (handles 'terminal', 'system', or any unknown value)

			// IMPORTANT: do script FIRST, then activate - this prevents opening a blank default window

			// when Terminal.app isn't already running

			script = `

        tell application "Terminal"

          do script "${escapedCommand}"

          activate

        end tell

      `;
		}

		console.warn("[Claude Code] Running AppleScript...");

		execFileSync("osascript", ["-e", script], { stdio: "pipe" });
	} else if (isWindows()) {
		// Windows: Use appropriate terminal

		// Values match SupportedTerminal type: 'windowsterminal', 'powershell', 'cmd', 'conemu', 'cmder',

		// 'gitbash', 'alacritty', 'wezterm', 'hyper', 'tabby', 'cygwin', 'msys2'

		const terminalId = preferredTerminal?.toLowerCase() || "powershell";

		console.warn("[Claude Code] Using terminal:", terminalId);

		console.warn("[Claude Code] Command to run:", command);

		// Helper to spawn a detached process on Windows

		// This is more reliable than exec() + start command because:

		// 1. spawn() launches the executable directly without requiring CMD shell

		// 2. detached: true allows the terminal to persist after our app exits

		// 3. stdio: 'ignore' prevents our app from being blocked by terminal output

		const spawnWindowsTerminal = (
			executable: string,
			args: string[],
		): Promise<void> => {
			// Give the process a brief moment to spawn and open its window.

			// 300ms is sufficient for most terminal emulators to start, but short

			// enough that the UI doesn't feel sluggish.

			const SPAWN_WAIT_MS = 300;

			return new Promise((resolve, reject) => {
				console.warn(`[Claude Code] Spawning: ${executable}`, args);

				const child = spawn(executable, args, {
					detached: true,

					stdio: "ignore",

					windowsHide: false,
				});

				// Detach from the child process so it runs independently

				child.unref();

				const timer = setTimeout(() => {
					child.removeListener("error", onError);

					resolve();
				}, SPAWN_WAIT_MS);

				const onError = (err: Error) => {
					console.error(`[Claude Code] Spawn error for ${executable}:`, err);

					clearTimeout(timer);

					reject(err);
				};

				child.on("error", onError);
			});
		};

		try {
			// Escape command for PowerShell context to prevent command injection

			const escapedCommand = escapePowerShellCommand(command);

			if (terminalId === "windowsterminal") {
				// Windows Terminal - open new tab with PowerShell

				// wt.exe accepts arguments directly without needing CMD's start command

				await spawnWindowsTerminal("wt", [
					"new-tab",
					"powershell",
					"-NoExit",
					"-Command",
					escapedCommand,
				]);
			} else if (terminalId === "gitbash") {
				// Git Bash - use the passed command (escaped for bash context)

				const escapedBashCommand = escapeGitBashCommand(command);

				const gitBashPaths = [
					"C:\\Program Files\\Git\\git-bash.exe",

					"C:\\Program Files (x86)\\Git\\git-bash.exe",
				];

				const gitBashPath = gitBashPaths.find((p) => existsSync(p));

				if (gitBashPath) {
					await spawnWindowsTerminal(gitBashPath, ["-c", escapedBashCommand]);
				} else {
					throw new Error("Git Bash not found");
				}
			} else if (terminalId === "alacritty") {
				// Alacritty - launch with PowerShell

				await spawnWindowsTerminal("alacritty", [
					"-e",
					"powershell",
					"-NoExit",
					"-Command",
					escapedCommand,
				]);
			} else if (terminalId === "wezterm") {
				// WezTerm - use start subcommand with PowerShell

				await spawnWindowsTerminal("wezterm", [
					"start",
					"--",
					"powershell",
					"-NoExit",
					"-Command",
					escapedCommand,
				]);
			} else if (terminalId === "cmd") {
				// Command Prompt - spawn cmd.exe with /k (keep window open)

				// The command runs PowerShell to execute the install script

				const cmdPath =
					process.env.ComSpec ||
					path.join(
						process.env.SystemRoot || "C:\\Windows",
						"System32",
						"cmd.exe",
					);

				await spawnWindowsTerminal(cmdPath, [
					"/k",
					"powershell",
					"-NoExit",
					"-Command",
					escapedCommand,
				]);
			} else if (terminalId === "conemu") {
				// ConEmu - open with PowerShell tab running the command

				const conemuPaths = [
					"C:\\Program Files\\ConEmu\\ConEmu64.exe",

					"C:\\Program Files (x86)\\ConEmu\\ConEmu.exe",
				];

				const conemuPath = conemuPaths.find((p) => existsSync(p));

				if (conemuPath) {
					// ConEmu uses -run to specify the command to execute

					await spawnWindowsTerminal(conemuPath, [
						"-run",
						`powershell -NoExit -Command ${escapedCommand}`,
					]);
				} else {
					// Fall back to PowerShell if ConEmu not found

					console.warn(
						"[Claude Code] ConEmu not found, falling back to PowerShell",
					);

					await spawnWindowsTerminal("powershell", [
						"-NoExit",
						"-Command",
						escapedCommand,
					]);
				}
			} else if (terminalId === "cmder") {
				// Cmder - portable console emulator for Windows

				const cmderPaths = [
					"C:\\cmder\\Cmder.exe",

					"C:\\tools\\cmder\\Cmder.exe",

					path.join(process.env.CMDER_ROOT || "", "Cmder.exe"),
				].filter((p) => p); // Remove empty paths

				const cmderPath = cmderPaths.find((p) => existsSync(p));

				if (cmderPath) {
					// Cmder uses /TASK for predefined tasks or /START for directory, but we can use /C for command

					await spawnWindowsTerminal(cmderPath, [
						"/SINGLE",
						"/START",
						"",
						"/TASK",
						`powershell -NoExit -Command ${escapedCommand}`,
					]);
				} else {
					// Fall back to PowerShell if Cmder not found

					console.warn(
						"[Claude Code] Cmder not found, falling back to PowerShell",
					);

					await spawnWindowsTerminal("powershell", [
						"-NoExit",
						"-Command",
						escapedCommand,
					]);
				}
			} else if (terminalId === "hyper") {
				// Hyper - Electron-based terminal

				const hyperPaths = [
					path.join(
						process.env.LOCALAPPDATA || "",
						"Programs",
						"Hyper",
						"Hyper.exe",
					),

					path.join(
						process.env.USERPROFILE || "",
						"AppData",
						"Local",
						"Programs",
						"Hyper",
						"Hyper.exe",
					),
				];

				const hyperPath = hyperPaths.find((p) => existsSync(p));

				if (hyperPath) {
					// Launch Hyper and it will pick up the shell; send command via PowerShell since Hyper

					// doesn't have a built-in way to run commands on startup

					await spawnWindowsTerminal(hyperPath, []);

					console.warn(
						"[Claude Code] Hyper opened - command must be pasted manually",
					);
				} else {
					console.warn(
						"[Claude Code] Hyper not found, falling back to PowerShell",
					);

					await spawnWindowsTerminal("powershell", [
						"-NoExit",
						"-Command",
						escapedCommand,
					]);
				}
			} else if (terminalId === "tabby") {
				// Tabby (formerly Terminus) - modern terminal for Windows

				const tabbyPaths = [
					path.join(
						process.env.LOCALAPPDATA || "",
						"Programs",
						"Tabby",
						"Tabby.exe",
					),

					path.join(
						process.env.USERPROFILE || "",
						"AppData",
						"Local",
						"Programs",
						"Tabby",
						"Tabby.exe",
					),
				];

				const tabbyPath = tabbyPaths.find((p) => existsSync(p));

				if (tabbyPath) {
					// Tabby opens with default shell; similar to Hyper, no command line arg for running commands

					await spawnWindowsTerminal(tabbyPath, []);

					console.warn(
						"[Claude Code] Tabby opened - command must be pasted manually",
					);
				} else {
					console.warn(
						"[Claude Code] Tabby not found, falling back to PowerShell",
					);

					await spawnWindowsTerminal("powershell", [
						"-NoExit",
						"-Command",
						escapedCommand,
					]);
				}
			} else if (terminalId === "cygwin") {
				// Cygwin terminal

				const cygwinPaths = [
					"C:\\cygwin64\\bin\\mintty.exe",

					"C:\\cygwin\\bin\\mintty.exe",
				];

				const cygwinPath = cygwinPaths.find((p) => existsSync(p));

				if (cygwinPath) {
					// mintty with bash, escaping for bash context

					const escapedBashCommand = escapeGitBashCommand(command);

					await spawnWindowsTerminal(cygwinPath, [
						"-e",
						"/bin/bash",
						"-lc",
						escapedBashCommand,
					]);
				} else {
					console.warn(
						"[Claude Code] Cygwin not found, falling back to PowerShell",
					);

					await spawnWindowsTerminal("powershell", [
						"-NoExit",
						"-Command",
						escapedCommand,
					]);
				}
			} else if (terminalId === "msys2") {
				// MSYS2 terminal

				const msys2Paths = [
					"C:\\msys64\\msys2_shell.cmd",

					"C:\\msys64\\mingw64.exe",

					"C:\\msys64\\usr\\bin\\mintty.exe",
				];

				const msys2Path = msys2Paths.find((p) => existsSync(p));

				if (msys2Path) {
					const escapedBashCommand = escapeGitBashCommand(command);

					if (msys2Path.endsWith(".cmd")) {
						// Use the shell launcher script

						await spawnWindowsTerminal(msys2Path, [
							"-mingw64",
							"-c",
							escapedBashCommand,
						]);
					} else {
						// Use mintty directly

						await spawnWindowsTerminal(msys2Path, [
							"-e",
							"/bin/bash",
							"-lc",
							escapedBashCommand,
						]);
					}
				} else {
					console.warn(
						"[Claude Code] MSYS2 not found, falling back to PowerShell",
					);

					await spawnWindowsTerminal("powershell", [
						"-NoExit",
						"-Command",
						escapedCommand,
					]);
				}
			} else {
				// Default: PowerShell (handles 'powershell', 'system', or any unknown value)

				// Spawn PowerShell directly with the command - this is more reliable than using CMD's start command

				await spawnWindowsTerminal("powershell", [
					"-NoExit",
					"-Command",
					escapedCommand,
				]);
			}
		} catch (err) {
			console.error("[Claude Code] Terminal execution failed:", err);

			throw new Error(
				`Failed to open terminal: ${err instanceof Error ? err.message : "Unknown error"}`,
			);
		}
	} else {
		await openLinuxTerminal(preferredTerminal?.toLowerCase() || "", command);
	}
}

/**
 * How each Linux terminal of `SupportedTerminal` runs a bash command line.
 * Hyper and Tabby take no command: they open on their shell.
 */
const LINUX_TERMINALS: Record<string, (bashCommand: string) => [string, string[]]> = {
	gnometerminal: (c) => ["gnome-terminal", ["--", "bash", "-c", c]],
	konsole: (c) => ["konsole", ["-e", "bash", "-c", c]],
	xfce4terminal: (c) => ["xfce4-terminal", ["-e", `bash -c "${c}"`]],
	lxterminal: (c) => ["lxterminal", ["-e", `bash -c "${c}"`]],
	"mate-terminal": (c) => ["mate-terminal", ["-e", `bash -c "${c}"`]],
	tilix: (c) => ["tilix", ["-e", "bash", "-c", c]],
	terminator: (c) => ["terminator", ["-e", `bash -c "${c}"`]],
	guake: (c) => ["guake", ["-e", c]],
	yakuake: (c) => ["yakuake", ["-e", c]],
	kitty: (c) => ["kitty", ["--", "bash", "-c", c]],
	alacritty: (c) => ["alacritty", ["-e", "bash", "-c", c]],
	wezterm: (c) => ["wezterm", ["start", "--", "bash", "-c", c]],
	hyper: () => ["hyper", []],
	tabby: () => ["tabby", []],
	xterm: (c) => ["xterm", ["-e", "bash", "-c", c]],
	urxvt: (c) => ["urxvt", ["-e", "bash", "-c", c]],
	st: (c) => ["st", ["-e", "bash", "-c", c]],
	foot: (c) => ["foot", ["bash", "-c", c]],
};

/** Tried in this order when no terminal is chosen, or the chosen one does not start. */
const LINUX_AUTO_DETECT = [
	"gnometerminal",
	"konsole",
	"xfce4terminal",
	"tilix",
	"terminator",
	"kitty",
	"alacritty",
	"xterm",
];

/**
 * Linux: the preferred terminal, else the first common emulator that starts.
 * All commands come from the main process (install commands with `;`
 * separators), so they are not escaped; a caller passing user input must
 * sanitize it first.
 */
async function openLinuxTerminal(terminalId: string, command: string): Promise<void> {
	console.warn("[Claude Code] Using terminal:", terminalId || "auto-detect");
	// Keep the terminal open after the command ran.
	const bashCommand = `${command}; exec bash`;
	const candidates = [
		...(terminalId in LINUX_TERMINALS ? [terminalId] : []),
		...LINUX_AUTO_DETECT.filter((id) => id !== terminalId),
	];
	for (const id of candidates) {
		const [cmd, args] = LINUX_TERMINALS[id](bashCommand);
		try {
			await spawnDetached(cmd, args);
			console.warn("[Claude Code] Opened terminal:", cmd);
			return;
		} catch (error) {
			console.warn(
				`[Claude Code] ${cmd} did not start:`,
				error instanceof Error ? error.message : String(error),
			);
		}
	}
	throw new Error("No supported terminal emulator found");
}
