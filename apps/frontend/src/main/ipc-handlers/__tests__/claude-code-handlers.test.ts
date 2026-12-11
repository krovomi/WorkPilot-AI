/**
 * The Claude Code IPC handlers, run for real over a temporary home folder.
 *
 * Replaced seams: the process launcher (a fake that answers `--version` the
 * way a test sets), which OS this is, the CLI detection of cli-tool-manager,
 * the settings file, the profile store, the keychain helpers, the usage
 * monitor, the npm registry (`fetch`) and the terminal opener (its own tests:
 * open-terminal-command.test.ts). Files (`.claude.json`, backups, install
 * folders) are real files under the temporary home.
 *
 * Each test loads a fresh module, so the npm caches start empty.
 */

import { EventEmitter } from "node:events";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type ExecAnswer = string | Error;

const state = vi.hoisted(() => ({
	os: "linux" as "linux" | "darwin" | "win32",
	home: "",
	/** Extra paths `existsSync` reports (Windows folders that cannot exist here). */
	existing: new Set<string>(),
	/** Paths `existsSync` denies even when they exist. */
	vanished: new Set<string>(),
	execCalls: [] as Array<{ file: string; args: string[]; options: Record<string, unknown> }>,
	exec: (_file: string, _args: string[], _options: Record<string, unknown>): ExecAnswer =>
		new Error("not found"),
	spawned: [] as Array<{ cmd: string; args: string[]; options: Record<string, unknown> }>,
	child: null as null | (EventEmitter & {
		stdout: EventEmitter;
		stderr: EventEmitter;
		kill: (signal: string) => void;
		killedWith?: string;
	}),
	toolInfo: (): Record<string, unknown> => ({ found: false, source: "fallback" }),
	detection: {
		homebrewPaths: [] as string[],
		platformPaths: [] as string[],
		nvmVersionsDir: "",
	},
	settings: {} as Record<string, unknown>,
	writtenSettings: [] as Record<string, unknown>[],
	toolConfig: [] as Record<string, unknown>[],
	toolCacheCleared: 0,
	profiles: new Map<string, Record<string, unknown>>(),
	savedProfiles: [] as Record<string, unknown>[],
	keychain: { token: null as string | null, email: null as string | null },
	keychainCleared: [] as string[],
	subscriptionUpdated: [] as string[],
	usageCleared: [] as string[],
	usage: {
		current: null as unknown,
		byProvider: (name: string): unknown => ({ provider: name }),
	},
	terminal: [] as string[],
	terminalFails: null as Error | null,
}));

vi.mock("node:child_process", () => {
	const execFile = (file: string, ...rest: unknown[]) => {
		const callback = rest.pop() as (error: Error | null, out?: unknown) => void;
		const args = Array.isArray(rest[0]) ? (rest.shift() as string[]) : [];
		const options = (rest[0] ?? {}) as Record<string, unknown>;
		state.execCalls.push({ file, args, options });
		const answer = state.exec(file, args, options);
		queueMicrotask(() =>
			answer instanceof Error
				? callback(answer)
				: callback(null, { stdout: answer, stderr: "" }),
		);
	};
	const spawn = (cmd: string, args: string[], options: Record<string, unknown>) => {
		state.spawned.push({ cmd, args, options });
		const child = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
			kill(signal: string) {
				child.killedWith = signal;
			},
			killedWith: undefined as string | undefined,
		});
		state.child = child;
		return child;
	};
	return { execFile, spawn, default: { execFile, spawn } };
});

vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	const homedir = () => state.home;
	return { ...actual, homedir, default: { ...actual, homedir } };
});

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const existsSync = (p: string) =>
		!state.vanished.has(p) && (state.existing.has(p) || actual.existsSync(p));
	return { ...actual, existsSync, default: { ...actual, existsSync } };
});

vi.mock("../../platform", () => ({
	isWindows: () => state.os === "win32",
	isMacOS: () => state.os === "darwin",
	isLinux: () => state.os === "linux",
}));

vi.mock("../../cli-tool-manager", () => ({
	getToolInfo: () => state.toolInfo(),
	clearToolCache: () => {
		state.toolCacheCleared += 1;
	},
	updateToolConfig: (changes: Record<string, unknown>) => {
		state.toolConfig.push(changes);
		return true;
	},
	getClaudeDetectionPaths: () => state.detection,
	sortNvmVersionDirs: (entries: Array<{ name: string; isDirectory(): boolean }>) =>
		entries
			.filter((e) => e.isDirectory() && /^v\d+\.\d+\.\d+$/.test(e.name))
			.map((e) => e.name)
			.sort()
			.reverse(),
}));

vi.mock("../../settings-utils", () => ({
	readSettingsFile: () => state.settings,
	writeSettingsFile: (settings: Record<string, unknown>) => {
		state.writtenSettings.push(settings);
	},
}));

vi.mock("../../claude-profile-manager", () => ({
	getClaudeProfileManager: () => ({
		getProfile: (id: string) => state.profiles.get(id),
		saveProfile: (profile: Record<string, unknown>) => {
			state.savedProfiles.push({ ...profile });
		},
	}),
}));

vi.mock("../../claude-profile/credential-utils", () => ({
	getCredentialsFromKeychain: () => state.keychain,
	clearKeychainCache: (dir: string) => {
		state.keychainCleared.push(dir);
	},
	updateProfileSubscriptionMetadata: (_profile: unknown, dir: string) => {
		state.subscriptionUpdated.push(dir);
	},
}));

