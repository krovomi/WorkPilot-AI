/**
 * The credential IPC handlers: usage data, provider checks, the Codex CLI
 * version and its background update, the configured providers file.
 *
 * Stand-ins: the credential manager (its own tests), the process launcher
 * (`execFile` for `--version` and `which`, `spawn` for the package managers),
 * which OS this is, and npm (`fetch`). Install layouts that the update reads
 * (a pnpm or npm global folder behind a link) are real folders and links in a
 * temporary home. Windsurf detection has its own file
 * (credential-windsurf-detect.test.ts).
 */

import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";

type Run = { code: number | null; stdout?: string; stderr?: string } | Error | "hang";

const state = vi.hoisted(() => ({
	handlers: new Map<string, (event: unknown, ...args: unknown[]) => unknown>(),
	os: "linux" as "linux" | "win32",
	home: "",
	appPath: "",
	existing: new Set<string>(),
	exec: (_file: string, _args: string[], _options: Record<string, unknown>): string | Error =>
		new Error("not found"),
	execCalls: [] as Array<{ file: string; args: string[] }>,
	run: (_cmd: string, _args: string[]): Run => ({ code: 0 }),
	spawned: [] as Array<{ cmd: string; args: string[]; options: Record<string, unknown> }>,
	killed: [] as string[],
	manager: {} as Record<string, (...args: unknown[]) => unknown>,
}));

vi.mock("electron", () => ({
	app: { getAppPath: () => state.appPath, getPath: () => state.appPath },
	ipcMain: {
		handle: (channel: string, handler: (event: unknown, ...args: unknown[]) => unknown) =>
			state.handlers.set(channel, handler),
	},
}));

vi.mock("../../services/credential-manager", () => ({
	credentialManager: new Proxy(
		{},
		{ get: (_target, name: string) => (...args: unknown[]) => state.manager[name]?.(...args) },
	),
}));

vi.mock("../../windsurf-detected-token", () => ({
	detectWindsurfAccount: async () => ({ detected: false }),
	saveDetectedWindsurfToken: async () => ({ success: false }),
}));

vi.mock("../../platform", () => ({ isWindows: () => state.os === "win32" }));

vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	const homedir = () => state.home;
	return { ...actual, homedir, default: { ...actual, homedir } };
});

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const existsSync = (p: string) => state.existing.has(p) || actual.existsSync(p);
	return { ...actual, existsSync, default: { ...actual, existsSync } };
});

vi.mock("node:child_process", () => {
	const execFile = (file: string, ...rest: unknown[]) => {
		const callback = rest.pop() as (error: Error | null, out?: unknown) => void;
		const args = Array.isArray(rest[0]) ? (rest.shift() as string[]) : [];
		const options = (rest[0] ?? {}) as Record<string, unknown>;
		state.execCalls.push({ file, args });
		const answer = state.exec(file, args, options);
		queueMicrotask(() =>
			answer instanceof Error ? callback(answer) : callback(null, { stdout: answer, stderr: "" }),
		);
	};
	const spawn = (cmd: string, args: string[], options: Record<string, unknown>) => {
		state.spawned.push({ cmd, args, options });
		const child = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
			kill: (signal: string) => {
				state.killed.push(signal);
			},
		});
		const outcome = state.run(cmd, args);
		queueMicrotask(() => {
			if (outcome === "hang") return;
			if (outcome instanceof Error) {
				child.emit("error", outcome);
				return;
			}
			if (outcome.stdout) child.stdout.emit("data", Buffer.from(outcome.stdout));
			if (outcome.stderr) child.stderr.emit("data", Buffer.from(outcome.stderr));
			child.emit("close", outcome.code);
		});
		return child;
	};
	return { execFile, spawn, default: { execFile, spawn } };
});

const fetchMock = vi.fn();

function npmLatest(version: string | null): void {
	fetchMock.mockImplementation(async () =>
		version === null
			? { ok: false, status: 503, json: async () => ({}) }
			: { ok: true, status: 200, json: async () => ({ version }) },
	);
}

