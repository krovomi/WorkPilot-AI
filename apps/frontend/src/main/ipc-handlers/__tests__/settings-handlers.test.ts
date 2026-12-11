/**
 * The settings, dialog, shell and source env IPC handlers, run for real over
 * temporary folders.
 *
 * Replaced seams: Electron (dialogs, spell checker, app paths), the process
 * launcher, which OS this is, the settings file, the CLI tool manager, the
 * services a saved setting reconfigures, the tool path policy (its own tests:
 * tool-path-policy.test.ts), the source env writer (source-env.test.ts) and
 * the backend (`fetch`). Project folders, `.git` markers and the backend's
 * marker file are real files.
 */

import { EventEmitter } from "node:events";
import {
	mkdirSync,
	mkdtempSync,
	readdirSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	os: "linux" as "linux" | "darwin" | "win32",
	dev: true,
	paths: { home: "", userData: "" } as Record<string, string>,
	appPath: "",
	homeFails: false,
	version: "9.9.9",
	window: { id: 1 } as unknown,
	dialogAnswer: { canceled: true, filePaths: [] as string[] },
	dialogCalls: [] as unknown[][],
	spellAvailable: [] as string[],
	spellSet: [] as string[][],
	spellSetFails: false,
	/** Commands the fake `spawn` starts; any other fails with ENOENT. */
	installed: new Set<string>(),
	spawned: [] as Array<{ cmd: string; args: string[]; options: Record<string, unknown> }>,
	unrefs: 0,
	execCalls: [] as Array<{ cmd: string; args: string[]; options: Record<string, unknown> }>,
	execFails: new Set<string>(),
	statFails: false,
	readFails: new Map<string, NodeJS.ErrnoException>(),
	settings: {} as Record<string, unknown>,
	settingsReadFails: false,
	written: [] as Record<string, unknown>[],
	writeFails: false,
	toolsChanged: false,
	toolInfoFails: false,
	preWarm: [] as string[][],
	preWarmFails: false,
	wrongPlatform: new Set<string>(),
	refusedTool: null as string | null,
	refusesBackend: false,
	activeProvider: [] as string[][],
	activeProviderFails: false,
	providerSwitches: [] as string[],
	providerSwitchFails: false,
	backendUrlFails: false,
	profileTokens: new Map<string, string>(),
	envWrites: [] as Array<{ file: Record<string, unknown>; vars: Record<string, string> }>,
	envWriteFails: false,
	calls: [] as Array<[string, ...unknown[]]>,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: Handler) => {
			state.handlers.set(channel, handler);
		},
	},
	app: {
		getPath: (name: string) => {
			if (state.homeFails) throw new Error("no home");
			return state.paths[name];
		},
		getAppPath: () => state.appPath,
		getVersion: () => state.version,
	},
	dialog: {
		showOpenDialog: async (...args: unknown[]) => {
			state.dialogCalls.push(args);
			return state.dialogAnswer;
		},
	},
	session: {
		defaultSession: {
			get availableSpellCheckerLanguages() {
				return state.spellAvailable;
			},
			setSpellCheckerLanguages: (languages: string[]) => {
				if (state.spellSetFails) throw new Error("spell checker gone");
				state.spellSet.push(languages);
			},
		},
	},
}));

vi.mock("@electron-toolkit/utils", () => ({
	is: {
		get dev() {
			return state.dev;
		},
	},
}));

vi.mock("node:child_process", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:child_process")>();
	const spawn = (cmd: string, args: string[], options: Record<string, unknown>) => {
		state.spawned.push({ cmd, args, options });
		const child = Object.assign(new EventEmitter(), {
			unref: () => {
				state.unrefs++;
			},
		});
		setImmediate(() => {
			if (cmd === "cmd.exe" || state.installed.has(cmd)) child.emit("spawn");
			else child.emit("error", new Error(`spawn ${cmd} ENOENT`));
		});
		return child;
	};
	const execFileSync = (cmd: string, args: string[], options: Record<string, unknown>) => {
		state.execCalls.push({ cmd, args, options });
		if (state.execFails.has(cmd)) throw new Error(`${cmd} failed`);
		return "";
	};
	return { ...real, spawn, execFileSync, default: { ...real, spawn, execFileSync } };
});

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const statSync = ((...args: Parameters<typeof real.statSync>) => {
		if (state.statFails) throw new Error("stat refused");
		return real.statSync(...args);
	}) as typeof real.statSync;
	const readFileSync = ((file: string, ...rest: unknown[]) => {
		const failure = state.readFails.get(String(file));
		if (failure) throw failure;
		return (real.readFileSync as (...a: unknown[]) => unknown)(file, ...rest);
	}) as typeof real.readFileSync;
	return {
		...real,
		statSync,
		readFileSync,
		default: { ...real, statSync, readFileSync },
	};
});

vi.mock("../../platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../platform")>()),
	getCurrentOS: () => state.os,
}));

vi.mock("../../settings-utils", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../settings-utils")>()),
	readSettingsFile: () => {
		if (state.settingsReadFails) throw new Error("settings unreadable");
		return { ...state.settings };
	},
	writeSettingsFile: (settings: Record<string, unknown>) => {
		if (state.writeFails) throw new Error("disk full");
		state.written.push(settings);
		return { globalAnthropicApiKey: "2026-11-29" };
	},
}));

vi.mock("../../secret-storage", () => ({
	prepareSecrets: async (values: Iterable<unknown>) => {
		state.calls.push(["prepareSecrets", [...values]]);
	},
	secretFieldValues: (settings: Record<string, unknown>, isSecret: (k: string) => boolean) =>
		Object.entries(settings)
			.filter(([key]) => isSecret(key))
			.map(([, value]) => value),
	decryptSecret: (value: string) => value,
}));

vi.mock("../../source-env", () => ({
	SOURCE_ENV_TOKEN_KEY: "CLAUDE_CODE_OAUTH_TOKEN",
	getPackagedSourceEnvPath: () => path.join(state.paths.userData, "backend", ".env"),
	writeSourceEnvFile: (file: Record<string, unknown>, vars: Record<string, string>) => {
		if (state.envWriteFails) throw new Error("env not writable");
		state.envWrites.push({ file, vars });
	},
}));