vi.mock("../../claude-profile/usage-monitor", () => ({
	getUsageMonitor: () => ({
		getCurrentUsage: () => state.usage.current,
		getUsageForProvider: async (name: string) => state.usage.byProvider(name),
		clearProfileUsageCache: (id: string) => {
			state.usageCleared.push(id);
		},
	}),
}));

vi.mock("../open-terminal-command", () => ({
	openTerminalWithCommand: async (command: string) => {
		state.terminal.push(command);
		if (state.terminalFails) throw state.terminalFails;
	},
}));

import { IPC_CHANNELS } from "../../../shared/constants";

type Result<T = Record<string, unknown>> = {
	success: boolean;
	data?: T;
	error?: string;
};

const fetchMock = vi.fn();

type Ipc = { invokeHandler(c: string, e: unknown, ...a: unknown[]): Promise<unknown> };
let ipc: Ipc;

/** A fresh module (empty npm caches) on the fresh electron stand-in it registers on. */
async function loadHandlers(): Promise<void> {
	vi.resetModules();
	ipc = (await import("electron")).ipcMain as unknown as Ipc;
	const { registerClaudeCodeHandlers } = await import("../claude-code-handlers");
	registerClaudeCodeHandlers();
}

function call<T = Record<string, unknown>>(
	channel: string,
	...args: unknown[]
): Promise<Result<T>> {
	return ipc.invokeHandler(channel, {}, ...args) as Promise<Result<T>>;
}

function npmAnswers(byUrl: Record<string, unknown>): void {
	fetchMock.mockImplementation(async (url: string) => {
		const body = byUrl[url];
		if (body === undefined) return { ok: false, status: 404, json: async () => ({}) };
		return { ok: true, status: 200, json: async () => body };
	});
}

const NPM = "https://registry.npmjs.org/@anthropic-ai/claude-code";

/** A real executable-looking file under the temporary home. */
function installCli(...parts: string[]): string {
	const file = path.join(state.home, ...parts);
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, "#!/bin/sh\n", "utf-8");
	return file;
}

/** `--version` answers: by path, else not found. */
function versions(byPath: Record<string, string>): void {
	state.exec = (file, args) => {
		if (args[0] === "--version" && byPath[file] !== undefined) return byPath[file];
		return new Error(`${file} failed`);
	};
}

function writeJson(file: string, value: unknown): void {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, typeof value === "string" ? value : JSON.stringify(value), "utf-8");
}

beforeEach(async () => {
	state.home = mkdtempSync(path.join(tmpdir(), "cc-handlers-"));
	state.os = "linux";
	state.existing.clear();
	state.vanished.clear();
	state.execCalls.length = 0;
	state.exec = () => new Error("not found");
	state.spawned.length = 0;
	state.child = null;
	state.toolInfo = () => ({ found: false, source: "fallback" });
	state.detection = { homebrewPaths: [], platformPaths: [], nvmVersionsDir: "" };
	state.settings = {};
	state.writtenSettings.length = 0;
	state.toolConfig.length = 0;
	state.toolCacheCleared = 0;
	state.profiles.clear();
	state.savedProfiles.length = 0;
	state.keychain = { token: null, email: null };
	state.keychainCleared.length = 0;
	state.subscriptionUpdated.length = 0;
	state.usageCleared.length = 0;
	state.usage.current = null;
	state.usage.byProvider = (name) => ({ provider: name });
	state.terminal.length = 0;
	state.terminalFails = null;
	fetchMock.mockReset();
	npmAnswers({});
	vi.stubGlobal("fetch", fetchMock);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	await loadHandlers();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(state.home, { recursive: true, force: true });
});

