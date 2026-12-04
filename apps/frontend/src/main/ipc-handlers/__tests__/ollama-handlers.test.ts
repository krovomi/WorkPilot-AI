/**
 * The Ollama IPC handlers other than the happy pulls of
 * ollama-pull-handler.test.ts: installing, preparing and deleting through the
 * main process, listing models through the detector script, and how a pull
 * ends when the detector stalls, fails or says nothing readable.
 *
 * Replaced seams: the detector process (`spawn` hands back a fake child the
 * test drives), which detector paths exist, the Python command and its
 * environment, the portable Ollama service (its own tests:
 * ollama-portable.test.ts) and the terminal opener (open-terminal-command
 * tests). Each test loads the module afresh: it keeps a detector cache and the
 * running pulls.
 */

import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type Child = import("node:events").EventEmitter & {
	stdout: import("node:events").EventEmitter;
	stderr: import("node:events").EventEmitter;
	killed: number;
	kill: () => void;
};

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	packaged: false,
	existing: null as null | ((p: string) => boolean),
	checked: [] as string[],
	spawned: [] as { cmd: string; args: string[]; child: Child }[],
	spawnThrows: false,
	pythonThrows: null as unknown,
	parseThrows: null as unknown,
	terminal: [] as string[],
	terminalFails: null as unknown,
	ensure: { success: true, running: true, url: "http://localhost:11434", managed: true } as Record<string, unknown>,
	ensureCalls: [] as unknown[][],
	deleteAnswer: { success: true } as { success: boolean; error?: string },
	deleteCalls: [] as unknown[][],
	windows: [] as { destroyed: boolean; sent: unknown[][] }[],
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return state.packaged;
		},
	},
	BrowserWindow: {
		getAllWindows: () =>
			state.windows.map((w) => ({
				isDestroyed: () => w.destroyed,
				webContents: { send: (...args: unknown[]) => w.sent.push(args) },
			})),
	},
	ipcMain: {
		handle: (channel: string, handler: Handler) => {
			state.handlers.set(channel, handler);
		},
	},
}));

vi.mock("node:child_process", async (importOriginal) => {
	const { EventEmitter } = await import("node:events");
	return {
		...(await importOriginal<typeof import("node:child_process")>()),
		spawn: (cmd: string, args: string[]) => {
			if (state.spawnThrows) throw new Error("spawn EACCES");
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				killed: 0,
				kill() {
					this.killed += 1;
				},
			});
			state.spawned.push({ cmd, args, child });
			return child;
		},
	};
});

vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	const existsSync = (p: string) => {
		if (!state.existing) return fs.existsSync(p);
		state.checked.push(p);
		return state.existing(p);
	};
	return { ...fs, default: { ...fs, existsSync }, existsSync };
});

vi.mock("../../python-detector", () => ({
	parsePythonCommand: (cmd: string) => {
		if (state.parseThrows !== null) throw state.parseThrows;
		return [cmd, ["-u"]];
	},
}));
vi.mock("../../python-env-manager", () => ({
	getConfiguredPythonPath: () => {
		if (state.pythonThrows !== null) throw state.pythonThrows;
		return "python3";
	},
	pythonEnvManager: { getPythonEnv: () => ({ PYTHONSAFE: "1" }) },
}));
vi.mock("../../platform", () => ({ getOllamaInstallCommand: () => "curl -fsSL https://ollama.com/install.sh | sh" }));
vi.mock("../open-terminal-command", () => ({
	openTerminalWithCommand: async (command: string) => {
		if (state.terminalFails !== null) throw state.terminalFails;
		state.terminal.push(command);
	},
}));
vi.mock("../../services/ollama-portable", () => ({
	ensureOllamaReady: async (url: string, onProgress: (p: unknown) => void, options: unknown) => {
		state.ensureCalls.push([url, options]);
		onProgress({ stage: "starting" });
		return state.ensure;
	},
	deleteModel: async (url: string, name: string) => {
		state.deleteCalls.push([url, name]);
		return state.deleteAnswer;
	},
}));

import { IPC_CHANNELS } from "../../../shared/constants";

/** Joined by the handler with the platform separators. */
const PACKAGED_DETECTOR = path.join("/opt/app/resources", "backend", "ollama_model_detector.py");

const STALLED =
	"Le téléchargement ne progresse plus. Vérifiez que le serveur Ollama tourne, votre connexion et l'espace disque disponible, puis relancez.";

function call(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
	return callWith({}, channel, ...args);
}

function callWith(event: unknown, channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`No handler for ${channel}`);
	return Promise.resolve(handler(event, ...args)) as Promise<Record<string, unknown>>;
}