vi.mock("../../cli-tool-manager", () => ({
	configureToolsFromSettings: (settings: Record<string, unknown>) => {
		state.calls.push(["configureTools", settings]);
		return state.toolsChanged;
	},
	getToolInfo: (tool: string) => {
		if (state.toolInfoFails) throw new Error("tool cache gone");
		return { found: true, path: `/usr/bin/${tool}`, source: "system-path" };
	},
	getToolPath: (tool: string) => `/usr/bin/${tool}`,
	isPathFromWrongPlatform: (value: string) => state.wrongPlatform.has(value),
	preWarmToolCache: async (tools: string[]) => {
		state.preWarm.push(tools);
		if (state.preWarmFails) throw new Error("warm failed");
	},
}));

vi.mock("../../security/tool-path-policy", () => ({
	TOOL_PATH_REFUSED: "tool-path-refused",
	BACKEND_PATH_REFUSED: "backend-path-refused",
	refusedToolPath: () => state.refusedTool,
	refusesBackendPath: (
		_settings: unknown,
		_current: unknown,
		options: { detected: () => string | null },
	) => {
		state.calls.push(["refusesBackendPath", options.detected()]);
		return state.refusesBackend;
	},
}));

vi.mock("../../services/credential-manager", () => ({
	credentialManager: {
		setActiveProvider: async (provider: string, kind: string) => {
			if (state.activeProviderFails) throw new Error("vault locked");
			state.activeProvider.push([provider, kind]);
		},
	},
}));

vi.mock("../../claude-profile/usage-monitor", () => ({
	getUsageMonitor: () => ({
		onProviderSwitch: (provider: string) => {
			if (state.providerSwitchFails) throw new Error("monitor down");
			state.providerSwitches.push(provider);
		},
	}),
}));

vi.mock("../../claude-profile-manager", () => ({
	getClaudeProfileManager: () => ({
		getProfileToken: (id: string) => state.profileTokens.get(id),
	}),
}));

vi.mock("../_backend-fetch", () => ({
	getBackendUrl: () => {
		if (state.backendUrlFails) throw new Error("no backend url");
		return "http://127.0.0.1:9000";
	},
}));

const record =
	(name: string) =>
	(...args: unknown[]) => {
		state.calls.push([name, ...args]);
	};

vi.mock("../../agent", () => ({ AgentManager: class {} }));
vi.mock("../../app-emulator-service", () => ({
	appEmulatorService: { configure: (...a: unknown[]) => record("appEmulator")(...a) },
}));
vi.mock("../../test-generation-service", () => ({
	testGenerationService: { configure: (...a: unknown[]) => record("testGeneration")(...a) },
}));
vi.mock("../../python-feature-services", () => ({
	configurePythonFeatureServices: (...a: unknown[]) => record("pythonFeatures")(...a),
}));
vi.mock("../../notification-service", () => ({
	notificationService: { refreshRemote: () => record("refreshRemote")() },
}));
vi.mock("../../voice-assistant/global-shortcut", () => ({
	syncVoiceGlobalShortcut: (...a: unknown[]) => record("voiceShortcut")(...a),
}));
vi.mock("../../server-menu-layout", () => ({
	pushMenuLayoutIfChanged: (...a: unknown[]) => record("pushMenu")(...a),
}));
vi.mock("../../server-ui-preferences", () => ({
	pushThemeIfChanged: (...a: unknown[]) => record("pushTheme")(...a),
}));
vi.mock("../../security/renderer-path", () => ({
	rememberUserChosenPath: (...a: unknown[]) => record("remember")(...a),
}));
vi.mock("../../app-language", () => ({
	setAppLanguage: (...a: unknown[]) => record("appLanguage")(...a),
}));
vi.mock("../../app-updater", () => ({
	setUpdateChannel: (...a: unknown[]) => record("updateChannel")(...a),
	setUpdateChannelWithDowngradeCheck: async (...a: unknown[]) => {
		record("downgradeCheck")(...a);
		if (state.calls.some(([n]) => n === "downgradeFails")) throw new Error("feed down");
	},
}));
vi.mock("../../open-external", () => ({
	openExternalUrl: async (url: string) => {
		if (url === "bad:string") throw "refused scheme";
		if (url.startsWith("bad:")) throw new Error("Refused protocol");
		state.calls.push(["openExternal", url]);
	},
	toHostPath: (value: string) => `host:${value}`,
}));

import {
	DEFAULT_APP_SETTINGS,
	IPC_CHANNELS,
	MASKED_SECRET,
} from "../../../shared/constants";
import { parseJevSettings } from "../../../shared/utils/jev-settings";
import { parseSwarmSettings } from "../../../shared/utils/swarm-settings";
import { normalizeAgentSafety } from "../../../shared/utils/agent-safety";
import { registerSettingsHandlers } from "../settings-handlers";

const agentManager = {
	configure: (...a: unknown[]) => record("agentManager")(...a),
};

let root: string;

function call(channel: string, ...args: unknown[]): Promise<unknown> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`No handler for ${channel}`);
	return handler({}, ...args);
}

function calls(name: string): unknown[][] {
	return state.calls.filter(([n]) => n === name).map(([, ...args]) => args);
}

function dir(...parts: string[]): string {
	const target = path.join(root, ...parts);
	mkdirSync(target, { recursive: true });
	return target;
}

function file(relative: string, content = ""): string {
	const target = path.join(root, relative);
	mkdirSync(path.dirname(target), { recursive: true });
	writeFileSync(target, content);
	return target;
}

/** A backend folder the detection accepts: it holds `runners/spec_runner.py`. */
function backendAt(folder: string): string {
	mkdirSync(path.join(folder, "runners"), { recursive: true });
	writeFileSync(path.join(folder, "runners", "spec_runner.py"), "");
	return folder;
}

function coded(code: string, message: string): NodeJS.ErrnoException {
	return Object.assign(new Error(message), { code });
}

