/**
 * The Copilot CLI IPC handlers: version check, silent install, the
 * installations found on the machine, the active path and the auth status.
 *
 * Replaced seams: the process launcher (`execFile` answers what a test
 * sets, `spawn` hands back a child the test drives), which OS this is, the
 * CLI detection of cli-tool-manager, the settings file and GitHub's release
 * API (`fetch`). The `gh` executables are real files in a temporary folder.
 *
 * Each test loads a fresh module, so the latest-release cache starts empty.
 */

import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
type ExecAnswer = string | { stdout: string; stderr?: string } | Error;
type Child = EventEmitter & {
	stdout: EventEmitter;
	stderr: EventEmitter;
	kill: (signal: string) => void;
	killedWith?: string;
};

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	windows: false,
	execCalls: [] as Array<{ file: string; args: string[]; options: Record<string, unknown> }>,
	exec: (_file: string, _args: string[]): ExecAnswer => new Error("not found"),
	spawned: [] as Array<{ cmd: string; args: string[]; options: Record<string, unknown> }>,
	children: [] as Child[],
	tools: {} as Record<string, Record<string, unknown> | Error>,
	toolPath: "gh" as string | Error,
	cacheCleared: 0,
	toolConfig: [] as Record<string, unknown>[],
	settings: {} as Record<string, unknown> | Error,
	written: [] as Record<string, unknown>[],
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: Handler) => {
			state.handlers.set(channel, handler);
		},
	},
}));

vi.mock("node:child_process", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:child_process")>();
	const execFile = (
		file: string,
		args: string[],
		options: Record<string, unknown>,
		callback: (error: Error | null, result?: { stdout: string; stderr: string }) => void,
	) => {
		state.execCalls.push({ file, args, options });
		const answer = state.exec(file, args);
		setImmediate(() => {
			if (answer instanceof Error) callback(answer);
			else if (typeof answer === "string") callback(null, { stdout: answer, stderr: "" });
			else callback(null, { stdout: answer.stdout, stderr: answer.stderr ?? "" });
		});
	};
	const spawn = (cmd: string, args: string[], options: Record<string, unknown>) => {
		state.spawned.push({ cmd, args, options });
		const child = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
			kill(signal: string) {
				child.killedWith = signal;
			},
		}) as Child;
		state.children.push(child);
		return child;
	};
	return { ...real, execFile, spawn, default: { ...real, execFile, spawn } };
});

vi.mock("../../platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../platform")>()),
	isWindows: () => state.windows,
}));

vi.mock("../../env-utils", () => ({ getAugmentedEnv: () => ({ PATH: "/usr/bin" }) }));

vi.mock("../../cli-tool-manager", () => {
	const info = (tool: string) => {
		const answer = state.tools[tool] ?? { found: false, source: "fallback" };
		if (answer instanceof Error || typeof answer === "string") throw answer;
		return answer;
	};
	return {
		getToolInfo: info,
		getToolPath: () => {
			if (state.toolPath instanceof Error) throw state.toolPath;
			return state.toolPath;
		},
		clearToolCache: () => {
			state.cacheCleared++;
		},
		updateToolConfig: (config: Record<string, unknown>) => {
			state.toolConfig.push(config);
		},
	};
});

vi.mock("../../settings-utils", () => ({
	readSettingsFile: () => {
		if (state.settings instanceof Error) throw state.settings;
		return { ...state.settings };
	},
	writeSettingsFile: (settings: Record<string, unknown>) => {
		state.written.push(settings);
	},
}));

import { IPC_CHANNELS } from "../../../shared/constants";

let root: string;

async function loadHandlers(): Promise<void> {
	vi.resetModules();
	state.handlers.clear();
	const { registerCopilotCliHandlers } = await import("../copilot-cli-handlers");
	registerCopilotCliHandlers();
}

function call(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`No handler for ${channel}`);
	return handler({}, ...args) as Promise<Record<string, unknown>>;
}

/** An executable file standing for one `gh` install. */
function ghAt(...parts: string[]): string {
	const target = path.join(root, ...parts);
	mkdirSync(path.dirname(target), { recursive: true });
	writeFileSync(target, "");
	return target;
}

function failure(message: string, output: { stdout?: string; stderr?: string } = {}): Error {
	return Object.assign(new Error(message), output);
}