describe("checking the installed version", () => {
	it("compares the detected version with the latest on npm", async () => {
		state.toolInfo = () => ({ found: true, version: "1.0.0", path: "/usr/bin/claude", source: "system-path" });
		npmAnswers({ [`${NPM}/latest`]: { version: "1.2.0" } });
		const result = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(result).toEqual({
			success: true,
			data: expect.objectContaining({
				installed: "1.0.0",
				latest: "1.2.0",
				isOutdated: true,
				path: "/usr/bin/claude",
			}),
		});
		expect(fetchMock).toHaveBeenCalledWith(
			`${NPM}/latest`,
			expect.objectContaining({ headers: expect.objectContaining({ "User-Agent": "Claude-Code-App/1.0" }) }),
		);
	});

	it("is up to date with a v prefix on either side", async () => {
		state.toolInfo = () => ({ found: true, version: "v1.2.0", path: "/c", source: "x" });
		npmAnswers({ [`${NPM}/latest`]: { version: "v1.2.0" } });
		const { data } = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(data).toMatchObject({ installed: "v1.2.0", isOutdated: false });
	});

	it("says latest is unknown when npm cannot be reached, and nothing is outdated", async () => {
		state.toolInfo = () => ({ found: true, version: "1.0.0", path: "/c", source: "x" });
		const { data } = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(data).toMatchObject({ installed: "1.0.0", latest: "unknown", isOutdated: false });
	});

	it("does not call a version semver cannot read outdated", async () => {
		state.toolInfo = () => ({ found: true, version: "nightly", path: "/c", source: "x" });
		npmAnswers({ [`${NPM}/latest`]: { version: "1.2.0" } });
		const { data } = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(data).toMatchObject({ installed: "nightly", isOutdated: false });
	});

	it("looks npm up again when the installed version is newer than the cached latest", async () => {
		let installed = "1.0.0";
		state.toolInfo = () => ({ found: true, version: installed, path: "/c", source: "x" });
		npmAnswers({ [`${NPM}/latest`]: { version: "1.1.0" } });
		await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(fetchMock).toHaveBeenCalledTimes(1);

		installed = "1.5.0";
		npmAnswers({ [`${NPM}/latest`]: { version: "1.5.0" } });
		const { data } = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(fetchMock).toHaveBeenCalledTimes(2);
		expect(data).toMatchObject({ latest: "1.5.0", isOutdated: false });
	});

	it("runs one check for callers that ask at the same time", async () => {
		state.toolInfo = () => ({ found: true, version: "1.0.0", path: "/c", source: "x" });
		npmAnswers({ [`${NPM}/latest`]: { version: "1.0.0" } });
		const [a, b] = await Promise.all([
			call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION),
			call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION),
		]);
		expect(a).toBe(b);
	});

	it("falls back on `claude --version` through the shell when detection fails", async () => {
		state.toolInfo = () => {
			throw new Error("detector crashed");
		};
		state.exec = (file, _args, options) =>
			file === "claude --version" && options.shell === true ? "2.0.7 (Claude Code)" : new Error("no");
		const { data } = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(data).toMatchObject({
			installed: "2.0.7",
			detectionResult: expect.objectContaining({ found: true, source: "fallback" }),
		});
	});

	it("keeps a found result found when only its version came from the shell", async () => {
		state.toolInfo = () => ({ found: true, version: "unknown", path: "/opt/claude", source: "user-config" });
		state.exec = (file) => (file === "claude --version" ? "1.4.4" : new Error("no"));
		const { data } = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(data).toMatchObject({ installed: "1.4.4", path: "/opt/claude" });
	});

	it("reports nothing installed when the shell has no claude either", async () => {
		state.exec = (file) => (file === "claude --version" ? "command not found" : new Error("no"));
		const first = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(first.data).toMatchObject({ installed: null, isOutdated: false });

		state.exec = () => new Error("ENOENT");
		const second = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(second.data).toMatchObject({ installed: null });
	});

	it("keeps a WinGet install as detected, without fallbacks", async () => {
		state.os = "win32";
		state.toolInfo = () => ({
			found: true,
			version: null,
			path: "C:\\Users\\u\\AppData\\Local\\Microsoft\\WinGet\\Links\\claude.exe",
			source: "system-path",
		});
		const { data } = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(state.execCalls).toEqual([]);
		expect(data).toMatchObject({ installed: null, path: expect.stringContaining("WinGet") });
	});

	describe("on Windows, from ~/.local/bin/claude.exe", () => {
		const localBin = () => path.join(state.home, ".local", "bin", "claude.exe");

		beforeEach(() => {
			state.os = "win32";
			state.existing.add(localBin());
		});

		it("runs it directly", async () => {
			versions({ [localBin()]: "2.2.0 (Claude Code)" });
			const { data } = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
			expect(data).toMatchObject({ installed: "2.2.0", path: localBin() });
		});

		it("runs it through PowerShell when the direct run fails", async () => {
			state.exec = (file, args) => {
				if (file.endsWith("powershell.exe")) {
					const script = Buffer.from(args[3], "base64").toString("utf16le");
					return script.includes(localBin()) ? "2.3.1" : new Error("wrong script");
				}
				return new Error("EPERM");
			};
			const { data } = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
			expect(data).toMatchObject({ installed: "2.3.1", path: localBin() });
			expect(state.execCalls[1].args.slice(0, 3)).toEqual([
				"-NoProfile",
				"-NonInteractive",
				"-EncodedCommand",
			]);
		});

		it("moves on to the shell when neither answers with a version", async () => {
			state.exec = (file) => {
				if (file === localBin()) return "no version here";
				if (file === "claude --version") return "1.9.9";
				return new Error("no");
			};
			const first = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
			expect(first.data).toMatchObject({ installed: "1.9.9" });

			state.exec = (file) => {
				if (file.endsWith("powershell.exe")) return "garbage";
				if (file === "claude --version") return "1.9.8";
				return new Error("no");
			};
			const second = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
			expect(second.data).toMatchObject({ installed: "1.9.8" });

			state.exec = (file) => (file === "claude --version" ? "1.9.7" : new Error("no"));
			const third = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
			expect(third.data).toMatchObject({ installed: "1.9.7" });
		});
	});

	it("turns an unexpected failure into an error result", async () => {
		state.toolInfo = () => ({ found: true, version: null, path: 42, source: "x" });
		const result = await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/^Failed to check Claude Code version: /);
	});
});

describe("listing the versions on npm", () => {
	it("gives the 20 newest valid versions, newest first", async () => {
		const all: Record<string, unknown> = { "not-a-version": {} };
		for (let i = 0; i < 25; i++) all[`1.0.${i}`] = {};
		npmAnswers({ [NPM]: { versions: all } });
		const { data } = await call<{ versions: string[] }>(IPC_CHANNELS.CLAUDE_CODE_GET_VERSIONS);
		expect(data?.versions).toHaveLength(20);
		expect(data?.versions[0]).toBe("1.0.24");
		expect(data?.versions.at(-1)).toBe("1.0.5");
	});

	it("says why when npm has no valid version or cannot be reached", async () => {
		npmAnswers({ [NPM]: { versions: { nope: {} } } });
		expect(await call(IPC_CHANNELS.CLAUDE_CODE_GET_VERSIONS)).toEqual({
			success: false,
			error: "Failed to fetch available versions: no valid version in the npm registry answer",
		});
		npmAnswers({ [NPM]: {} });
		expect((await call(IPC_CHANNELS.CLAUDE_CODE_GET_VERSIONS)).success).toBe(false);
		npmAnswers({});
		expect(await call(IPC_CHANNELS.CLAUDE_CODE_GET_VERSIONS)).toEqual({
			success: false,
			error: "Failed to fetch available versions: HTTP 404",
		});
	});
});