function call<T>(channel: string, ...args: unknown[]): Promise<T> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return Promise.resolve(handler({}, ...args) as T);
}

/** `codex --version` answers `version` through the shell. */
function codexAt(version: string): void {
	state.exec = (file, args) => {
		if (file === "codex --version") return `codex-cli ${version}`;
		if (file === "which" && args[0] === "codex") return new Error("no codex");
		return new Error("not found");
	};
}

beforeEach(async () => {
	state.handlers.clear();
	state.os = "linux";
	state.home = mkdtempSync(path.join(tmpdir(), "cred-home-"));
	state.appPath = mkdtempSync(path.join(tmpdir(), "cred-app-"));
	state.existing.clear();
	state.exec = () => new Error("not found");
	state.execCalls.length = 0;
	state.run = () => ({ code: 0 });
	state.spawned.length = 0;
	state.killed.length = 0;
	state.manager = {};
	fetchMock.mockReset();
	npmLatest(null);
	vi.stubGlobal("fetch", fetchMock);
	vi.stubEnv("PNPM_HOME", "");
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.resetModules();
	const { registerCredentialHandlers } = await import("../credential-handlers");
	registerCredentialHandlers();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(state.home, { recursive: true, force: true });
	rmSync(state.appPath, { recursive: true, force: true });
});

describe("the credential manager's channels", () => {
	it("hand the renderer's choice and checks to the manager", async () => {
		const seen: unknown[] = [];
		state.manager.setActiveProvider = async (...args) => {
			seen.push(args);
		};
		state.manager.validateActiveCredentials = async () => true;
		state.manager.testProvider = async (provider) => ({ success: true, message: `ok ${provider}` });
		state.manager.checkClaudeOAuthStatusPublic = async () => ({ isAuthenticated: true, profileName: "Work" });

		await call(IPC_CHANNELS.CREDENTIAL_SET_ACTIVE, "openai", "api_key", "p1");
		expect(seen).toEqual([["openai", "api_key", "p1"]]);
		expect(await call(IPC_CHANNELS.CREDENTIAL_VALIDATE)).toBe(true);
		expect(await call(IPC_CHANNELS.CREDENTIAL_TEST_PROVIDER, "mistral")).toEqual({
			success: true,
			message: "ok mistral",
		});
		expect(await call(IPC_CHANNELS.CREDENTIAL_CHECK_CLAUDE_OAUTH)).toEqual({
			isAuthenticated: true,
			profileName: "Work",
		});
	});

	it("give every provider's usage as a plain object", async () => {
		state.manager.getAllUsageData = () =>
			new Map([
				["claude", { provider: "claude", usagePercent: 10 }],
				["openai", { provider: "openai", usagePercent: 20 }],
			]);
		expect(await call(IPC_CHANNELS.USAGE_GET_ALL_DATA)).toEqual({
			claude: { provider: "claude", usagePercent: 10 },
			openai: { provider: "openai", usagePercent: 20 },
		});
	});
});

describe("a provider's usage", () => {
	it("is the cached figure, or nothing", async () => {
		let cached: unknown = { provider: "openai", usagePercent: 5 };
		state.manager.getUsageData = () => cached;
		expect(await call(IPC_CHANNELS.USAGE_GET_DATA, "openai")).toEqual(cached);
		cached = undefined;
		expect(await call(IPC_CHANNELS.USAGE_GET_DATA, "openai")).toBeNull();
	});

	it("comes from the Windsurf API first, the cache only when the API has nothing or fails", async () => {
		const cached = { provider: "windsurf", usagePercent: 99 };
		const live = { provider: "windsurf", usagePercent: 12 };
		let api: () => Promise<unknown> = async () => live;
		state.manager.getUsageData = () => cached;
		state.manager.fetchWindsurfUsage = () => api();

		expect(await call(IPC_CHANNELS.USAGE_GET_DATA, "windsurf")).toEqual(live);
		api = async () => null;
		expect(await call(IPC_CHANNELS.USAGE_GET_DATA, "windsurf")).toEqual(cached);
		api = async () => {
			throw new Error("offline");
		};
		expect(await call(IPC_CHANNELS.USAGE_GET_DATA, "windsurf")).toEqual(cached);
		state.manager.getUsageData = () => undefined;
		expect(await call(IPC_CHANNELS.USAGE_GET_DATA, "windsurf")).toBeNull();
	});
});