const resourcesPath = Object.getOwnPropertyDescriptor(process, "resourcesPath");

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "settings-handlers-"));
	Object.assign(state, {
		os: "linux",
		dev: true,
		paths: { home: dir("home"), userData: dir("userData") },
		appPath: dir("app", "resources", "app.asar"),
		homeFails: false,
		window: { id: 1 },
		dialogAnswer: { canceled: true, filePaths: [] },
		dialogCalls: [],
		spellAvailable: [],
		spellSet: [],
		spellSetFails: false,
		installed: new Set(),
		spawned: [],
		unrefs: 0,
		execCalls: [],
		execFails: new Set(),
		statFails: false,
		readFails: new Map(),
		settings: {},
		settingsReadFails: false,
		written: [],
		writeFails: false,
		toolsChanged: false,
		toolInfoFails: false,
		preWarm: [],
		preWarmFails: false,
		wrongPlatform: new Set(),
		refusedTool: null,
		refusesBackend: false,
		activeProvider: [],
		activeProviderFails: false,
		providerSwitches: [],
		providerSwitchFails: false,
		backendUrlFails: false,
		profileTokens: new Map(),
		envWrites: [],
		envWriteFails: false,
		calls: [],
	});
	// Nothing found from the test runner's own folder
	vi.spyOn(process, "cwd").mockReturnValue(dir("cwd"));
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	state.handlers.clear();
	registerSettingsHandlers(agentManager as never, () => state.window as never);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.useRealTimers();
	if (resourcesPath) Object.defineProperty(process, "resourcesPath", resourcesPath);
	else delete (process as { resourcesPath?: string }).resourcesPath;
	rmSync(root, { recursive: true, force: true });
});

function packaged(resources: string): void {
	state.dev = false;
	Object.defineProperty(process, "resourcesPath", {
		value: resources,
		configurable: true,
		writable: true,
	});
}

describe("SHELL_OPEN_TERMINAL", () => {
	const open = (dirPath: unknown) => call(IPC_CHANNELS.SHELL_OPEN_TERMINAL, dirPath);

	it.each([
		["an empty path", ""],
		["blank text", "   "],
		["a number", 42],
	])("refuses %s", async (_label, value) => {
		expect(await open(value)).toEqual({
			success: false,
			error: "Directory path is required and must be a non-empty string",
		});
	});

	it("refuses a folder that does not exist", async () => {
		const missing = path.join(root, "gone");
		expect(await open(missing)).toEqual({
			success: false,
			error: `Directory does not exist: ${missing}`,
		});
	});

	it("refuses a file", async () => {
		const target = file("notes.txt");
		expect(await open(target)).toEqual({
			success: false,
			error: `Path is not a directory: ${target}`,
		});
	});

	it("says when the folder cannot be looked at", async () => {
		const target = dir("project");
		state.statFails = true;
		expect(await open(target)).toEqual({
			success: false,
			error: `Cannot access path: ${target} (stat refused)`,
		});
	});

	it("starts the first Linux terminal installed, in the folder, without waiting for it", async () => {
		const target = dir("project");
		state.installed = new Set(["konsole", "xterm"]);
		expect(await open(target)).toEqual({ success: true });
		expect(state.spawned.map((s) => s.cmd)).toEqual(["gnome-terminal", "konsole"]);
		expect(state.spawned[1]).toEqual({
			cmd: "konsole",
			args: ["--workdir", target],
			options: { detached: true, stdio: "ignore" },
		});
		expect(state.unrefs).toBe(1);
		expect(state.execCalls).toEqual([]);
	});

	it("starts xterm in the folder itself", async () => {
		const target = dir("project");
		state.installed = new Set(["xterm"]);
		expect(await open(target)).toEqual({ success: true });
		expect(state.spawned.at(-1)).toEqual({
			cmd: "xterm",
			args: ["-e", "bash"],
			options: { detached: true, stdio: "ignore", cwd: target },
		});
		expect(state.spawned.map((s) => s.cmd)).toEqual([
			"gnome-terminal",
			"konsole",
			"xfce4-terminal",
			"xterm",
		]);
	});

	it("names the terminals it knows when none is installed", async () => {
		expect(await open(dir("project"))).toEqual({
			success: false,
			error:
				"No supported terminal emulator found. Please install gnome-terminal, konsole, xfce4-terminal, or xterm.",
		});
	});

	it("opens Terminal on macOS with the folder as an argument", async () => {
		state.os = "darwin";
		const target = dir("project");
		expect(await open(target)).toEqual({ success: true });
		expect(state.execCalls).toEqual([
			{ cmd: "open", args: ["-a", "Terminal", target], options: { stdio: "ignore" } },
		]);
	});

	it("reports a macOS terminal that would not open", async () => {
		state.os = "darwin";
		state.execFails.add("open");
		expect(await open(dir("project"))).toEqual({
			success: false,
			error: "Failed to open terminal: open failed",
		});
	});

	it("opens cmd.exe on Windows with the folder quoted", async () => {
		state.os = "win32";
		const target = dir("project");
		expect(await open(target)).toEqual({ success: true });
		expect(state.spawned).toEqual([
			{
				cmd: "cmd.exe",
				args: ["/d", "/s", "/k", `"cd /d "${target}""`],
				options: {
					detached: true,
					stdio: "ignore",
					windowsHide: false,
					windowsVerbatimArguments: true,
				},
			},
		]);
		expect(state.unrefs).toBe(1);
	});

	it("refuses a Windows folder name cmd.exe would read as a variable", async () => {
		state.os = "win32";
		expect(await open(dir("100%done"))).toEqual({
			success: false,
			error: "This folder path cannot be opened in cmd.exe",
		});
		expect(state.spawned).toEqual([]);
	});
});

