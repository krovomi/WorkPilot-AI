/**
 * `openTerminalWithCommand`: the user's terminal, from the settings, opened on
 * a command the main process built, on each OS.
 *
 * The seams are the process launcher (`spawn`, `execFileSync`), which OS this
 * is, the settings file and which hard-coded install folders exist. A fake
 * launcher starts only the terminals a test installed; any other answers the
 * way Node does for a missing executable, with an `error` event.
 */

import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	os: "linux" as "linux" | "darwin" | "win32",
	settings: {} as Record<string, unknown>,
	installed: new Set<string>(),
	failWith: new Map<string, unknown>(),
	existing: new Set<string>(),
	spawns: [] as Array<{ cmd: string; args: string[]; options: unknown }>,
	scripts: [] as string[],
	unrefs: 0,
	children: [] as EventEmitter[],
}));

vi.mock("node:child_process", () => {
	const spawn = (cmd: string, args: string[], options: unknown) => {
		state.spawns.push({ cmd, args, options });
		const child = Object.assign(new EventEmitter(), {
			unref: () => {
				state.unrefs += 1;
			},
		});
		state.children.push(child);
		queueMicrotask(() => {
			if (state.failWith.has(cmd)) {
				child.emit("error", state.failWith.get(cmd));
			} else if (state.installed.has(cmd)) {
				child.emit("spawn");
			} else {
				child.emit(
					"error",
					Object.assign(new Error(`spawn ${cmd} ENOENT`), { code: "ENOENT" }),
				);
			}
		});
		return child;
	};
	const execFileSync = (cmd: string, args: string[]) => {
		state.scripts.push(`${cmd} ${args[0]}\n${args[1]}`);
		return "";
	};
	return { spawn, execFileSync, default: { spawn, execFileSync } };
});

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const existsSync = (p: string) => state.existing.has(p);
	return { ...actual, existsSync, default: { ...actual, existsSync } };
});

vi.mock("../../platform", () => ({
	isWindows: () => state.os === "win32",
	isMacOS: () => state.os === "darwin",
	isLinux: () => state.os === "linux",
}));

vi.mock("../../settings-utils", () => ({
	readSettingsFile: () => state.settings,
}));

import {
	escapeAppleScriptString,
	escapeBashCommand,
	escapeGitBashCommand,
	escapePowerShellCommand,
	openTerminalWithCommand,
	spawnDetached,
} from "../open-terminal-command";

const COMMAND = 'pkill -x claude; "/opt/claude" install --force latest';

function useTerminal(os: typeof state.os, preferred?: string): void {
	state.os = os;
	state.settings = preferred === undefined ? {} : { preferredTerminal: preferred };
}

/** On Windows the launcher waits 300 ms for the window before it answers. */
async function openOnWindows(command = COMMAND): Promise<void> {
	const opened = openTerminalWithCommand(command);
	const settled = opened.then(
		() => undefined,
		(error: unknown) => error,
	);
	await vi.advanceTimersByTimeAsync(300);
	const outcome = await settled;
	if (outcome) throw outcome;
}