async function load(): Promise<void> {
	vi.resetModules();
	state.handlers.clear();
	const { registerOllamaHandlers } = await import("../ollama-handlers");
	registerOllamaHandlers();
}

const child = (i = state.spawned.length - 1) => state.spawned[i].child;
const out = (c: Child, text: string) => c.stdout.emit("data", Buffer.from(text));
const err = (c: Child, text: string) => c.stderr.emit("data", Buffer.from(text));
const progress = () => state.windows[0].sent.map(([, payload]) => payload);

beforeEach(async () => {
	Object.assign(state, {
		packaged: false,
		existing: () => true,
		checked: [],
		spawned: [],
		spawnThrows: false,
		pythonThrows: null,
		parseThrows: null,
		terminal: [],
		terminalFails: null,
		ensure: { success: true, running: true, url: "http://localhost:11434", managed: true },
		ensureCalls: [],
		deleteAnswer: { success: true },
		deleteCalls: [],
		windows: [{ destroyed: false, sent: [] }],
	});
	await load();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("installing, preparing and deleting", () => {
	it("opens a terminal on the platform's install command", async () => {
		expect(await call(IPC_CHANNELS.OLLAMA_INSTALL)).toEqual({
			success: true,
			data: { command: "curl -fsSL https://ollama.com/install.sh | sh" },
		});
		expect(state.terminal).toEqual(["curl -fsSL https://ollama.com/install.sh | sh"]);
	});

	it("reports a terminal it could not open", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		state.terminalFails = new Error("no terminal found");
		expect(await call(IPC_CHANNELS.OLLAMA_INSTALL)).toEqual({
			success: false,
			error: "Failed to open terminal for installation: no terminal found",
		});
		state.terminalFails = "odd";
		expect((await call(IPC_CHANNELS.OLLAMA_INSTALL)).error).toBe(
			"Failed to open terminal for installation: Unknown error",
		);
	});

	it("prepares Ollama on the default address, its progress sent to the asking window", async () => {
		const sent: unknown[][] = [];
		const event = { sender: { send: (...args: unknown[]) => sent.push(args) } };
		expect(await callWith(event, IPC_CHANNELS.OLLAMA_ENSURE, "  ")).toEqual({
			success: true,
			data: { running: true, url: "http://localhost:11434", managed: true },
		});
		await callWith(event, IPC_CHANNELS.OLLAMA_ENSURE, " http://gpu:11434 ");
		await callWith(event, IPC_CHANNELS.OLLAMA_ENSURE);
		expect(state.ensureCalls).toEqual([
			["http://localhost:11434", { forceRestart: true }],
			["http://gpu:11434", { forceRestart: true }],
			["http://localhost:11434", { forceRestart: true }],
		]);
		expect(sent[0]).toEqual([IPC_CHANNELS.OLLAMA_INSTALL_PROGRESS, { stage: "starting" }]);

		state.ensure = { success: false, error: "port in use" };
		expect(await callWith(event, IPC_CHANNELS.OLLAMA_ENSURE)).toEqual({ success: false, error: "port in use" });
		state.ensure = { success: false };
		expect(await callWith(event, IPC_CHANNELS.OLLAMA_ENSURE)).toEqual({
			success: false,
			error: "Échec de la préparation d'Ollama.",
		});
	});

	it("deletes a named model on the configured server", async () => {
		expect(await call(IPC_CHANNELS.OLLAMA_DELETE_MODEL, "  ")).toEqual({
			success: false,
			error: "Nom de modèle manquant.",
		});
		expect(await call(IPC_CHANNELS.OLLAMA_DELETE_MODEL)).toEqual({ success: false, error: "Nom de modèle manquant." });
		expect(await call(IPC_CHANNELS.OLLAMA_DELETE_MODEL, " llama3 ")).toEqual({
			success: true,
			data: { deleted: "llama3" },
		});
		await call(IPC_CHANNELS.OLLAMA_DELETE_MODEL, "qwen", " http://gpu:11434 ");
		expect(state.deleteCalls).toEqual([
			["http://localhost:11434", "llama3"],
			["http://gpu:11434", "qwen"],
		]);
		state.deleteAnswer = { success: false, error: "model not found" };
		expect(await call(IPC_CHANNELS.OLLAMA_DELETE_MODEL, "x")).toEqual({ success: false, error: "model not found" });
		state.deleteAnswer = { success: false };
		expect(await call(IPC_CHANNELS.OLLAMA_DELETE_MODEL, "x")).toEqual({
			success: false,
			error: "Échec de la suppression de x.",
		});
	});
});

describe("OLLAMA_LIST_MODELS", () => {
	it("runs the detector with the configured Python and answers its models", async () => {
		const pending = call(IPC_CHANNELS.OLLAMA_LIST_MODELS, "http://gpu:11434");
		const [run] = state.spawned;
		expect(run.cmd).toBe("python3");
		expect(run.args.slice(0, 1)).toEqual(["-u"]);
		expect(run.args.slice(1, 2)[0]).toMatch(/ollama_model_detector\.py$/);
		expect(run.args.slice(2)).toEqual(["list-models", "--base-url", "http://gpu:11434"]);
		out(run.child, '{"success":true,"data":{"models":[{"name":"llama3"}],');
		out(run.child, '"count":1,"url":"http://gpu:11434"}}');
		err(run.child, "warning");
		run.child.emit("close", 0);
		expect(await pending).toEqual({ success: true, data: { models: [{ name: "llama3" }], count: 1 } });
	});

	it("looks for the packaged detector first", async () => {
		state.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: "/opt/app/resources", configurable: true });
		const pending = call(IPC_CHANNELS.OLLAMA_LIST_MODELS);
		expect(state.checked[0]).toBe(PACKAGED_DETECTOR);
		expect(state.spawned[0].args).toEqual(["-u", PACKAGED_DETECTOR, "list-models"]);
		child().emit("close", 1);
		await pending;
	});

	it.each([
		["an exit with its error output", "model store locked", 3, "", "model store locked"],
		["an exit without output", "", 3, "", "Exit code 3"],
		["a success with nothing on stdout", "", 0, "", "Exit code 0"],
		["output that is not JSON", "", 0, "oops", "Invalid JSON: oops"],
		["a failure document without a message", "", 0, '{"success":false}', "Failed to list Ollama models"],
	])("reports %s", async (_label, stderr, code, stdout, error) => {
		const pending = call(IPC_CHANNELS.OLLAMA_LIST_MODELS);
		if (stdout) out(child(), stdout);
		if (stderr) err(child(), stderr);
		child().emit("close", code);
		expect(await pending).toEqual({ success: false, error });
	});

	it("reports a detector that cannot start, and ignores what it does after", async () => {
		const pending = call(IPC_CHANNELS.OLLAMA_LIST_MODELS);
		child().emit("error", new Error("spawn python3 ENOENT"));
		child().emit("close", 0);
		expect(await pending).toEqual({ success: false, error: "spawn python3 ENOENT" });
	});

	it("gives up on a detector silent for 10 seconds", async () => {
		vi.useFakeTimers();
		const pending = call(IPC_CHANNELS.OLLAMA_LIST_MODELS);
		await vi.advanceTimersByTimeAsync(10_000);
		expect(await pending).toEqual({ success: false, error: "Timeout" });
		expect(child().killed).toBe(1);
		child().emit("close", 0);
		child().emit("error", new Error("late"));
	});

	it("answers the same request twice in a row from one run, then runs again", async () => {
		vi.useFakeTimers();
		const first = call(IPC_CHANNELS.OLLAMA_LIST_MODELS);
		const second = call(IPC_CHANNELS.OLLAMA_LIST_MODELS);
		expect(state.spawned).toHaveLength(1);
		out(child(), '{"success":true,"data":{"models":[],"count":0}}');
		child().emit("close", 0);
		expect(await first).toEqual(await second);
		await vi.advanceTimersByTimeAsync(2_000);
		const third = call(IPC_CHANNELS.OLLAMA_LIST_MODELS);
		expect(state.spawned).toHaveLength(2);
		child().emit("close", 1);
		await third;
	});

	it("reports a detector script it cannot find, saying where it looked in debug mode", async () => {
		state.existing = () => false;
		vi.stubEnv("DEBUG", "1");
		const errors: unknown[][] = [];
		vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => errors.push(args));
		expect(await call(IPC_CHANNELS.OLLAMA_LIST_MODELS)).toEqual({
			success: false,
			error: "ollama_model_detector.py script not found",
		});
		expect(errors[0][0]).toBe("[OllamaDetector] Python script not found. Searched paths:");
		// A cached answer in debug mode is still the cached answer
		expect(await call(IPC_CHANNELS.OLLAMA_LIST_MODELS)).toEqual({
			success: false,
			error: "ollama_model_detector.py script not found",
		});
		state.existing = () => true;
		vi.stubEnv("DEBUG", "1");
		const pending = call(IPC_CHANNELS.OLLAMA_LIST_MODELS, "http://other:1");
		child().emit("close", 1);
		await pending;
		expect(state.spawned).toHaveLength(1);
	});

	it("reports a Python it cannot resolve", async () => {
		state.pythonThrows = new Error("no Python found");
		expect(await call(IPC_CHANNELS.OLLAMA_LIST_MODELS)).toEqual({ success: false, error: "no Python found" });
		state.pythonThrows = "odd";
		expect(await call(IPC_CHANNELS.OLLAMA_LIST_MODELS, "http://b:1")).toEqual({
			success: false,
			error: "Failed to list Ollama models",
		});
	});
});