describe("SPELLCHECK_SET_LANGUAGES", () => {
	const set = (language: unknown) => call(IPC_CHANNELS.SPELLCHECK_SET_LANGUAGES, language);

	it.each([[""], [7]])("refuses %j", async (language) => {
		expect(await set(language)).toEqual({
			success: false,
			error: "Invalid language parameter",
		});
		expect(calls("appLanguage")).toEqual([]);
	});

	it("checks the app language's dictionaries this system has", async () => {
		state.spellAvailable = ["fr-FR", "en-US"];
		expect(await set("fr")).toEqual({ success: true, data: { success: true } });
		expect(calls("appLanguage")).toEqual([["fr"]]);
		expect(state.spellSet).toEqual([["fr-FR"]]);
	});

	it("falls back to American English for a language it has no dictionary for", async () => {
		state.spellAvailable = ["en-US", "de-DE"];
		await set("de");
		expect(state.spellSet).toEqual([["en-US"]]);
	});

	it("leaves the spell checker alone when no dictionary fits", async () => {
		state.spellAvailable = ["de-DE"];
		expect(await set("fr")).toEqual({ success: true, data: { success: true } });
		expect(state.spellSet).toEqual([]);
		expect(console.warn).toHaveBeenCalledWith(
			"[SPELLCHECK] No valid spell check languages available for: fr",
		);
	});

	it("reports a spell checker that refuses the languages", async () => {
		state.spellAvailable = ["en-US"];
		state.spellSetFails = true;
		expect(await set("en")).toEqual({ success: false, error: "spell checker gone" });
	});
});