describe("updating without a terminal", () => {
	const installed = () => ({ found: true, version: "1.0.0", path: "/opt/claude", source: "x" });

	it("is not offered for a fresh install", async () => {
		expect(await call(IPC_CHANNELS.CLAUDE_CODE_INSTALL_SILENT)).toEqual({
			success: false,
			error:
				"silent_install_unavailable: Claude is not installed; fresh install requires a terminal.",
		});
		state.toolInfo = () => ({ found: true, version: "1.0.0", source: "x" });
		expect((await call(IPC_CHANNELS.CLAUDE_CODE_INSTALL_SILENT)).error).toMatch(
			/^silent_install_unavailable/,
		);
		expect(state.spawned).toEqual([]);
	});

	it("runs `claude install --force latest` without a shell and forgets the cached versions", async () => {
		state.toolInfo = installed;
		npmAnswers({ [`${NPM}/latest`]: { version: "1.0.0" } });
		await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		const pending = call(IPC_CHANNELS.CLAUDE_CODE_INSTALL_SILENT);
		await vi.waitFor(() => expect(state.child).not.toBeNull());
		state.child?.stdout.emit("data", Buffer.from("Updated to "));
		state.child?.stdout.emit("data", Buffer.from("1.1.0"));
		state.child?.stderr.emit("data", Buffer.from("warn"));
		state.child?.emit("close", 0);
		expect(await pending).toEqual({
			success: true,
			data: { stdout: "Updated to 1.1.0", stderr: "warn" },
		});
		expect(state.spawned[0]).toMatchObject({
			cmd: "/opt/claude",
			args: ["install", "--force", "latest"],
			options: { shell: false, windowsHide: true, env: expect.objectContaining({ CI: "1" }) },
		});
		expect(state.toolCacheCleared).toBe(1);
		await call(IPC_CHANNELS.CLAUDE_CODE_CHECK_VERSION);
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});

	it("reports the exit code with the start of what the installer said", async () => {
		state.toolInfo = installed;
		const pending = call(IPC_CHANNELS.CLAUDE_CODE_INSTALL_SILENT);
		await vi.waitFor(() => expect(state.child).not.toBeNull());
		state.child?.stderr.emit("data", Buffer.from(`  ${"x".repeat(600)}  `));
		state.child?.emit("close", 3);
		const result = await pending;
		expect(result.error).toBe(`Claude install exited with code 3: ${"x".repeat(500)}`);
	});

	it("falls back on stdout, then on 'unknown error', for the reason", async () => {
		state.toolInfo = installed;
		let pending = call(IPC_CHANNELS.CLAUDE_CODE_INSTALL_SILENT);
		await vi.waitFor(() => expect(state.child).not.toBeNull());
		state.child?.stdout.emit("data", Buffer.from("network down"));
		state.child?.emit("close", 1);
		expect((await pending).error).toBe("Claude install exited with code 1: network down");

		state.child = null;
		pending = call(IPC_CHANNELS.CLAUDE_CODE_INSTALL_SILENT);
		const retry = await vi.waitFor(() => {
			expect(state.child).not.toBeNull();
			return state.child;
		});
		retry?.emit("close", null);
		expect((await pending).error).toBe("Claude install exited with code null: unknown error");
	});

	it("fails when the installer cannot start", async () => {
		state.toolInfo = installed;
		const pending = call(IPC_CHANNELS.CLAUDE_CODE_INSTALL_SILENT);
		await vi.waitFor(() => expect(state.child).not.toBeNull());
		state.child?.emit("error", new Error("spawn EACCES"));
		expect(await pending).toEqual({ success: false, error: "spawn EACCES" });
	});

	it("kills an installer that runs for more than 5 minutes", async () => {
		vi.useFakeTimers();
		state.toolInfo = installed;
		const pending = call(IPC_CHANNELS.CLAUDE_CODE_INSTALL_SILENT);
		await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
		expect(state.child?.killedWith).toBe("SIGKILL");
		expect(await pending).toEqual({
			success: false,
			error: "Claude install timed out after 5 minutes",
		});
	});

	it("reports an unknown error when detection throws something that is not an Error", async () => {
		state.toolInfo = () => {
			throw "boom";
		};
		expect(await call(IPC_CHANNELS.CLAUDE_CODE_INSTALL_SILENT)).toEqual({
			success: false,
			error: "Unknown error",
		});
	});
});