/** `gh` answers: its version, then the copilot extension's. */
function copilotAnswers(versions: Record<string, string | null>) {
	return (file: string, args: string[]): ExecAnswer => {
		if (!(file in versions)) return new Error(`spawn ${file} ENOENT`);
		const version = versions[file];
		if (args[0] === "--version") return `gh version 2.62.0 (2026-10-01)\n`;
		if (args.join(" ") === "copilot --version") {
			return version ? `GitHub Copilot CLI ${version}\n` : "GitHub Copilot CLI\n";
		}
		return new Error(`unexpected ${args.join(" ")}`);
	};
}

beforeEach(async () => {
	root = mkdtempSync(path.join(tmpdir(), "copilot-cli-"));
	Object.assign(state, {
		windows: false,
		execCalls: [],
		exec: () => new Error("not found"),
		spawned: [],
		children: [],
		tools: {},
		toolPath: "gh",
		cacheCleared: 0,
		toolConfig: [],
		settings: {},
		written: [],
	});
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	await loadHandlers();
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	rmSync(root, { recursive: true, force: true });
});

describe("COPILOT_CLI_CHECK_VERSION", () => {
	const check = () => call(IPC_CHANNELS.COPILOT_CLI_CHECK_VERSION);
	const installed = { found: true, version: "1.0.0", path: "/usr/bin/gh", source: "system-path" };

	it("compares the installed extension with the latest stable release from gh api", async () => {
		state.tools = { copilot: installed, gh: { found: true, version: "2.62.0" } };
		state.exec = () => '"v1.2.0"\n';
		expect(await check()).toEqual({
			success: true,
			data: {
				installed: "1.0.0",
				ghVersion: "2.62.0",
				isOutdated: true,
				path: "/usr/bin/gh",
				detectionResult: installed,
			},
		});
		expect(state.execCalls[0].args).toEqual([
			"api",
			"repos/github/copilot-cli/releases",
			"--jq",
			"[.[] | select(.prerelease == false) | .tag_name] | .[0]",
		]);
	});

	it("asks GitHub over HTTPS when gh cannot, skipping prereleases", async () => {
		state.tools = { copilot: { ...installed, version: "v1.1.0" }, gh: new Error("gone") };
		state.exec = () => failure("gh: not logged in");
		const fetch = vi.fn(async () =>
			Response.json([
				{ tag_name: "v2.0.0-rc.1", prerelease: true },
				{ tag_name: "v1.1.0", prerelease: false },
			]),
		);
		vi.stubGlobal("fetch", fetch);
		const { data } = await check();
		expect(data).toMatchObject({ installed: "v1.1.0", ghVersion: null, isOutdated: false });
		expect(fetch).toHaveBeenCalledWith(
			"https://api.github.com/repos/github/copilot-cli/releases",
			expect.objectContaining({
				headers: expect.objectContaining({ "User-Agent": "WorkPilot-AI" }),
			}),
		);
	});

	it("says nothing is outdated when no release can be read", async () => {
		state.tools = { copilot: installed, gh: { found: false } };
		state.exec = () => "null\n";
		vi.stubGlobal("fetch", vi.fn(async () => Response.json({ message: "rate limited" })));
		expect((await check()).data).toMatchObject({ isOutdated: false, ghVersion: null });
		expect(console.warn).toHaveBeenCalledWith(
			"[Copilot CLI] Could not check the latest stable release (gh api: no stable release; HTTPS: no stable release); next try in 5 min.",
		);
	});

	it("reports an install it cannot compare, and no install at all", async () => {
		state.exec = () => "v1.2.0";
		state.tools = { copilot: { ...installed, version: "not-semver" } };
		expect((await check()).data).toMatchObject({ installed: "not-semver", isOutdated: false });

		state.tools = { copilot: { found: false } };
		expect((await check()).data).toMatchObject({ installed: null, isOutdated: false });
		state.tools = { copilot: { found: true } };
		expect((await check()).data).toMatchObject({ installed: null });
	});

	it("answers two calls at once with one lookup", async () => {
		state.tools = { copilot: installed };
		state.exec = () => "v1.0.0";
		const [a, b] = await Promise.all([check(), check()]);
		expect(a).toEqual(b);
		expect(state.execCalls).toHaveLength(1);
	});

	it("reports a detection that failed", async () => {
		state.tools = { copilot: new Error("cache corrupt") };
		expect(await check()).toEqual({
			success: false,
			error: "Failed to check Copilot CLI version: Detection failed: cache corrupt",
		});
		state.tools = { copilot: "boom" as unknown as Error };
		expect((await check()).error).toBe(
			"Failed to check Copilot CLI version: Detection failed: Unknown error",
		);
	});
});