describe("how a pull ends", () => {
	const pull = (model?: unknown, baseUrl?: string) => call(IPC_CHANNELS.OLLAMA_PULL_MODEL, model, baseUrl);

	it("reads progress lines split across chunks, and skips what is not progress", async () => {
		state.windows.push({ destroyed: true, sent: [] });
		const pending = pull("llama3", "  ");
		expect(state.spawned[0].args.slice(2)).toEqual(["pull-model", "llama3"]);
		err(child(), '{"status":"pulling manifest"}\n\nnot json\n{"completed":5,');
		err(child(), '"total":0}\n{"status":"verifying","completed":1,"total":4}\n');
		out(child(), '{"success":true,"data":{"model":"llama3","status":"completed","output":[]}}');
		child().emit("close", 0);
		expect((await pending).success).toBe(true);
		expect(progress()).toEqual([
			{ modelName: "llama3", status: "downloading", completed: 5, total: 0, percentage: 0 },
			{ modelName: "llama3", status: "verifying", completed: 1, total: 4, percentage: 25 },
			{ modelName: "llama3", status: "completed", completed: 0, total: 0, percentage: 100, error: undefined },
		]);
		expect(state.windows[1].sent).toEqual([]);
	});

	it("calls a pull without progress for 10 minutes stalled, and stops it", async () => {
		vi.useFakeTimers();
		const pending = pull("big");
		await vi.advanceTimersByTimeAsync(9 * 60_000);
		err(child(), '{"completed":1,"total":2}\n');
		await vi.advanceTimersByTimeAsync(9 * 60_000);
		expect(child().killed).toBe(0);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(child().killed).toBe(1);
		child().emit("close", null);
		expect(await pending).toEqual({ success: false, error: STALLED });
		expect(progress().at(-1)).toMatchObject({ status: "failed", error: STALLED });
	});

	it.each([
		["a failure document without a message, with error output", '{"success":false}', "disk full", 1, "disk full"],
		["a failure document without a message", '{"success":false}', "", 2, "Échec du téléchargement (code 2)"],
		["text that is not JSON, then success", "done", "", 0, "Invalid JSON: done"],
		["text that is not JSON, then a failure", "done", "registry down", 1, "registry down"],
		["nothing, then a failure", "", "", 4, "Échec du téléchargement (code 4)"],
	])("reports %s", async (_label, stdout, stderr, code, error) => {
		const pending = pull("m");
		if (stdout) out(child(), stdout);
		if (stderr) err(child(), stderr);
		child().emit("close", code);
		expect(await pending).toEqual({ success: false, error });
		expect((await call(IPC_CHANNELS.OLLAMA_ACTIVE_PULLS)).data).toEqual({ models: [] });
	});

	it("reports a detector that cannot start", async () => {
		const pending = pull("m");
		child().emit("error", new Error("spawn ENOENT"));
		expect(await pending).toEqual({ success: false, error: "spawn ENOENT" });
	});

	it("frees the model's slot when the process cannot even be created", async () => {
		state.spawnThrows = true;
		await expect(pull("m")).rejects.toThrow("spawn EACCES");
		await vi.waitFor(async () =>
			expect((await call(IPC_CHANNELS.OLLAMA_ACTIVE_PULLS)).data).toEqual({ models: [] }),
		);
	});

	it("reports a detector it cannot find or a Python it cannot read", async () => {
		state.existing = () => false;
		expect(await pull("m")).toEqual({ success: false, error: "ollama_model_detector.py script not found" });
		state.existing = () => true;
		state.parseThrows = new Error("bad python path");
		expect(await pull("m")).toEqual({ success: false, error: "bad python path" });
		state.parseThrows = "odd";
		expect(await pull("m")).toEqual({ success: false, error: "Failed to pull model" });
		expect(state.spawned).toEqual([]);
	});

	it("looks for the packaged detector first", async () => {
		state.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: "/opt/app/resources", configurable: true });
		const pending = pull("m");
		expect(state.spawned[0].args[1]).toBe(PACKAGED_DETECTOR);
		child().emit("close", 1);
		await pending;
	});

	it("needs a model name, and cancels nothing without one", async () => {
		expect(await pull(undefined)).toEqual({ success: false, error: "Nom de modèle manquant." });
		expect(await call(IPC_CHANNELS.OLLAMA_CANCEL_PULL)).toEqual({ success: true, data: { cancelled: false } });
	});
});