beforeEach(() => {
	state.installed.clear();
	state.failWith.clear();
	state.existing.clear();
	state.spawns.length = 0;
	state.scripts.length = 0;
	state.children.length = 0;
	state.unrefs = 0;
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("the escapes", () => {
	it("quote AppleScript strings: backslashes, then double quotes", () => {
		expect(escapeAppleScriptString('say "hi" \\ bye')).toBe('say \\"hi\\" \\\\ bye');
	});

	it("neutralise every PowerShell metacharacter", () => {
		expect(escapePowerShellCommand('a`b"c$d(e)f;g&h\r\ni')).toBe(
			'a``b`"c`$d`(e`)f`;g`&h`r`ni',
		);
	});

	it("neutralise every bash metacharacter, the same for Git Bash and bash", () => {
		const hostile = 'a\\b"c$d`e;f|g!h';
		expect(escapeGitBashCommand(hostile)).toBe('a\\\\b\\"c\\$d\\`e\\;f\\|g\\!h');
		expect(escapeBashCommand(hostile)).toBe(escapeGitBashCommand(hostile));
	});
});

describe("spawnDetached", () => {
	it("answers once the terminal started, and lets it live on its own", async () => {
		state.installed.add("xterm");
		await spawnDetached("xterm", ["-e", "true"]);
		expect(state.spawns[0]).toEqual({
			cmd: "xterm",
			args: ["-e", "true"],
			options: { detached: true, stdio: "ignore" },
		});
		expect(state.unrefs).toBe(1);
		// A late error of a running terminal is heard, not an uncaught exception.
		expect(() => state.children[0].emit("error", new Error("late"))).not.toThrow();
	});

	it("rejects when the executable is missing instead of crashing the main process", async () => {
		await expect(spawnDetached("nope", [])).rejects.toThrow("spawn nope ENOENT");
		expect(state.unrefs).toBe(0);
	});
});

describe("on macOS", () => {
	const lastScript = () => state.scripts.at(-1) ?? "";

	it("runs the command in Terminal.app by default, the command escaped for AppleScript", async () => {
		useTerminal("darwin");
		await openTerminalWithCommand('echo "x"');
		expect(lastScript()).toContain('tell application "Terminal"');
		expect(lastScript()).toContain('do script "echo \\"x\\""');
		expect(lastScript().startsWith("osascript -e")).toBe(true);
	});

	it("takes an unknown terminal for Terminal.app", async () => {
		useTerminal("darwin", "system");
		await openTerminalWithCommand("ls");
		expect(lastScript()).toContain('tell application "Terminal"');
	});

	it.each([
		["iterm2", 'tell application "iTerm"'],
		["warp", 'tell application "Warp"'],
		["ghostty", 'tell application "Ghostty"'],
		["hyper", 'tell application "Hyper"'],
		["tabby", 'tell application "Tabby"'],
	])("drives %s by AppleScript", async (terminal, marker) => {
		useTerminal("darwin", terminal);
		await openTerminalWithCommand("ls -la");
		expect(lastScript()).toContain(marker);
		expect(lastScript()).toContain("ls -la");
		expect(state.spawns).toEqual([]);
	});

	it.each([
		["kitty", "kitty", ["--", "bash", "-c", "ls"]],
		["alacritty", "open", ["-a", "Alacritty", "--args", "-e", "bash", "-c", "ls"]],
		["wezterm", "wezterm", ["start", "--", "bash", "-c", "ls"]],
	])("starts %s with the command as one bash argument", async (terminal, cmd, args) => {
		useTerminal("darwin", terminal.toUpperCase());
		state.installed.add(cmd);
		await openTerminalWithCommand("ls");
		expect(state.spawns.map((s) => [s.cmd, s.args])).toEqual([[cmd, args]]);
		expect(state.scripts).toEqual([]);
	});

	it("says so when the chosen terminal is not installed", async () => {
		useTerminal("darwin", "kitty");
		await expect(openTerminalWithCommand("ls")).rejects.toThrow("spawn kitty ENOENT");
	});
});

describe("on Windows", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		state.installed.add("powershell");
	});

	const launched = () => state.spawns.map((s) => [s.cmd, s.args]);
	const escaped = escapePowerShellCommand(COMMAND);

	it("opens PowerShell by default, the command escaped for PowerShell", async () => {
		useTerminal("win32");
		await openOnWindows();
		expect(launched()).toEqual([["powershell", ["-NoExit", "-Command", escaped]]]);
		expect(state.spawns[0].options).toEqual({
			detached: true,
			stdio: "ignore",
			windowsHide: false,
		});
	});

	it.each([
		["windowsterminal", "wt", ["new-tab", "powershell", "-NoExit", "-Command", escaped]],
		["alacritty", "alacritty", ["-e", "powershell", "-NoExit", "-Command", escaped]],
		["wezterm", "wezterm", ["start", "--", "powershell", "-NoExit", "-Command", escaped]],
	])("runs PowerShell inside %s", async (terminal, cmd, args) => {
		useTerminal("win32", terminal);
		state.installed.add(cmd);
		await openOnWindows();
		expect(launched()).toEqual([[cmd, args]]);
	});

	it("keeps cmd.exe open on the PowerShell command, cmd.exe from ComSpec", async () => {
		useTerminal("win32", "cmd");
		vi.stubEnv("ComSpec", "D:\\Win\\cmd.exe");
		state.installed.add("D:\\Win\\cmd.exe");
		await openOnWindows();
		expect(launched()).toEqual([
			["D:\\Win\\cmd.exe", ["/k", "powershell", "-NoExit", "-Command", escaped]],
		]);
		vi.unstubAllEnvs();
	});

	it("finds cmd.exe under SystemRoot without ComSpec", async () => {
		useTerminal("win32", "cmd");
		vi.stubEnv("ComSpec", "");
		vi.stubEnv("SystemRoot", "E:\\Windows");
		await openOnWindows().catch(() => undefined);
		expect(state.spawns[0].cmd).toMatch(/^E:\\Windows.System32.cmd\.exe$/);
		vi.unstubAllEnvs();
	});

	it("finds cmd.exe under C:\\Windows without ComSpec nor SystemRoot", async () => {
		useTerminal("win32", "cmd");
		vi.stubEnv("ComSpec", "");
		vi.stubEnv("SystemRoot", "");
		await openOnWindows().catch(() => undefined);
		expect(state.spawns[0].cmd).toBe(path.join("C:\\Windows", "System32", "cmd.exe"));
		vi.unstubAllEnvs();
	});

	it("runs Git Bash on the bash-escaped command when it is installed, and refuses without it", async () => {
		useTerminal("win32", "gitbash");
		const gitBash = "C:\\Program Files (x86)\\Git\\git-bash.exe";
		await expect(openOnWindows()).rejects.toThrow(
			"Failed to open terminal: Git Bash not found",
		);
		state.existing.add(gitBash);
		state.installed.add(gitBash);
		await openOnWindows();
		expect(launched()).toEqual([[gitBash, ["-c", escapeGitBashCommand(COMMAND)]]]);
	});

	it.each([
		[
			"conemu",
			"C:\\Program Files\\ConEmu\\ConEmu64.exe",
			["-run", `powershell -NoExit -Command ${escaped}`],
		],
		[
			"cmder",
			"C:\\tools\\cmder\\Cmder.exe",
			["/SINGLE", "/START", "", "/TASK", `powershell -NoExit -Command ${escaped}`],
		],
		[
			"cygwin",
			"C:\\cygwin\\bin\\mintty.exe",
			["-e", "/bin/bash", "-lc", escapeGitBashCommand(COMMAND)],
		],
		[
			"msys2",
			"C:\\msys64\\mingw64.exe",
			["-e", "/bin/bash", "-lc", escapeGitBashCommand(COMMAND)],
		],
		[
			"msys2",
			"C:\\msys64\\msys2_shell.cmd",
			["-mingw64", "-c", escapeGitBashCommand(COMMAND)],
		],
	])("starts %s from its install folder", async (terminal, exe, args) => {
		useTerminal("win32", terminal);
		state.existing.add(exe);
		state.installed.add(exe);
		await openOnWindows();
		expect(launched()).toEqual([[exe, args]]);
	});

	it.each(["conemu", "cmder", "hyper", "tabby", "cygwin", "msys2"])(
		"falls back to PowerShell when %s is not installed",
		async (terminal) => {
			useTerminal("win32", terminal);
			await openOnWindows();
			expect(launched()).toEqual([["powershell", ["-NoExit", "-Command", escaped]]]);
		},
	);

	it.each([
		["hyper", "Hyper"],
		["tabby", "Tabby"],
	])("opens %s on its shell from LOCALAPPDATA, with no command to run", async (terminal, name) => {
		useTerminal("win32", terminal);
		vi.stubEnv("LOCALAPPDATA", "C:\\Users\\u\\AppData\\Local");
		const exe = path.join("C:\\Users\\u\\AppData\\Local", "Programs", name, `${name}.exe`);
		state.existing.add(exe);
		state.installed.add(exe);
		await openOnWindows();
		expect(launched()).toEqual([[exe, []]]);
		vi.unstubAllEnvs();
	});

	it("finds Cmder under CMDER_ROOT", async () => {
		useTerminal("win32", "cmder");
		vi.stubEnv("CMDER_ROOT", "/portable/cmder");
		const exe = path.join("/portable/cmder", "Cmder.exe");
		state.existing.add(exe);
		state.installed.add(exe);
		await openOnWindows();
		expect(state.spawns[0].cmd).toBe(exe);
		vi.unstubAllEnvs();
	});

	it("says which terminal failed to start", async () => {
		useTerminal("win32", "windowsterminal");
		await expect(openOnWindows()).rejects.toThrow(
			"Failed to open terminal: spawn wt ENOENT",
		);
	});

	it("reports a failure that is not an Error as unknown", async () => {
		useTerminal("win32");
		state.failWith.set("powershell", "killed");
		await expect(openOnWindows()).rejects.toThrow(
			"Failed to open terminal: Unknown error",
		);
	});
});