describe("COPILOT_CLI_INSTALL_SILENT", () => {
	const install = () => call(IPC_CHANNELS.COPILOT_CLI_INSTALL_SILENT);
	const gh = { found: true, path: "/usr/bin/gh", version: "2.62.0" };

	async function started(index = 0): Promise<Child> {
		await vi.waitFor(() => expect(state.children[index]).toBeDefined());
		return state.children[index];
	}

	it("needs the GitHub CLI", async () => {
		expect(await install()).toEqual({
			success: false,
			error: "gh_missing: GitHub CLI (gh) is required to install or update Copilot.",
		});
		state.tools = { gh: { found: true } };
		expect((await install()).success).toBe(false);
		expect(state.spawned).toEqual([]);
	});

	it("updates an installed extension without a shell and clears the caches", async () => {
		state.tools = { gh, copilot: { found: true, version: "1.0.0" } };
		const pending = install();
		const child = await started();
		child.stdout.emit("data", Buffer.from("updated "));
		child.stderr.emit("data", Buffer.from("warn"));
		child.emit("close", 0);
		expect(await pending).toEqual({
			success: true,
			data: { stdout: "updated ", stderr: "warn" },
		});
		expect(state.spawned[0]).toEqual({
			cmd: "/usr/bin/gh",
			args: ["copilot", "update"],
			options: { shell: false, windowsHide: true, env: { PATH: "/usr/bin", CI: "1" } },
		});
		expect(state.cacheCleared).toBe(1);
	});

	it("installs when no extension is found, and says how it failed", async () => {
		state.tools = { gh, copilot: new Error("no cache") };
		let pending = install();
		let child = await started();
		child.stderr.emit("data", Buffer.from(`  ${"x".repeat(600)}  `));
		child.emit("close", 1);
		expect(state.spawned[0].args).toEqual(["copilot", "install"]);
		expect((await pending).error).toBe(`gh copilot install exited with code 1: ${"x".repeat(500)}`);

		state.tools = { gh, copilot: { found: false } };
		pending = install();
		child = await started(1);
		child.stdout.emit("data", Buffer.from("only stdout"));
		child.emit("close", 2);
		expect((await pending).error).toBe("gh copilot install exited with code 2: only stdout");

		pending = install();
		child = await started(2);
		child.emit("close", null);
		expect((await pending).error).toBe("gh copilot install exited with code null: unknown error");
	});

	it("retries twice a package folder another Copilot holds, then says so", async () => {
		vi.useFakeTimers();
		state.tools = { gh };
		const locked = "EPERM: operation not permitted, rename 'C:\\Users\\me\\.copilot\\pkg\\a'";
		const pending = install();
		for (let attempt = 0; attempt < 3; attempt++) {
			const child = await started(attempt);
			child.stderr.emit("data", Buffer.from(locked));
			child.emit("close", 1);
			if (attempt < 2) {
				await vi.advanceTimersByTimeAsync(1499);
				expect(state.children).toHaveLength(attempt + 1);
				await vi.advanceTimersByTimeAsync(1);
			}
		}
		const result = await pending;
		expect(result.success).toBe(false);
		expect(String(result.error)).toMatch(/^copilot_pkg_locked: /);
		expect(state.spawned).toHaveLength(3);
	});

	it("succeeds when the lock is gone on the retry", async () => {
		vi.useFakeTimers();
		state.tools = { gh };
		const pending = install();
		let child = await started(0);
		child.stdout.emit("data", Buffer.from("Error: EPERM rename ~/.copilot/pkg/x"));
		child.emit("close", 1);
		await vi.advanceTimersByTimeAsync(1500);
		child = await started(1);
		child.emit("close", 0);
		expect((await pending).success).toBe(true);
	});

	it("reports a launcher that failed and an install that never ends", async () => {
		state.tools = { gh };
		let pending = install();
		(await started(0)).emit("error", new Error("spawn EACCES"));
		expect(await pending).toEqual({ success: false, error: "spawn EACCES" });

		vi.useFakeTimers();
		pending = install();
		const child = await started(1);
		await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
		expect(await pending).toEqual({
			success: false,
			error: "gh copilot install timed out after 5 minutes",
		});
		expect(child.killedWith).toBe("SIGKILL");
	});

	it("reports a detection that threw something other than an error", async () => {
		state.tools = { gh: "odd" as unknown as Error };
		expect(await install()).toEqual({ success: false, error: "Unknown error" });
	});
});