describe("the Codex CLI status", () => {
	type Status = { isAuthenticated: boolean; version?: string; latest?: string; isOutdated?: boolean };

	beforeEach(() => {
		state.manager.checkOpenAICodexOAuthStatusPublic = async () => ({ isAuthenticated: true });
	});

	it("says the installed version is behind npm's latest", async () => {
		codexAt("0.40.1");
		npmLatest("0.41.0");
		expect(await call<Status>(IPC_CHANNELS.CREDENTIAL_CHECK_OPENAI_CODEX_OAUTH)).toEqual({
			isAuthenticated: true,
			version: "0.40.1",
			latest: "0.41.0",
			isOutdated: true,
		});
		expect(fetchMock).toHaveBeenCalledWith(
			"https://registry.npmjs.org/@openai/codex/latest",
			expect.anything(),
		);
	});

	it.each([
		["0.41.0", "v0.41.0", false],
		["1.2.0", "1.1.9", false],
		["0.41.0", "0.41.0-beta.2", false],
		["1.0.0", "1.0.1", true],
		["2.0.0", "10.0.0", true],
	])("compares %s with %s numerically (outdated: %s)", async (installed, latest, outdated) => {
		codexAt(installed);
		npmLatest(latest);
		const status = await call<Status>(IPC_CHANNELS.CREDENTIAL_CHECK_OPENAI_CODEX_OAUTH);
		expect(status.isOutdated).toBe(outdated);
	});

	it("does not ask npm when Codex is not installed, nor call it outdated", async () => {
		const status = await call<Status>(IPC_CHANNELS.CREDENTIAL_CHECK_OPENAI_CODEX_OAUTH);
		expect(status).toEqual({ isAuthenticated: true, version: undefined, latest: undefined, isOutdated: false });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it("is not outdated when npm cannot be reached", async () => {
		codexAt("0.40.1");
		const status = await call<Status>(IPC_CHANNELS.CREDENTIAL_CHECK_OPENAI_CODEX_OAUTH);
		expect(status).toMatchObject({ version: "0.40.1", latest: undefined, isOutdated: false });
	});

	it("runs codex directly when the shell has no answer, and reads only a version number", async () => {
		state.exec = (file) => (file === "codex" ? "codex 0.39.0\n" : new Error("no shell"));
		const status = await call<Status>(IPC_CHANNELS.CREDENTIAL_CHECK_OPENAI_CODEX_OAUTH);
		expect(status.version).toBe("0.39.0");

		state.exec = (file) => (file === "codex --version" ? "codex (dev build)" : "no number");
		expect((await call<Status>(IPC_CHANNELS.CREDENTIAL_CHECK_OPENAI_CODEX_OAUTH)).version).toBeUndefined();
	});

	describe("on Windows", () => {
		const npmCmd = () => path.join(state.home, "AppData", "Roaming", "npm", "codex.cmd");
		const pnpmCmd = () => path.join(state.home, "AppData", "Local", "pnpm", "codex.CMD");

		beforeEach(() => {
			state.os = "win32";
			vi.stubEnv("ComSpec", "C:\\Windows\\System32\\cmd.exe");
		});

		it("takes the newest of the npm and pnpm installs, run through cmd.exe", async () => {
			state.existing.add(npmCmd());
			state.existing.add(pnpmCmd());
			state.exec = (file, args) => {
				if (file !== "C:\\Windows\\System32\\cmd.exe") return new Error("no");
				if (args[3] === `""${npmCmd()}" --version"`) return "codex-cli 0.38.0";
				if (args[3] === `""${pnpmCmd()}" --version"`) return "codex-cli 0.40.2";
				return new Error("no");
			};
			const status = await call<Status>(IPC_CHANNELS.CREDENTIAL_CHECK_OPENAI_CODEX_OAUTH);
			expect(status.version).toBe("0.40.2");
			expect(state.execCalls.every((c) => c.file === "C:\\Windows\\System32\\cmd.exe")).toBe(true);
		});

		it("keeps the first of two equal installs and falls back on cmd.exe's default path", async () => {
			vi.stubEnv("ComSpec", "");
			state.existing.add(npmCmd());
			state.existing.add(pnpmCmd());
			state.exec = (file) =>
				file === String.raw`C:\Windows\System32\cmd.exe` ? "0.40.0" : new Error("no");
			expect((await call<Status>(IPC_CHANNELS.CREDENTIAL_CHECK_OPENAI_CODEX_OAUTH)).version).toBe("0.40.0");
		});

		it("asks the shell when neither install exists or answers", async () => {
			state.existing.add(npmCmd());
			state.exec = (file) => (file === "codex --version" ? "0.37.0" : new Error("broken .cmd"));
			const status = await call<Status>(IPC_CHANNELS.CREDENTIAL_CHECK_OPENAI_CODEX_OAUTH);
			expect(status.version).toBe("0.37.0");
		});
	});
});

describe("updating the Codex CLI", () => {
	type Update = { success: boolean; version?: string; latest?: string; isOutdated?: boolean; error?: string };

	/** A `codex` on PATH at `binPath`, version answered by `version()`. */
	function codexOnPath(binPath: string, version: () => string): void {
		state.exec = (file, args) => {
			if ((file === "which" || file === "where") && args[0] === "codex") return `${binPath}\n`;
			if (file === "codex --version") return version();
			return new Error("not found");
		};
	}

	const installs = () => state.spawned.map((s) => [s.cmd, ...s.args].join(" "));

	it("updates a pnpm install with pnpm and reports the new version", async () => {
		let version = "0.40.0";
		codexOnPath("/home/u/.local/share/pnpm/codex", () => version);
		state.run = (cmd) => {
			version = "0.41.0";
			return { code: 0, stdout: `${cmd} done\n` };
		};
		npmLatest("0.41.0");
		expect(await call<Update>(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI)).toEqual({
			success: true,
			version: "0.41.0",
			latest: "0.41.0",
			isOutdated: false,
		});
		expect(installs()).toEqual(["pnpm install -g @openai/codex@latest"]);
		expect(state.spawned[0].options).toMatchObject({ shell: false, env: expect.objectContaining({ CI: "1" }) });
	});

	it("updates an npm install into the prefix that holds the binary the app runs", async () => {
		const prefix = path.join(state.home, "nvm", "v20");
		const pkg = path.join(prefix, "lib", "node_modules", "@openai", "codex", "bin");
		mkdirSync(pkg, { recursive: true });
		writeFileSync(path.join(pkg, "codex.js"), "", "utf-8");
		mkdirSync(path.join(prefix, "bin"), { recursive: true });
		const link = path.join(prefix, "bin", "codex");
		symlinkSync(path.join(pkg, "codex.js"), link);
		codexOnPath(link, () => "0.41.0");
		npmLatest("0.41.0");
		await call(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
		// The prefix is read from the resolved binary: long names on Windows (not RUNNER~1).
		const resolved = realpathSync.native(prefix);
		expect(installs()).toEqual([`npm install -g --prefix ${resolved} @openai/codex@latest`]);
	});

	it("leaves the prefix to npm for a layout it does not recognise", async () => {
		const odd = path.join(state.home, "odd", "node_modules", "codex");
		mkdirSync(path.dirname(odd), { recursive: true });
		writeFileSync(odd, "", "utf-8");
		codexOnPath(odd, () => "0.41.0");
		npmLatest("0.41.0");
		await call(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
		expect(installs()).toEqual(["npm install -g @openai/codex@latest"]);

		state.spawned.length = 0;
		codexOnPath("/usr/local/bin/codex", () => "0.41.0");
		await call(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
		expect(installs()).toEqual(["npm install -g @openai/codex@latest"]);
	});

	describe("on Windows", () => {
		beforeEach(() => {
			state.os = "win32";
		});

		it("uses the folder above node_modules as the prefix, quoted for the shell", async () => {
			codexOnPath(
				path.join("C:", "Program Files", "nodejs", "node_modules", "@openai", "codex", "codex.cmd"),
				() => "0.41.0",
			);
			npmLatest("0.41.0");
			await call(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
			expect(state.execCalls.some((c) => c.file === "where")).toBe(true);
			expect(state.spawned[0]).toMatchObject({
				cmd: "npm",
				args: ["install", "-g", "--prefix", `"${path.join("C:", "Program Files", "nodejs")}"`, "@openai/codex@latest"],
				options: { shell: true },
			});
		});

		it("never hands the shell a prefix with shell characters", async () => {
			codexOnPath(path.join("C:", "a&b", "node_modules", "codex.cmd"), () => "0.41.0");
			npmLatest("0.41.0");
			await call(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
			expect(installs()).toEqual(["npm install -g @openai/codex@latest"]);
		});
	});

	describe("without a codex on PATH", () => {
		beforeEach(() => {
			npmLatest("0.41.0");
		});

		it("uses pnpm when PNPM_HOME is set", async () => {
			vi.stubEnv("PNPM_HOME", "/home/u/.pnpm");
			await call(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
			expect(installs()).toEqual(["pnpm install -g @openai/codex@latest"]);
		});

		it("uses pnpm when pnpm reports a global bin folder", async () => {
			state.run = (_cmd, args) => (args[0] === "config" ? { code: 0, stdout: "/home/u/.pnpm\n" } : { code: 0 });
			await call(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
			expect(installs()).toEqual([
				"pnpm config get global-bin-dir",
				"pnpm install -g @openai/codex@latest",
			]);
		});

		it.each([["undefined"], ["null"], [""]])(
			"uses npm when pnpm's global bin folder is %j",
			async (answer) => {
				state.run = (_cmd, args) => (args[0] === "config" ? { code: 0, stdout: answer } : { code: 0 });
				await call(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
				expect(installs().at(-1)).toBe("npm install -g @openai/codex@latest");
			},
		);

		it("uses npm when pnpm is missing", async () => {
			state.run = (cmd) => (cmd === "pnpm" ? new Error("spawn pnpm ENOENT") : { code: 0 });
			await call(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
			expect(installs()).toEqual([
				"pnpm config get global-bin-dir",
				"npm install -g @openai/codex@latest",
			]);
		});

		it("treats an empty locator answer as no codex", async () => {
			state.exec = (file) => (file === "which" ? "\n\n" : new Error("not found"));
			await call(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
			expect(installs()[0]).toBe("pnpm config get global-bin-dir");
		});
	});

	it("retries with npm when pnpm fails, and reports what npm says when it fails too", async () => {
		vi.stubEnv("PNPM_HOME", "/home/u/.pnpm");
		npmLatest("0.41.0");
		state.run = (cmd) =>
			cmd === "pnpm"
				? { code: 1, stderr: "ERR_PNPM_NO_GLOBAL_BIN_DIR" }
				: { code: 0, stdout: "added 1 package" };
		expect((await call<Update>(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI)).success).toBe(true);
		expect(installs()).toEqual([
			"pnpm install -g @openai/codex@latest",
			"npm install -g @openai/codex@latest",
		]);

		state.run = (cmd) => (cmd === "pnpm" ? { code: 1, stderr: "nope" } : { code: 243, stdout: "EACCES" });
		expect(await call<Update>(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI)).toEqual({
			success: false,
			error: "npm exited with code 243: EACCES",
		});
	});

	it("reports an npm failure as is", async () => {
		state.run = (_cmd, args) =>
			args[0] === "config" ? new Error("no pnpm") : new Error("spawn npm ENOENT");
		expect(await call<Update>(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI)).toEqual({
			success: false,
			error: "spawn npm ENOENT",
		});
	});

	it("reports a failure that is not an Error by its text", async () => {
		state.run = (_cmd, args) => {
			if (args[0] === "config") return new Error("no pnpm");
			throw "launcher broke";
		};
		expect(await call<Update>(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI)).toEqual({
			success: false,
			error: "launcher broke",
		});
	});

	it("stops an install that runs for more than 5 minutes", async () => {
		vi.useFakeTimers();
		state.run = (_cmd, args) => (args[0] === "config" ? new Error("no pnpm") : "hang");
		const pending = call<Update>(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
		await vi.advanceTimersByTimeAsync(5 * 60 * 1000);
		expect(await pending).toEqual({ success: false, error: "npm timed out after 5 minutes" });
		expect(state.killed).toEqual(["SIGKILL"]);
	});

	it("is a failure when the binary the app runs is still behind, naming it", async () => {
		codexOnPath("/opt/homebrew/bin/codex", () => "0.30.0");
		npmLatest("0.41.0");
		const result = await call<Update>(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
		expect(result).toMatchObject({ success: false, version: "0.30.0", latest: "0.41.0", isOutdated: true });
		expect(result.error).toContain("still at 0.30.0 after the update (latest: 0.41.0)");
		expect(result.error).toContain("The `codex` used by the app is /opt/homebrew/bin/codex");
	});

	it("names no binary when none is found after an update that changed nothing", async () => {
		let calls = 0;
		state.exec = (file, args) => {
			if (file === "which" && args[0] === "codex") {
				calls += 1;
				return calls === 1 ? "/usr/bin/codex" : new Error("gone");
			}
			if (file === "codex --version") return "0.30.0";
			return new Error("no");
		};
		npmLatest("0.41.0");
		const result = await call<Update>(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
		expect(result.error).toContain("The `codex` used by the app is unknown");
	});

	it("forgets npm's cached latest before checking again", async () => {
		codexAt("0.41.0");
		npmLatest("0.40.0");
		state.manager.checkOpenAICodexOAuthStatusPublic = async () => ({ isAuthenticated: false });
		await call(IPC_CHANNELS.CREDENTIAL_CHECK_OPENAI_CODEX_OAUTH);
		npmLatest("0.41.0");
		const result = await call<Update>(IPC_CHANNELS.CREDENTIAL_UPDATE_CODEX_CLI);
		expect(result).toMatchObject({ success: true, latest: "0.41.0" });
		expect(fetchMock).toHaveBeenCalledTimes(2);
	});
});

describe("the configured providers file", () => {
	const write = (dir: string, content: string) => {
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, "configured_providers.json"), content, "utf-8");
	};

	it("is read from the first candidate folder that has a valid one", async () => {
		const cwd = mkdtempSync(path.join(tmpdir(), "cred-cwd-"));
		const nested = path.join(cwd, "apps", "frontend");
		mkdirSync(nested, { recursive: true });
		vi.spyOn(process, "cwd").mockReturnValue(nested);
		write(path.join(nested, "config"), "{broken");
		write(path.join(cwd, "config"), JSON.stringify({ providers: ["claude"] }));
		expect(await call(IPC_CHANNELS.PROVIDERS_GET_CONFIGURED_PROVIDERS)).toEqual({
			providers: ["claude"],
		});
		rmSync(cwd, { recursive: true, force: true });
	});

	it("is found next to the app when the working folder has none", async () => {
		vi.spyOn(process, "cwd").mockReturnValue(state.home);
		write(path.join(state.appPath, "src", "config"), JSON.stringify({ providers: ["ollama"] }));
		expect(await call(IPC_CHANNELS.PROVIDERS_GET_CONFIGURED_PROVIDERS)).toEqual({
			providers: ["ollama"],
		});
	});

	it("is null when no candidate has one, or the app path cannot be read", async () => {
		vi.spyOn(process, "cwd").mockReturnValue(state.home);
		expect(await call(IPC_CHANNELS.PROVIDERS_GET_CONFIGURED_PROVIDERS)).toBeNull();
		const appPath = state.appPath;
		state.appPath = undefined as unknown as string;
		expect(await call(IPC_CHANNELS.PROVIDERS_GET_CONFIGURED_PROVIDERS)).toBeNull();
		state.appPath = appPath;
	});
});