describe("on Linux", () => {
	const launched = () => state.spawns.map((s) => s.cmd);
	const kept = `${COMMAND}; exec bash`;

	it.each([
		["gnometerminal", "gnome-terminal", ["--", "bash", "-c", kept]],
		["konsole", "konsole", ["-e", "bash", "-c", kept]],
		["xfce4terminal", "xfce4-terminal", ["-e", `bash -c "${kept}"`]],
		["lxterminal", "lxterminal", ["-e", `bash -c "${kept}"`]],
		["mate-terminal", "mate-terminal", ["-e", `bash -c "${kept}"`]],
		["tilix", "tilix", ["-e", "bash", "-c", kept]],
		["terminator", "terminator", ["-e", `bash -c "${kept}"`]],
		["guake", "guake", ["-e", kept]],
		["yakuake", "yakuake", ["-e", kept]],
		["kitty", "kitty", ["--", "bash", "-c", kept]],
		["alacritty", "alacritty", ["-e", "bash", "-c", kept]],
		["wezterm", "wezterm", ["start", "--", "bash", "-c", kept]],
		["hyper", "hyper", []],
		["tabby", "tabby", []],
		["xterm", "xterm", ["-e", "bash", "-c", kept]],
		["urxvt", "urxvt", ["-e", "bash", "-c", kept]],
		["st", "st", ["-e", "bash", "-c", kept]],
		["foot", "foot", ["bash", "-c", kept]],
	])("runs the command in %s and keeps it open", async (terminal, cmd, args) => {
		useTerminal("linux", terminal);
		state.installed.add(cmd);
		await openTerminalWithCommand(COMMAND);
		expect(state.spawns).toEqual([
			{ cmd, args, options: { detached: true, stdio: "ignore" } },
		]);
	});

	it("tries the common terminals in order and opens the first one installed", async () => {
		useTerminal("linux");
		state.installed.add("kitty");
		state.installed.add("xterm");
		await openTerminalWithCommand(COMMAND);
		expect(launched()).toEqual([
			"gnome-terminal",
			"konsole",
			"xfce4-terminal",
			"tilix",
			"terminator",
			"kitty",
		]);
	});

	it("falls back on the common terminals when the chosen one does not start, without trying it twice", async () => {
		useTerminal("linux", "konsole");
		state.installed.add("xterm");
		await openTerminalWithCommand(COMMAND);
		expect(launched()).toEqual([
			"konsole",
			"gnome-terminal",
			"xfce4-terminal",
			"tilix",
			"terminator",
			"kitty",
			"alacritty",
			"xterm",
		]);
	});

	it("moves on when a terminal fails with something that is not an Error", async () => {
		useTerminal("linux", "konsole");
		state.failWith.set("konsole", "denied");
		state.installed.add("gnome-terminal");
		await openTerminalWithCommand(COMMAND);
		expect(launched()).toEqual(["konsole", "gnome-terminal"]);
		expect(console.warn).toHaveBeenCalledWith("[Claude Code] konsole did not start:", "denied");
	});

	it("takes an unknown terminal for auto-detection", async () => {
		useTerminal("linux", "system");
		state.installed.add("gnome-terminal");
		await openTerminalWithCommand(COMMAND);
		expect(launched()).toEqual(["gnome-terminal"]);
	});

	it("says so when no terminal is installed", async () => {
		useTerminal("linux");
		await expect(openTerminalWithCommand(COMMAND)).rejects.toThrow(
			"No supported terminal emulator found",
		);
		expect(launched()).toHaveLength(8);
	});
});