describe("COPILOT_CLI_GET_INSTALLATIONS", () => {
	const list = () => call(IPC_CHANNELS.COPILOT_CLI_GET_INSTALLATIONS);

	it("lists each gh with the extension once, the configured one active", async () => {
		const user = ghAt("user", "gh");
		const detected = ghAt("detected", "gh");
		const bare = ghAt("bare", "gh");
		state.settings = { copilotPath: user };
		state.tools = { gh: { found: true, path: detected, source: "homebrew" } };
		const versions = copilotAnswers({ [user]: "1.0.0", [detected]: "1.1.0", [bare]: null });
		state.exec = (file, args) =>
			file === "which"
				? `${detected}\n${bare}\n${path.join(root, "gone", "gh")}\n\n`
				: versions(file, args);
		expect(await list()).toEqual({
			success: true,
			data: {
				activePath: user,
				installations: [
					{ path: user, version: "1.0.0", ghVersion: "2.62.0", source: "user-config", isActive: true },
					{ path: detected, version: "1.1.0", ghVersion: "2.62.0", source: "homebrew", isActive: false },
				],
			},
		});
		expect(state.execCalls.find((c) => c.file === "which")?.args).toEqual(["-a", "gh"]);
	});

	it("makes the first one active when none is configured", async () => {
		const found = ghAt("bin", "gh");
		state.tools = { gh: new Error("detection crashed") };
		const versions = copilotAnswers({ [found]: "1.0.0" });
		state.exec = (file, args) => {
			if (file === "where") return `${found}\r\n`;
			if (args[0] === "--version") return new Error("gh --version crashed");
			return versions(file, args);
		};
		state.windows = true;
		expect((await list()).data).toEqual({
			activePath: found,
			installations: [
				{ path: found, version: "1.0.0", ghVersion: null, source: "system-path", isActive: true },
			],
		});
	});

	it("never runs a Windows path with shell characters, and finds nothing without which", async () => {
		state.windows = true;
		const odd = ghAt("a&b", "gh");
		state.settings = { copilotPath: odd };
		expect((await list()).data).toEqual({ activePath: odd, installations: [] });
		expect(state.execCalls.map((c) => c.file)).toEqual(["where"]);
		expect(console.warn).toHaveBeenCalledWith(
			"[Copilot CLI] Validation failed:",
			`gh CLI path failed security validation: ${odd}`,
		);
	});

	it("reports settings it cannot read", async () => {
		state.settings = new Error("settings unreadable");
		expect(await list()).toEqual({
			success: false,
			error: "Failed to scan Copilot CLI installations: settings unreadable",
		});
	});
});

describe("COPILOT_CLI_SET_ACTIVE_PATH", () => {
	const setActive = (value: string) => call(IPC_CHANNELS.COPILOT_CLI_SET_ACTIVE_PATH, value);

	it("refuses a path with shell characters, a missing one, and one it did not find", async () => {
		expect((await setActive("/usr/bin/gh;rm")).error).toBe(
			"Failed to set active Copilot CLI path: Invalid path: contains potentially unsafe characters",
		);
		expect((await setActive(path.join(root, "gone"))).error).toBe(
			"Failed to set active Copilot CLI path: gh CLI not found at specified path",
		);
		const stray = ghAt("stray", "gh");
		state.exec = copilotAnswers({ [stray]: "1.0.0" });
		expect((await setActive(stray)).error).toBe(
			"Failed to set active Copilot CLI path: gh CLI not among the detected installations",
		);
		// The path the renderer named is never run
		expect(state.execCalls.map((c) => c.file)).toEqual(["which"]);
		expect(state.written).toEqual([]);
	});

	it("saves a detected installation and tells the tool manager", async () => {
		const found = ghAt("bin", "gh");
		state.tools = { gh: { found: true, path: found, source: "system-path" } };
		state.settings = { theme: "dark" };
		state.exec = copilotAnswers({ [found]: "1.0.0" });
		expect(await setActive(found)).toEqual({ success: true, data: { path: found } });
		expect(state.written[0]).toMatchObject({ theme: "dark", copilotPath: found });
		expect(state.toolConfig).toEqual([{ copilotPath: found }]);
	});

	it("refuses an installation that lost its extension since the scan", async () => {
		const found = ghAt("bin", "gh");
		state.tools = { gh: { found: true, path: found, source: "system-path" } };
		let scans = 0;
		const versions = copilotAnswers({ [found]: "1.0.0" });
		state.exec = (file, args) => {
			if (args.join(" ") === "copilot --version" && ++scans > 1) return failure("unknown command");
			return versions(file, args);
		};
		expect((await setActive(found)).error).toBe(
			"Failed to set active Copilot CLI path: gh CLI at specified path does not have copilot extension or is not valid",
		);
	});
});