describe("PROVIDER_SELECT", () => {
	const select = (provider: string) => call(IPC_CHANNELS.PROVIDER_SELECT, provider);

	it("saves the provider, clears the usage caches and tells the backend", async () => {
		const fetch = vi.fn(async (_url: string, _init: RequestInit) =>
			Response.json({ selected: "openai" }),
		);
		vi.stubGlobal("fetch", fetch);
		expect(await select("openai")).toEqual({ success: true, data: "openai" });
		expect(state.activeProvider).toEqual([["openai", "oauth"]]);
		expect(state.providerSwitches).toEqual(["openai"]);
		await vi.waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
		expect(fetch.mock.calls[0][0]).toBe(
			"http://127.0.0.1:9000/providers/select?provider=openai",
		);
		expect(fetch.mock.calls[0][1]).toMatchObject({
			method: "POST",
			headers: { "Content-Type": "application/json" },
		});
	});

	it("still answers when the vault and the usage monitor fail", async () => {
		vi.stubGlobal("fetch", vi.fn(async () => Response.json({})));
		state.activeProviderFails = true;
		state.providerSwitchFails = true;
		expect(await select("a b")).toEqual({ success: true, data: "a b" });
		expect(console.warn).toHaveBeenCalledWith(
			"[IPC:PROVIDER_SELECT] Failed to update CredentialManager:",
			expect.any(Error),
		);
		expect(console.warn).toHaveBeenCalledWith(
			"[IPC:PROVIDER_SELECT] Failed to notify UsageMonitor:",
			expect.any(Error),
		);
	});

	it("does not retry a backend that refuses the connection", async () => {
		const fetch = vi.fn(async () => {
			throw new Error("connect ECONNREFUSED 127.0.0.1:9000");
		});
		vi.stubGlobal("fetch", fetch);
		await select("openai");
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(fetch).toHaveBeenCalledTimes(1);
	});

	it("retries an error answer once, half a second later", async () => {
		vi.useFakeTimers();
		const fetch = vi.fn(async () => new Response("nope", { status: 503, statusText: "Busy" }));
		vi.stubGlobal("fetch", fetch);
		await select("openai");
		await vi.advanceTimersByTimeAsync(0);
		expect(fetch).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(500);
		expect(fetch).toHaveBeenCalledTimes(2);
		expect(console.error).toHaveBeenCalledWith(
			"[Backend Request] Attempt 2 failed for http://127.0.0.1:9000/providers/select?provider=openai:",
			expect.objectContaining({ message: "Backend responded with 503: Busy" }),
		);
	});

	it("gives up on a silent backend after two three-second attempts", async () => {
		vi.useFakeTimers();
		const fetch = vi.fn(
			(_url: string, init: RequestInit) =>
				new Promise((_resolve, reject) => {
					init.signal?.addEventListener("abort", () =>
						reject(Object.assign(new Error("aborted"), { name: "AbortError" })),
					);
				}),
		);
		vi.stubGlobal("fetch", fetch);
		await select("openai");
		await vi.advanceTimersByTimeAsync(3000);
		expect(console.warn).toHaveBeenCalledWith(
			"[Backend Request] Attempt 1 timed out for http://127.0.0.1:9000/providers/select?provider=openai",
		);
		await vi.advanceTimersByTimeAsync(999);
		expect(fetch).toHaveBeenCalledTimes(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(fetch).toHaveBeenCalledTimes(2);
		await vi.advanceTimersByTimeAsync(3000);
		expect(console.warn).toHaveBeenCalledWith(
			"[Backend Request] Attempt 2 timed out for http://127.0.0.1:9000/providers/select?provider=openai",
		);
		await vi.advanceTimersByTimeAsync(5000);
		expect(fetch).toHaveBeenCalledTimes(2);
	});

	it("reports an unexpected failure", async () => {
		state.backendUrlFails = true;
		expect(await select("openai")).toEqual({ success: false, error: "no backend url" });
	});
});

describe("SETTINGS_GET", () => {
	const get = () =>
		call(IPC_CHANNELS.SETTINGS_GET) as Promise<{ success: true; data: Record<string, unknown> }>;
	const migrated = {
		_migratedAgentProfileToAuto: true,
		_migratedDefaultModelSync: true,
		agentFramework: "workpilot",
		autoBuildPath: "/opt/backend",
	};

	it("migrates a first-run file once and hands the renderer masked credentials", async () => {
		state.settings = { globalAnthropicApiKey: "sk-test-0000" };
		const { data } = await get();
		expect(data.globalAnthropicApiKey).toBe(MASKED_SECRET);
		expect(state.written).toHaveLength(1);
		expect(state.written[0]).toMatchObject({
			selectedAgentProfile: "auto",
			defaultModel: "opus",
			agentFramework: "workpilot",
			_migratedAgentProfileToAuto: true,
			_migratedDefaultModelSync: true,
			globalAnthropicApiKey: "sk-test-0000",
		});
	});

	it("writes nothing once every migration ran", async () => {
		state.settings = { ...migrated };
		await get();
		expect(state.written).toEqual([]);
	});

	it("picks the automatic profile for someone who never chose one", async () => {
		state.settings = { ...migrated, _migratedAgentProfileToAuto: false, selectedAgentProfile: "" };
		await get();
		expect(state.written[0].selectedAgentProfile).toBe("auto");
	});

	it("aligns the default model with the chosen profile, and leaves an unknown one", async () => {
		state.settings = { ...migrated, _migratedDefaultModelSync: false, selectedAgentProfile: "quick" };
		await get();
		expect(state.written[0].defaultModel).toBe("haiku");

		state.settings = {
			...migrated,
			_migratedDefaultModelSync: false,
			selectedAgentProfile: "retired",
			defaultModel: "sonnet",
		};
		await get();
		expect(state.written[1]).toMatchObject({ defaultModel: "sonnet", _migratedDefaultModelSync: true });

		state.settings = { ...migrated, _migratedDefaultModelSync: false, selectedAgentProfile: "" };
		await get();
		expect(state.written[2]._migratedDefaultModelSync).toBe(true);
	});

	it("clears a tool path from another operating system", async () => {
		state.settings = { ...migrated, pythonPath: "C:\\Python\\python.exe", gitPath: "/usr/bin/git" };
		state.wrongPlatform.add("C:\\Python\\python.exe");
		const { data } = await get();
		expect(data.pythonPath).toBeUndefined();
		expect(data.gitPath).toBe("/usr/bin/git");
		expect(state.written[0]).not.toHaveProperty("pythonPath");
		expect(console.warn).toHaveBeenCalledWith(
			"[SETTINGS_GET] Clearing pythonPath - path from different platform: C:\\Python\\python.exe",
		);
	});

	it("still answers when the migration cannot be saved", async () => {
		state.writeFails = true;
		const { data } = await get();
		expect(data.agentFramework).toBe("workpilot");
		expect(console.error).toHaveBeenCalledWith(
			"[SETTINGS_GET] Failed to persist migration:",
			expect.any(Error),
		);
	});

	it("re-warms the Claude CLI cache only when a tool path changed", async () => {
		state.settings = { ...migrated };
		await get();
		expect(state.preWarm).toEqual([]);

		state.toolsChanged = true;
		state.preWarmFails = true;
		await get();
		expect(state.preWarm).toEqual([["claude"]]);
		await vi.waitFor(() =>
			expect(console.warn).toHaveBeenCalledWith(
				"[SETTINGS_GET] Failed to re-warm CLI cache:",
				expect.any(Error),
			),
		);
	});

	it("finds the backend next to the repository in development", async () => {
		const backend = backendAt(dir("cwd", "apps", "backend"));
		state.settings = { ...migrated, autoBuildPath: undefined };
		const { data } = await get();
		expect(data.autoBuildPath).toBe(backend);
	});

	it("ignores a backend folder without its runners", async () => {
		dir("cwd", "apps", "backend");
		state.settings = { ...migrated, autoBuildPath: undefined };
		const { data } = await get();
		expect(data.autoBuildPath).toBeUndefined();
		expect(console.warn).toHaveBeenCalledWith(
			"[detectAutoBuildSourcePath] Could not auto-detect WorkPilot AI source path. Please configure manually in settings.",
		);
	});

	it("finds the bundled backend once packaged, and explains its search with DEBUG", async () => {
		packaged(dir("resources"));
		const nextToAsar = backendAt(path.join(path.dirname(state.appPath), "backend"));
		vi.stubEnv("DEBUG", "1");
		state.settings = { ...migrated, autoBuildPath: undefined };
		const { data } = await get();
		expect(data.autoBuildPath).toBe(nextToAsar);
		expect(console.warn).toHaveBeenCalledWith(
			"[detectAutoBuildSourcePath] Is dev:",
			false,
		);
		expect(console.warn).toHaveBeenCalledWith(
			`[detectAutoBuildSourcePath] Checking ${path.join(root, "resources", "backend")}: ✗ not found`,
		);
		expect(console.warn).toHaveBeenCalledWith(
			`[detectAutoBuildSourcePath] Checking ${nextToAsar}: ✓ FOUND`,
		);
	});
});

describe("SETTINGS_CUSTOM_PROVIDER_DISCOVER_MODELS", () => {
	const discover = () => call(IPC_CHANNELS.SETTINGS_CUSTOM_PROVIDER_DISCOVER_MODELS);

	it.each([
		["no URL", undefined],
		["a URL that does not parse", "not a url"],
		["a scheme other than http", "ftp://models.test"],
	])("refuses %s", async (_label, url) => {
		const fetch = vi.fn();
		vi.stubGlobal("fetch", fetch);
		state.settings = { customProviderUrl: url };
		expect(await discover()).toEqual({ success: false, error: "Custom provider URL is invalid" });
		expect(fetch).not.toHaveBeenCalled();
	});

	it("sends the stored key to the stored URL only", async () => {
		const fetch = vi.fn(async () => Response.json({ data: [{ id: "m1" }] }));
		vi.stubGlobal("fetch", fetch);
		state.settings = { customProviderUrl: " https://llm.test/v1// ", customProviderApiKey: "sk-test-0000" };
		expect(await discover()).toEqual({ success: true, data: { data: [{ id: "m1" }] } });
		const [url, init] = fetch.mock.calls[0] as unknown as [URL, RequestInit];
		expect(url.href).toBe("https://llm.test/v1/models");
		expect(init.headers).toEqual({ Authorization: "Bearer sk-test-0000" });
		expect(init.signal).toBeInstanceOf(AbortSignal);
	});

	it("sends no header without a key", async () => {
		const fetch = vi.fn(async () => Response.json([]));
		vi.stubGlobal("fetch", fetch);
		state.settings = { customProviderUrl: "http://localhost:8080" };
		await discover();
		expect((fetch.mock.calls[0] as unknown as [URL, RequestInit])[1].headers).toBeUndefined();
	});

	it("reports an error answer and a failed request", async () => {
		state.settings = { customProviderUrl: "https://llm.test" };
		vi.stubGlobal("fetch", vi.fn(async () => new Response("", { status: 401, statusText: "Unauthorized" })));
		expect(await discover()).toEqual({ success: false, error: "HTTP 401: Unauthorized" });

		vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("getaddrinfo ENOTFOUND"))));
		expect(await discover()).toEqual({ success: false, error: "getaddrinfo ENOTFOUND" });

		vi.stubGlobal("fetch", vi.fn(async () => Promise.reject("down")));
		expect(await discover()).toEqual({ success: false, error: "Failed to discover models" });
	});
});