describe("installing in a terminal", () => {
	it("runs the official script for a fresh install", async () => {
		const result = await call(IPC_CHANNELS.CLAUDE_CODE_INSTALL);
		expect(result).toEqual({
			success: true,
			data: { command: "curl -fsSL https://claude.ai/install.sh | bash -s -- latest" },
		});
		state.os = "win32";
		await call(IPC_CHANNELS.CLAUDE_CODE_INSTALL);
		expect(state.terminal).toEqual([
			"curl -fsSL https://claude.ai/install.sh | bash -s -- latest",
			"irm https://claude.ai/install.ps1 | iex",
		]);
	});

	it("updates the detected binary, quoted, after stopping running sessions", async () => {
		state.toolInfo = () => ({ found: true, version: "1.0.0", path: "/opt/my claude/claude", source: "x" });
		await call(IPC_CHANNELS.CLAUDE_CODE_INSTALL);
		state.os = "win32";
		state.toolInfo = () => ({ found: true, version: "1.0.0", source: "x" });
		await call(IPC_CHANNELS.CLAUDE_CODE_INSTALL);
		expect(state.terminal).toEqual([
			'pkill -x claude 2>/dev/null; sleep 1; "/opt/my claude/claude" install --force latest',
			"taskkill /IM claude.exe /F 2>nul; claude install --force latest",
		]);
	});

	it("takes a failed detection for a fresh install", async () => {
		state.toolInfo = () => {
			throw new Error("broken");
		};
		const { data } = await call<{ command: string }>(IPC_CHANNELS.CLAUDE_CODE_INSTALL);
		expect(data?.command).toContain("install.sh");
	});

	it("says why the terminal did not open", async () => {
		state.terminalFails = new Error("No supported terminal emulator found");
		expect(await call(IPC_CHANNELS.CLAUDE_CODE_INSTALL)).toEqual({
			success: false,
			error: "Failed to open terminal for installation: No supported terminal emulator found",
		});
		state.terminalFails = "nope" as unknown as Error;
		expect((await call(IPC_CHANNELS.CLAUDE_CODE_INSTALL)).error).toBe(
			"Failed to open terminal for installation: Unknown error",
		);
	});
});