describe("Copilot auth", () => {
	const loggedIn = "github.com\n  ✓ Logged in to github.com account octo (keyring)\n";

	function answers(auth: ExecAnswer, copilot: ExecAnswer) {
		state.exec = (_file, args) => (args[0] === "auth" ? auth : copilot);
	}

	it("is authenticated when gh is logged in and the extension answers", async () => {
		answers({ stdout: "", stderr: loggedIn }, "GitHub Copilot CLI 1.0.0");
		expect(await call(IPC_CHANNELS.COPILOT_CLI_CHECK_AUTH)).toEqual({
			success: true,
			data: { authenticated: true, username: "octo" },
		});
		expect(await call(IPC_CHANNELS.COPILOT_CLI_GET_STATUS)).toEqual({
			success: true,
			data: { available: true, isAuth: true, username: "octo" },
		});
	});

	it("is not when gh says nobody is logged in", async () => {
		answers(failure("exit 1", { stderr: "You are not logged into any GitHub hosts." }), "");
		expect((await call(IPC_CHANNELS.COPILOT_CLI_CHECK_AUTH)).data).toEqual({
			authenticated: false,
		});
		answers(failure("exit 1", {}), "");
		expect((await call(IPC_CHANNELS.COPILOT_CLI_CHECK_AUTH)).data).toEqual({
			authenticated: false,
		});
		expect(console.warn).toHaveBeenCalledWith("[Copilot CLI] Auth check error:", "exit 1");
	});

	it("reads the account from a failing status that still names it", async () => {
		answers(failure("exit 1", { stdout: loggedIn, stderr: "token expired soon" }), "GitHub Copilot CLI");
		expect((await call(IPC_CHANNELS.COPILOT_CLI_CHECK_AUTH)).data).toEqual({
			authenticated: true,
			username: "octo",
		});
	});

	it("is not without an account name, or when the extension does not answer", async () => {
		answers("Logged in", "GitHub Copilot CLI");
		expect((await call(IPC_CHANNELS.COPILOT_CLI_CHECK_AUTH)).data).toEqual({
			authenticated: false,
		});
		answers(loggedIn, failure("unknown command \"copilot\""));
		expect((await call(IPC_CHANNELS.COPILOT_CLI_CHECK_AUTH)).data).toEqual({
			authenticated: false,
			username: "octo",
		});
		answers(loggedIn, "gh version 2.62.0");
		expect((await call(IPC_CHANNELS.COPILOT_CLI_GET_STATUS)).data).toEqual({
			available: true,
			isAuth: false,
			username: "octo",
		});
	});

	it("reports no gh at all", async () => {
		state.toolPath = "";
		expect(await call(IPC_CHANNELS.COPILOT_CLI_GET_STATUS)).toEqual({
			success: true,
			data: { available: false },
		});
		state.toolPath = new Error("tool manager not ready");
		expect(await call(IPC_CHANNELS.COPILOT_CLI_GET_STATUS)).toEqual({
			success: true,
			data: { available: false },
		});
		expect(await call(IPC_CHANNELS.COPILOT_CLI_CHECK_AUTH)).toEqual({
			success: false,
			error: "Failed to check Copilot CLI auth: tool manager not ready",
		});
	});
});