describe("SETTINGS_SAVE", () => {
	const save = (update: unknown) =>
		call(IPC_CHANNELS.SETTINGS_SAVE, update) as Promise<Record<string, unknown>>;

	it("refuses a tool path it would not run, and writes nothing", async () => {
		state.refusedTool = "gitPath";
		expect(await save({ gitPath: "/tmp/git" })).toEqual({
			success: false,
			error: "tool-path-refused",
			data: { field: "gitPath" },
		});
		expect(state.written).toEqual([]);
	});

	it("refuses a backend folder, checked against the one it detects", async () => {
		const backend = backendAt(dir("cwd", "apps", "backend"));
		state.refusesBackend = true;
		expect(await save({ autoBuildPath: "/tmp/backend" })).toEqual({
			success: false,
			error: "backend-path-refused",
			data: { field: "autoBuildPath" },
		});
		expect(calls("refusesBackendPath")).toEqual([[backend]]);
		expect(state.written).toEqual([]);
	});

	it("bounds what every agent process reads, then applies each changed setting", async () => {
		state.toolsChanged = true;
		const update = {
			jev: { enabled: true },
			swarm: {},
			agentSafety: { sandbox: { maxFiles: -1 } },
			approvalTiers: "everything",
			claudeShip: "rocket",
			expressLane: "yes",
			selectedAgentProfile: "quick",
			pythonPath: "/usr/bin/python3",
			autoBuildPath: "/opt/backend",
			needsYou: { enabled: true },
			betaUpdates: true,
			voiceAssistantSystemWide: true,
			globalOpenAIApiKey: "sk-test-0000",
		};
		expect(await save(update)).toEqual({
			success: true,
			data: { credentialsSetAt: { globalAnthropicApiKey: "2026-11-29" } },
		});
		const written = state.written[0];
		expect(written).toMatchObject({
			jev: parseJevSettings(update.jev),
			swarm: parseSwarmSettings(update.swarm),
			agentSafety: normalizeAgentSafety(update.agentSafety),
			approvalTiers: "observe",
			claudeShip: "auto",
			expressLane: false,
			defaultModel: "haiku",
		});
		expect(calls("prepareSecrets")[0][0]).toContain("sk-test-0000");
		expect(calls("pushTheme")).toHaveLength(1);
		expect(calls("pushMenu")).toHaveLength(1);
		expect(calls("agentManager")).toEqual([["/usr/bin/python3", "/opt/backend"]]);
		expect(calls("appEmulator")).toEqual([["/usr/bin/python3", "/opt/backend"]]);
		expect(calls("testGeneration")).toEqual([["/usr/bin/python3"]]);
		expect(calls("pythonFeatures")).toEqual([["/usr/bin/python3", "/opt/backend"]]);
		expect(state.preWarm).toEqual([["claude"]]);
		expect(calls("refreshRemote")).toEqual([[]]);
		expect(calls("updateChannel")).toEqual([["beta"]]);
		const [getWindow, voiceSettings] = calls("voiceShortcut")[0] as [() => unknown, unknown];
		expect(getWindow()).toBe(state.window);
		expect(voiceSettings).toBe(written);
	});

	it("leaves the services alone when nothing they read changed", async () => {
		state.settings = { defaultModel: "sonnet" };
		expect(await save(undefined)).toMatchObject({ success: true });
		expect(state.written[0].defaultModel).toBe("sonnet");
		expect(state.calls.map(([n]) => n)).toEqual([
			"refusesBackendPath",
			"prepareSecrets",
			"pushTheme",
			"pushMenu",
		]);
	});

	it("keeps the default model for a profile it does not know", async () => {
		state.settings = { defaultModel: "sonnet" };
		await save({ selectedAgentProfile: "retired" });
		expect(state.written[0].defaultModel).toBe("sonnet");
	});

	it("points only the agents at a new backend folder when Python did not change", async () => {
		await save({ autoBuildPath: "/opt/backend" });
		expect(calls("agentManager")).toEqual([[undefined, "/opt/backend"]]);
		expect(calls("testGeneration")).toEqual([]);
		expect(calls("pythonFeatures")).toEqual([]);
	});

	it("reconfigures the tools for a changed path without re-warming an unchanged cache", async () => {
		await save({ gitPath: "/usr/bin/git", globalTelegramBotToken: "000:test" });
		expect(calls("configureTools")).toHaveLength(1);
		expect(state.preWarm).toEqual([]);
		expect(calls("refreshRemote")).toEqual([[]]);
	});

	it("logs a cache that would not re-warm", async () => {
		state.toolsChanged = true;
		state.preWarmFails = true;
		await save({ claudePath: "/usr/bin/claude" });
		await vi.waitFor(() =>
			expect(console.warn).toHaveBeenCalledWith(
				"[SETTINGS_SAVE] Failed to re-warm CLI cache:",
				expect.any(Error),
			),
		);
	});

	it("goes back to stable releases, offering a downgrade", async () => {
		await save({ betaUpdates: false, voiceAssistantShortcut: "Alt+Space" });
		expect(calls("downgradeCheck")).toEqual([["latest", true]]);
		expect(calls("voiceShortcut")).toHaveLength(1);
	});

	it("logs a downgrade check that failed", async () => {
		state.calls.push(["downgradeFails"]);
		await save({ betaUpdates: false });
		await vi.waitFor(() =>
			expect(console.error).toHaveBeenCalledWith(
				"[settings-handlers] Failed to check for stable downgrade:",
				expect.any(Error),
			),
		);
	});

	it("reports a settings file it could not write", async () => {
		state.writeFails = true;
		expect(await save({ theme: "dark" })).toEqual({ success: false, error: "disk full" });
	});

	it("reports a setting it cannot read", async () => {
		expect(await save({ jev: "on" })).toEqual({ success: false, error: "jev-invalid-settings" });
	});
});