describe("finding the installations", () => {
	type List = {
		installations: Array<{ path: string; version: string | null; source: string; isActive: boolean }>;
		activePath: string | null;
	};

	it("lists the configured path, the PATH, nvm and the usual folders once each", async () => {
		const configured = installCli("custom", "claude");
		const npmGlobal = installCli(".npm-global", "bin", "claude");
		const nvmNew = installCli(".nvm", "versions", "node", "v20.1.0", "bin", "claude");
		installCli(".nvm", "versions", "node", "v18.0.0", "bin", "other");
		mkdirSync(path.join(state.home, ".nvm", "versions", "node", "garbage"));
		const platformPath = installCli("platform", "claude");
		state.detection.nvmVersionsDir = path.join(state.home, ".nvm", "versions", "node");
		state.detection.platformPaths = [platformPath, path.join(state.home, "missing", "claude")];
		state.settings = { claudePath: configured };
		vi.stubEnv("ANTHROPIC_API_KEY", "sk-test-0000"); // pragma: allowlist secret
		state.exec = (file, args) => {
			if (file === "which") return `${configured}\n${npmGlobal}\n\n`;
			if (args[0] === "--version") return file === nvmNew ? "v20 build" : "2.0.0 (Claude Code)";
			return new Error("no");
		};
		const { data } = await call<List>(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
		expect(data?.activePath).toBe(configured);
		expect(data?.installations).toEqual([
			{ path: configured, version: "2.0.0", source: "user-config", isActive: true },
			{ path: npmGlobal, version: "2.0.0", source: "system-path", isActive: false },
			{ path: nvmNew, version: "v20 build", source: "nvm", isActive: false },
			{ path: platformPath, version: "2.0.0", source: "system-path", isActive: false },
		]);
		expect(state.execCalls[0]).toMatchObject({ file: configured, args: ["--version"] });
		expect(state.execCalls[0].options.env).toMatchObject({
			PATH: expect.stringMatching(new RegExp(`^${path.dirname(configured).replaceAll("\\", "\\\\")}${path.delimiter}`)),
		});
		// `--version` needs no account: no credential reaches it.
		expect(state.execCalls[0].options.env).not.toHaveProperty("ANTHROPIC_API_KEY");
		vi.unstubAllEnvs();
	});

	it("marks the first found active when none is configured, and lists Homebrew on macOS", async () => {
		state.os = "darwin";
		const brew = installCli("homebrew", "claude");
		state.detection.homebrewPaths = [brew];
		state.exec = (_file, args) => (args[0] === "--version" ? "1.0.1" : new Error("which failed"));
		const { data } = await call<List>(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
		expect(data).toEqual({
			activePath: brew,
			installations: [{ path: brew, version: "1.0.1", source: "homebrew", isActive: true }],
		});
	});

	it("accepts a binary that exists but does not answer, with an unknown version", async () => {
		const quiet = installCli(".yarn", "bin", "claude");
		const { data } = await call<List>(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
		expect(data?.installations).toEqual([
			{ path: quiet, version: "unknown", source: "system-path", isActive: true },
		]);
	});

	it("drops a binary that disappears while it is checked", async () => {
		const flaky = installCli(".claude", "local", "claude");
		state.exec = (file, args) => {
			if (file === flaky && args[0] === "--version") {
				state.vanished.add(flaky);
				return new Error("gone");
			}
			return new Error("no");
		};
		const { data } = await call<List>(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
		expect(data).toEqual({ installations: [], activePath: null });
	});

	it("refuses a path with shell metacharacters", async () => {
		const evil = installCli("a;b", "claude");
		state.settings = { claudePath: evil };
		const { data } = await call<List>(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
		expect(data?.installations).toEqual([]);
		expect(state.execCalls.some((c) => c.file === evil)).toBe(false);
	});

	it("skips an nvm folder that cannot be read", async () => {
		state.detection.nvmVersionsDir = installCli("not-a-dir");
		const { data } = await call<List>(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
		expect(data?.installations).toEqual([]);
	});

	it("says why the scan failed", async () => {
		state.detection = null as unknown as typeof state.detection;
		const result = await call(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/^Failed to scan Claude CLI installations: /);
	});

	describe("on Windows", () => {
		const cli = "C:\\Tools\\claude.exe";
		const cmd = "C:\\npm\\claude.cmd";

		beforeEach(() => {
			state.os = "win32";
			state.existing.add(cli);
			state.existing.add(cmd);
			vi.stubEnv("ComSpec", "C:\\Windows\\System32\\cmd.exe");
		});

		it("asks `where`, runs a .cmd through cmd.exe and an .exe directly", async () => {
			state.exec = (file, args) => {
				if (file === "where") return `${cli}\r\n${cmd}\r\n`;
				if (file === cli) return "1.0.2 (Claude Code)";
				if (file.endsWith("cmd.exe") && args[3] === `""${cmd}" --version"`) return "1.0.3";
				return new Error("no");
			};
			const { data } = await call<List>(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
			expect(data?.installations.map((i) => [path.basename(i.path), i.version])).toEqual([
				[path.basename(path.resolve(cli)), "1.0.2"],
				[path.basename(path.resolve(cmd)), "1.0.3"],
			]);
			const viaCmd = state.execCalls.find((c) => c.file.endsWith("cmd.exe"));
			expect(viaCmd).toMatchObject({
				args: ["/d", "/s", "/c", `""${cmd}" --version"`],
				options: { windowsVerbatimArguments: true },
			});
		});

		it("retries an .exe through cmd.exe, then PowerShell", async () => {
			state.exec = (file, args) => {
				if (file === "where") return cli;
				if (file.endsWith("powershell.exe")) {
					return Buffer.from(args[3], "base64").toString("utf16le").includes(cli)
						? "3.0.0"
						: new Error("bad script");
				}
				return new Error("exec failed");
			};
			const { data } = await call<List>(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
			expect(data?.installations[0]).toMatchObject({ version: "3.0.0" });
			expect(state.execCalls.map((c) => path.win32.basename(c.file))).toEqual([
				"where",
				"claude.exe",
				"cmd.exe",
				"powershell.exe",
			]);

			state.execCalls.length = 0;
			state.exec = (file, args) => {
				if (file === "where") return cli;
				if (file.endsWith("cmd.exe") && args[0] === "/d") return "3.0.1";
				return new Error("exec failed");
			};
			const second = await call<List>(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
			expect(second.data?.installations[0]).toMatchObject({ version: "3.0.1" });
		});

		it("finds cmd.exe and PowerShell under SystemRoot, or C:\\Windows", async () => {
			vi.stubEnv("ComSpec", "");
			vi.stubEnv("SystemRoot", "");
			state.exec = (file) => (file === "where" ? cli : new Error("exec failed"));
			await call(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
			expect(state.execCalls.slice(2).map((c) => c.file)).toEqual([
				path.join("C:\\Windows", "System32", "cmd.exe"),
				path.join("C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"),
			]);

			state.execCalls.length = 0;
			vi.stubEnv("SystemRoot", "D:\\Win");
			state.exec = (file) => (file === "where" ? cmd : new Error("exec failed"));
			await call(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
			expect(state.execCalls[1].file).toBe(path.join("D:\\Win", "System32", "cmd.exe"));
		});

		it("does not look for nvm or the Unix folders", async () => {
			state.detection.nvmVersionsDir = state.home;
			state.exec = () => new Error("no");
			await call(IPC_CHANNELS.CLAUDE_CODE_GET_INSTALLATIONS);
			expect(state.execCalls.map((c) => c.file)).toEqual(["where"]);
		});
	});
});

describe("choosing the active installation", () => {
	it("saves a detected installation in the settings and the tool cache", async () => {
		const cli = installCli("bin", "claude");
		state.detection.platformPaths = [cli];
		state.settings = { theme: "dark" };
		state.exec = (_file, args) => (args[0] === "--version" ? "1.0.0" : new Error("no"));
		const result = await call(IPC_CHANNELS.CLAUDE_CODE_SET_ACTIVE_PATH, cli);
		expect(result).toEqual({ success: true, data: { path: cli } });
		expect(state.writtenSettings[0]).toMatchObject({ theme: "dark", claudePath: cli });
		expect(state.toolConfig).toEqual([{ claudePath: cli }]);
	});

	it("refuses an unsafe, missing or undetected path, and runs none of them", async () => {
		const stray = installCli("Downloads", "claude");
		const refusals = [
			[path.join(state.home, "x;rm", "claude"), "contains potentially unsafe characters"],
			[path.join(state.home, "nothing-here"), "Claude CLI not found at specified path"],
			[stray, "Claude CLI not among the detected installations"],
		];
		for (const [cliPath, reason] of refusals) {
			const result = await call(IPC_CHANNELS.CLAUDE_CODE_SET_ACTIVE_PATH, cliPath);
			expect(result.success).toBe(false);
			expect(result.error).toContain(reason);
		}
		expect(state.execCalls.some((c) => c.file === stray)).toBe(false);
		expect(state.writtenSettings).toEqual([]);
	});

	it("refuses an installation that stopped answering since the scan", async () => {
		const cli = installCli("bin", "claude");
		state.detection.platformPaths = [cli];
		let checks = 0;
		state.exec = (file, args) => {
			if (file !== cli || args[0] !== "--version") return new Error("no");
			checks += 1;
			if (checks === 1) return "1.0.0";
			state.vanished.add(cli);
			return new Error("gone");
		};
		const result = await call(IPC_CHANNELS.CLAUDE_CODE_SET_ACTIVE_PATH, cli);
		expect(result.error).toContain("is not valid or not executable");
	});

	it("starts from the defaults when there is no settings file", async () => {
		const cli = installCli("bin", "claude");
		state.detection.platformPaths = [cli];
		state.settings = undefined as unknown as Record<string, unknown>;
		state.exec = (_file, args) => (args[0] === "--version" ? "1.0.0" : new Error("no"));
		await call(IPC_CHANNELS.CLAUDE_CODE_SET_ACTIVE_PATH, cli);
		expect(state.writtenSettings[0]).toMatchObject({ claudePath: cli });
	});
});

describe("signing a profile in", () => {
	const configDir = () => path.join(state.home, ".claude-profiles", "work");

	it("prepares the profile's folder and a login terminal id", async () => {
		vi.spyOn(Date, "now").mockReturnValue(1234);
		state.profiles.set("work", { id: "work", configDir: configDir() });
		const result = await call(IPC_CHANNELS.CLAUDE_PROFILE_AUTHENTICATE, "work");
		expect(result).toEqual({
			success: true,
			data: { terminalId: "claude-login-work-1234", configDir: configDir() },
		});
		expect(existsSync(configDir())).toBe(true);
	});

	it("uses ~/.claude for the default profile", async () => {
		state.profiles.set("default", { id: "default" });
		const { data } = await call(IPC_CHANNELS.CLAUDE_PROFILE_AUTHENTICATE, "default");
		expect(data?.configDir).toBe(path.join(state.home, ".claude"));
	});

	it("moves earlier credentials aside so /login asks again, replacing an older backup", async () => {
		state.profiles.set("work", { id: "work", configDir: configDir() });
		writeJson(path.join(configDir(), ".claude.json"), { oauthAccount: { emailAddress: "a@b.c" } });
		writeJson(path.join(configDir(), ".claude.json.bak"), { old: true });
		await call(IPC_CHANNELS.CLAUDE_PROFILE_AUTHENTICATE, "work");
		expect(existsSync(path.join(configDir(), ".claude.json"))).toBe(false);
		expect(JSON.parse(readFileSync(path.join(configDir(), ".claude.json.bak"), "utf-8"))).toEqual({
			oauthAccount: { emailAddress: "a@b.c" },
		});
	});

	it("leaves a .claude.json without credentials, or one it cannot read, where it is", async () => {
		state.profiles.set("work", { id: "work", configDir: configDir() });
		writeJson(path.join(configDir(), ".claude.json"), { theme: "dark" });
		await call(IPC_CHANNELS.CLAUDE_PROFILE_AUTHENTICATE, "work");
		expect(existsSync(path.join(configDir(), ".claude.json"))).toBe(true);

		writeJson(path.join(configDir(), ".claude.json"), "{not json");
		const result = await call(IPC_CHANNELS.CLAUDE_PROFILE_AUTHENTICATE, "work");
		expect(result.success).toBe(true);
		expect(readFileSync(path.join(configDir(), ".claude.json"), "utf-8")).toBe("{not json");
	});

	it("refuses an unknown profile or a folder outside the home folder", async () => {
		expect(await call(IPC_CHANNELS.CLAUDE_PROFILE_AUTHENTICATE, "ghost")).toEqual({
			success: false,
			error: "Profile not found: ghost",
		});
		const outside = path.join(tmpdir(), "elsewhere");
		state.profiles.set("evil", { id: "evil", configDir: outside });
		const result = await call(IPC_CHANNELS.CLAUDE_PROFILE_AUTHENTICATE, "evil");
		expect(result.error).toContain(`Invalid config directory path: ${outside}`);
		expect(existsSync(outside)).toBe(false);
	});

	it("says why the folder could not be prepared", async () => {
		const file = installCli("taken");
		state.profiles.set("work", { id: "work", configDir: path.join(file, "sub") });
		const result = await call(IPC_CHANNELS.CLAUDE_PROFILE_AUTHENTICATE, "work");
		expect(result.error).toMatch(/^Failed to prepare authentication: /);
	});
});

describe("verifying a profile's sign-in", () => {
	const configDir = () => path.join(state.home, ".claude-profiles", "work");
	const claudeJson = () => path.join(configDir(), ".claude.json");
	const backup = () => path.join(configDir(), ".claude.json.bak");
	const credentials = () => path.join(configDir(), ".credentials.json");

	beforeEach(() => {
		state.profiles.set("work", { id: "work", configDir: configDir() });
	});

	it("records the account, clears the stale caches and drops the backup", async () => {
		writeJson(claudeJson(), { oauthAccount: { emailAddress: "dev@example.com" } });
		writeJson(backup(), { old: true });
		const result = await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work");
		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({ authenticated: true, email: "dev@example.com" });
		expect(state.savedProfiles).toEqual([
			expect.objectContaining({ id: "work", isAuthenticated: true, email: "dev@example.com" }),
		]);
		expect(state.subscriptionUpdated).toEqual([configDir()]);
		expect(state.keychainCleared).toEqual([configDir()]);
		expect(state.usageCleared).toEqual(["work"]);
		expect(existsSync(backup())).toBe(false);
	});

	it("puts the earlier credentials back when the sign-in did not finish", async () => {
		writeJson(claudeJson(), { half: true });
		writeJson(backup(), { oauthAccount: { emailAddress: "old@example.com" } });
		const result = await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work");
		expect(result.data).toMatchObject({ authenticated: false });
		expect(JSON.parse(readFileSync(claudeJson(), "utf-8"))).toEqual({
			oauthAccount: { emailAddress: "old@example.com" },
		});
		expect(existsSync(backup())).toBe(false);
		expect(state.savedProfiles).toEqual([]);
	});

	it("restores the backup when no .claude.json was written", async () => {
		writeJson(backup(), { oauthAccount: { emailAddress: "old@example.com" } });
		await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work");
		expect(existsSync(claudeJson())).toBe(true);
	});

	it("keeps going when the backup cannot be restored", async () => {
		mkdirSync(path.join(backup(), "inner"), { recursive: true });
		mkdirSync(path.join(claudeJson(), "inner"), { recursive: true });
		state.vanished.add(claudeJson());
		const result = await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work");
		expect(result.success).toBe(true);
	});

	it("keeps the backup when it cannot be removed after a sign-in", async () => {
		writeJson(claudeJson(), { oauthAccount: { emailAddress: "dev@example.com" } });
		mkdirSync(path.join(backup(), "inner"), { recursive: true });
		const result = await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work");
		expect(result.data).toMatchObject({ authenticated: true });
		expect(existsSync(backup())).toBe(true);
	});

	it("reads .credentials.json on Linux in each of its shapes", async () => {
		writeJson(credentials(), { claudeAiOauth: { email: "a@x.io" } });
		expect((await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work")).data).toMatchObject({
			authenticated: true,
			email: "a@x.io",
		});
		writeJson(credentials(), { claudeAiOauth: { emailAddress: "b@x.io" } });
		expect((await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work")).data).toMatchObject({
			email: "b@x.io",
		});
		writeJson(credentials(), { oauthAccount: { emailAddress: "c@x.io" } });
		expect((await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work")).data).toMatchObject({
			email: "c@x.io",
		});
		for (const shape of [{ accessToken: "t" }, { refreshToken: "r" }, { token: "t" }]) {
			writeJson(credentials(), shape);
			const { data } = await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work");
			expect(data).toMatchObject({ authenticated: true });
			expect(data?.email).toBeUndefined();
		}
		writeJson(credentials(), { other: 1 });
		expect((await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work")).data).toMatchObject({
			authenticated: false,
		});
	});

	it("does not read .credentials.json on macOS", async () => {
		state.os = "darwin";
		writeJson(credentials(), { claudeAiOauth: { email: "a@x.io" } });
		expect((await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work")).data).toMatchObject({
			authenticated: false,
		});
	});

	it("falls back on the Windows Credential Manager", async () => {
		state.os = "win32";
		state.keychain = { token: "tok", email: "w@x.io" };
		expect((await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work")).data).toMatchObject({
			authenticated: true,
			email: "w@x.io",
		});
		state.keychain = { token: "tok", email: null };
		const { data } = await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work");
		expect(data).toMatchObject({ authenticated: true });
		expect(data?.email).toBeUndefined();
		state.keychain = { token: null, email: null };
		expect((await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work")).data).toMatchObject({
			authenticated: false,
		});
	});

	it("is not signed in with an unreadable file or a folder outside the home folder", async () => {
		writeJson(claudeJson(), "{broken");
		expect((await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work")).data).toMatchObject({
			authenticated: false,
		});
		state.profiles.set("evil", { id: "evil", configDir: "/etc" });
		expect((await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "evil")).data).toMatchObject({
			authenticated: false,
		});
	});

	it("records a sign-in without an email", async () => {
		writeJson(credentials(), { accessToken: "t" });
		state.profiles.set("work", { id: "work", configDir: configDir(), email: "kept@x.io" });
		await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work");
		expect(state.savedProfiles[0]).toMatchObject({ email: "kept@x.io", isAuthenticated: true });
	});

	it("uses ~/.claude for the default profile", async () => {
		state.profiles.set("default", { id: "default" });
		writeJson(path.join(state.home, ".claude", ".claude.json"), {
			oauthAccount: { emailAddress: "me@x.io" },
		});
		expect((await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "default")).data).toMatchObject({
			email: "me@x.io",
		});
		expect(state.keychainCleared).toEqual([path.join(state.home, ".claude")]);
	});

	it("refuses an unknown profile and reports a failing store", async () => {
		expect(await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "ghost")).toEqual({
			success: false,
			error: "Profile not found: ghost",
		});
		state.profiles.get = () => {
			throw new Error("store locked");
		};
		expect(await call(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH, "work")).toEqual({
			success: false,
			error: "Failed to verify authentication: store locked",
		});
	});
});

describe("reading usage", () => {
	it("asks the named provider, else gives the active profile's usage", async () => {
		expect(await call(IPC_CHANNELS.USAGE_GET, "openai")).toEqual({
			success: true,
			data: { provider: "openai" },
		});
		expect(await call(IPC_CHANNELS.USAGE_GET)).toEqual({ success: true, data: null });
		state.usage.current = { percent: 40 };
		expect(await call(IPC_CHANNELS.USAGE_GET)).toEqual({ success: true, data: { percent: 40 } });
	});

	it("reports a provider that fails", async () => {
		state.usage.byProvider = () => {
			throw new Error("401");
		};
		expect(await call(IPC_CHANNELS.USAGE_GET, "claude")).toEqual({
			success: false,
			error: "Error: 401",
		});
	});
});