describe("SETTINGS_GET_CLI_TOOLS_INFO", () => {
	it("describes each tool the app runs", async () => {
		const result = (await call(IPC_CHANNELS.SETTINGS_GET_CLI_TOOLS_INFO)) as {
			data: Record<string, { path: string }>;
		};
		expect(Object.keys(result.data)).toEqual(["python", "git", "gh", "glab", "claude"]);
		expect(result.data.glab.path).toBe("/usr/bin/glab");
	});

	it("reports a tool lookup that failed", async () => {
		state.toolInfoFails = true;
		expect(await call(IPC_CHANNELS.SETTINGS_GET_CLI_TOOLS_INFO)).toEqual({
			success: false,
			error: "tool cache gone",
		});
	});
});

describe("directory and file dialogs", () => {
	it("opens nothing without a window", async () => {
		state.window = null;
		expect(await call(IPC_CHANNELS.DIALOG_SELECT_DIRECTORY)).toBeNull();
		expect(await call(IPC_CHANNELS.DIALOG_SELECT_FILES)).toEqual([]);
		expect(state.dialogCalls).toEqual([]);
	});

	it("asks for a folder with the renderer's title and start folder", async () => {
		await call(IPC_CHANNELS.DIALOG_SELECT_DIRECTORY, { title: "Pick", defaultPath: "/srv" });
		expect(state.dialogCalls[0]).toEqual([
			state.window,
			{ properties: ["openDirectory"], title: "Pick", defaultPath: "/srv" },
		]);
	});

	it("uses its own title for anything else, and returns nothing when cancelled", async () => {
		state.dialogAnswer = { canceled: false, filePaths: [] };
		expect(
			await call(IPC_CHANNELS.DIALOG_SELECT_DIRECTORY, { title: 3, defaultPath: "" }),
		).toBeNull();
		expect(state.dialogCalls[0][1]).toEqual({
			properties: ["openDirectory"],
			title: "Select Project Directory",
		});
		expect(calls("remember")).toEqual([]);
	});

	it("remembers the folder the user picked", async () => {
		state.dialogAnswer = { canceled: false, filePaths: ["/srv/app"] };
		expect(await call(IPC_CHANNELS.DIALOG_SELECT_DIRECTORY)).toBe("/srv/app");
		expect(calls("remember")).toEqual([["/srv/app"]]);
	});
});

describe("DIALOG_INSPECT_PROJECT_LOCATION", () => {
	const inspect = (location: unknown, name: unknown) =>
		call(IPC_CHANNELS.DIALOG_INSPECT_PROJECT_LOCATION, location, name) as Promise<{
			success: boolean;
			data?: Record<string, unknown>;
			error?: string;
		}>;
	const empty = {
		targetPath: null,
		targetExists: false,
		targetHasEntries: false,
		locationIsProject: false,
		insideRepository: null,
		markers: [],
	};

	it.each([
		["no location", () => ""],
		["a missing folder", () => path.join(root, "gone")],
		["a file", () => file("notes.txt")],
	])("finds nothing at %s", async (_label, location) => {
		expect(await inspect(location(), "App")).toEqual({ success: true, data: empty });
	});

	it("says the location already is a project inside a checkout", async () => {
		const repo = dir("repo");
		dir("repo", ".git");
		const location = dir("repo", "dotnet");
		for (const marker of ["App.sln", "package.json", "go.mod", "README.md", "pyproject.toml"]) {
			file(path.join("repo", "dotnet", marker));
		}
		file(path.join("repo", "dotnet", "my-app", "Program.cs"));
		const { data } = await inspect(location, "My App");
		expect(data).toEqual({
			targetPath: path.join(location, "my-app"),
			targetExists: true,
			targetHasEntries: true,
			locationIsProject: true,
			insideRepository: repo,
			markers: readdirSync(location)
				.filter((entry) => entry !== "README.md" && entry !== "my-app")
				.slice(0, 4),
		});
	});

	it("stays quiet for a plain parent folder and a name it cannot use", async () => {
		const location = dir("repositories");
		file(path.join("repositories", "app"), "a file, not a folder");
		expect((await inspect(location, "app")).data).toMatchObject({
			targetPath: path.join(location, "app"),
			targetExists: true,
			targetHasEntries: false,
			locationIsProject: false,
		});
		expect((await inspect(location, "!!!")).data).toMatchObject({ targetPath: null });
	});

	it("reports a name that is not text", async () => {
		expect(await inspect(dir("repositories"), 42)).toEqual({
			success: false,
			error: expect.stringContaining("normalize"),
		});
	});
});

describe("DIALOG_CREATE_PROJECT_FOLDER", () => {
	const create = (location: unknown, name: unknown, initGit = false) =>
		call(IPC_CHANNELS.DIALOG_CREATE_PROJECT_FOLDER, location, name, initGit);

	it("requires a location and a usable name", async () => {
		expect(await create("", "App")).toEqual({
			success: false,
			error: "Location and name are required",
		});
		expect(await create(root, "!!!")).toEqual({ success: false, error: "Invalid project name" });
	});

	it("never reuses an existing folder", async () => {
		dir("my-app");
		expect(await create(root, "My App")).toEqual({
			success: false,
			error: 'Folder "my-app" already exists at this location',
		});
	});

	it("creates the folder, remembers it and initialises git", async () => {
		const target = path.join(root, "cafe-creme");
		expect(await create(root, "Café Crème", true)).toEqual({
			success: true,
			data: { path: target, name: "cafe-creme", gitInitialized: true },
		});
		expect(readdirSync(target)).toEqual([]);
		expect(calls("remember")).toEqual([[target]]);
		expect(state.execCalls).toEqual([
			{
				cmd: "/usr/bin/git",
				args: ["init"],
				options: { cwd: target, env: expect.objectContaining({ GIT_CONFIG_COUNT: expect.any(String) }), stdio: "ignore" },
			},
		]);
	});

	it("keeps the folder when git init fails", async () => {
		state.execFails.add("/usr/bin/git");
		expect(await create(root, "tool", true)).toMatchObject({
			success: true,
			data: { gitInitialized: false },
		});
		expect(console.warn).toHaveBeenCalledWith("Failed to initialize git repository");
	});

	it("reports a folder it cannot create", async () => {
		const blocker = file("blocker");
		expect(await create(blocker, "app")).toMatchObject({
			success: false,
			error: expect.stringContaining("ENOTDIR"),
		});
	});
});

describe("DIALOG_GET_DEFAULT_PROJECT_LOCATION", () => {
	const location = () => call(IPC_CHANNELS.DIALOG_GET_DEFAULT_PROJECT_LOCATION);

	it("picks the first usual projects folder that exists", async () => {
		dir("home", "Code");
		dir("home", "Documents");
		expect(await location()).toBe(path.join(state.paths.home, "Code"));
	});

	it("falls back to Documents, and to nothing without a home", async () => {
		expect(await location()).toBe(path.join(state.paths.home, "Documents"));
		state.homeFails = true;
		expect(await location()).toBeNull();
	});
});

describe("app and shell", () => {
	it("answers the bundled version", async () => {
		expect(await call(IPC_CHANNELS.APP_VERSION)).toBe("9.9.9");
	});

	it("opens an external link and passes a refusal on to the renderer", async () => {
		await call(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, "https://example.test");
		expect(calls("openExternal")).toEqual([["https://example.test"]]);
		await expect(call(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, "bad:x")).rejects.toThrow(
			"Refused protocol",
		);
		await expect(call(IPC_CHANNELS.SHELL_OPEN_EXTERNAL, "bad:string")).rejects.toThrow(
			"refused scheme",
		);
		expect(console.warn).toHaveBeenCalledWith("[SHELL_OPEN_EXTERNAL] refused scheme");
	});

	it("translates a reasonable path for the host only", async () => {
		expect(await call(IPC_CHANNELS.SHELL_HOST_PATH, "/home/me")).toBe("host:/home/me");
		expect(await call(IPC_CHANNELS.SHELL_HOST_PATH, 12)).toBe("");
		expect(await call(IPC_CHANNELS.SHELL_HOST_PATH, "x".repeat(4097))).toBe("");
	});
});

describe("AUTOBUILD_SOURCE_ENV_UPDATE", () => {
	const update = (config: unknown) => call(IPC_CHANNELS.AUTOBUILD_SOURCE_ENV_UPDATE, config);

	it("needs a backend folder", async () => {
		expect(await update({ claudeOAuthToken: "tok-test" })).toEqual({
			success: false,
			error: "Auto-build source path not configured. Please set it in Settings.",
		});
	});

	it("refuses a profile id that is not text", async () => {
		expect(await update({ claudeProfileId: 5 })).toEqual({
			success: false,
			error: "Selected profile does not have a valid token",
		});
	});

	it("keeps the packaged file under userData, beside the variables already there", async () => {
		packaged(dir("resources"));
		backendAt(dir("resources", "backend"));
		const envPath = path.join(state.paths.userData, "backend", ".env");
		state.profileTokens.set("work", "tok-test-profile");
		expect(await update({ claudeProfileId: "work" })).toEqual({ success: true });
		expect(state.envWrites).toEqual([
			{
				file: { envPath, readByBackend: false },
				vars: { CLAUDE_CODE_OAUTH_TOKEN: "tok-test-profile" },
			},
		]);
		writeFileSync(envPath, "OTHER=1\n");
		await update({});
		expect(state.envWrites[1].vars).toEqual({ OTHER: "1" });
	});

	it.each([
		["EACCES", "Permission denied reading environment file: "],
		["EIO", "Unexpected error reading environment file: read failed"],
	])("says why the file could not be read (%s)", async (code, message) => {
		state.settings = { autoBuildPath: dir("backend") };
		const envPath = path.join(root, "backend", ".env");
		state.readFails.set(envPath, coded(code, "read failed"));
		const expected = code === "EACCES" ? `${message}${envPath}` : message;
		expect(await update({ claudeOAuthToken: "tok-test" })).toEqual({
			success: false,
			error: expected,
		});
		expect(state.envWrites).toEqual([]);
	});

	it("reports a file it could not write", async () => {
		state.settings = { autoBuildPath: dir("backend") };
		state.envWriteFails = true;
		expect(await update({ claudeOAuthToken: "tok-test" })).toEqual({
			success: false,
			error: "env not writable",
		});
	});
});

describe("AUTOBUILD_SOURCE_ENV_CHECK_TOKEN", () => {
	const check = () => call(IPC_CHANNELS.AUTOBUILD_SOURCE_ENV_CHECK_TOKEN);

	it("accepts the global token without a backend folder, packaged or not", async () => {
		state.settings = { globalClaudeOAuthToken: "tok-test" };
		expect(await check()).toEqual({
			success: true,
			data: { hasToken: true, sourcePath: undefined },
		});
		packaged(dir("resources"));
		expect(await check()).toEqual({
			success: true,
			data: { hasToken: true, sourcePath: state.paths.userData },
		});
	});

	it("says where to set the token when there is none", async () => {
		expect(await check()).toEqual({
			success: true,
			data: { hasToken: false, error: "Auto-build source path not configured" },
		});
		packaged(dir("resources"));
		expect(await check()).toEqual({
			success: true,
			data: {
				hasToken: false,
				error: "Please configure Claude OAuth token in Settings > API Configuration",
			},
		});
	});

	it("reports settings it cannot read", async () => {
		state.settingsReadFails = true;
		expect(await check()).toEqual({ success: false, error: "settings unreadable" });
		expect(DEFAULT_APP_SETTINGS.globalClaudeOAuthToken).toBeUndefined();
	});
});
