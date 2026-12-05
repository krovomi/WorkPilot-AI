/**
 * @vitest-environment node
 *
 * One translation at a time: a run the person cancels, or one a newer run
 * replaces, answers "cancelled" whenever its process closes, even after the
 * newer run started. Also the runner's failures, the history and the
 * packaged backend's path.
 */

import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
type FakeProc = EventEmitter & {
	stdout: EventEmitter;
	stderr: EventEmitter;
	kill: ReturnType<typeof vi.fn>;
	args: string[];
};

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	procs: [] as FakeProc[],
	packaged: false,
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return state.packaged;
		},
		getAppPath: () => path.join("/repo", "apps", "frontend"),
	},
	ipcMain: {
		handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler),
	},
}));
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => "python3" }));
vi.mock("../../python-detector", () => ({ parsePythonCommand: (p: string) => [p, []] }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({}) }));
vi.mock("node:child_process", () => ({
	spawn: (_cmd: string, args: string[]) => {
		const proc = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
			kill: vi.fn(),
			args,
		});
		state.procs.push(proc);
		return proc;
	},
}));

import {
	parseRunnerLine,
	registerCrossLanguageTranslationHandlers,
	resolveBackendPath,
} from "../cross-language-translation-handlers";

registerCrossLanguageTranslationHandlers();

const sent: unknown[] = [];
let destroyed = false;
const event = {
	sender: {
		isDestroyed: () => destroyed,
		send: (_channel: string, text: unknown) => sent.push(text),
	},
};

let projectDir: string;

beforeEach(() => {
	state.procs.length = 0;
	sent.length = 0;
	destroyed = false;
	projectDir = mkdtempSync(path.join(tmpdir(), "cross-lang-runs-"));
});
afterEach(() => rmSync(projectDir, { recursive: true, force: true }));

function call(channel: string, ...args: unknown[]) {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return handler(event, ...args) as Promise<Record<string, unknown>>;
}

const translate = (params: Record<string, unknown> = {}) =>
	call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_TRANSLATE, {
		projectDir,
		sourceLang: "go",
		targetLang: "rust",
		code: "package main\n",
		...params,
	});

/** The process of the run started last, once it is spawned. */
async function started(count: number): Promise<FakeProc> {
	await vi.waitFor(() => expect(state.procs).toHaveLength(count));
	return state.procs[count - 1];
}

const history = () =>
	call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_GET_HISTORY, projectDir) as Promise<{
		data: Array<{ status: string }>;
	}>;

describe("one translation at a time", () => {
	it("answers cancelled for a cancelled run, even when a newer run starts before it closes", async () => {
		const first = translate();
		const firstProc = await started(1);
		expect(await call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_CANCEL)).toEqual({ success: true });
		expect(firstProc.kill).toHaveBeenCalledWith("SIGTERM");

		const second = translate();
		const secondProc = await started(2);
		firstProc.emit("close", null);
		expect(await first).toEqual({ success: false, error: "cancelled", cancelled: true });

		secondProc.stdout.emit("data", Buffer.from('__RESULT__:{"translated_code":"fn main() {}"}\n'));
		secondProc.emit("close", 0);
		expect(await second).toEqual({ success: true, data: { translated_code: "fn main() {}" } });
		expect((await history()).data.map((entry) => entry.status).sort()).toEqual([
			"cancelled",
			"complete",
		]);
	});

	it("answers cancelled for a run a newer one replaced", async () => {
		const first = translate();
		const firstProc = await started(1);
		const second = translate();
		const secondProc = await started(2);
		expect(firstProc.kill).toHaveBeenCalledWith("SIGTERM");
		firstProc.emit("close", null);
		expect(await first).toMatchObject({ cancelled: true });
		// The newer run is still the one a cancel stops.
		expect(await call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_CANCEL)).toEqual({ success: true });
		secondProc.emit("close", null);
		expect(await second).toMatchObject({ cancelled: true });
	});

	it("says when no translation runs", async () => {
		expect(await call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_CANCEL)).toEqual({
			success: false,
			error: "No translation in progress",
		});
	});
});

describe("runner failures", () => {
	it("says the exit code and the end of the error output", async () => {
		const run = translate({ preserveComments: true, generateTests: true });
		const proc = await started(1);
		expect(proc.args.slice(-2)).toEqual(["--preserve-comments", "--generate-tests"]);
		proc.stderr.emit("data", Buffer.from("one\ntwo\nthree\nTraceback: boom\n"));
		proc.emit("close", 1);
		expect(await run).toEqual({ success: false, error: "exit 1 — two three Traceback: boom" });
		expect((await history()).data[0].status).toBe("failed");
	});

	it("says only the exit when the runner wrote nothing, and ? without a code", async () => {
		const run = translate();
		(await started(1)).emit("close", null);
		expect(await run).toEqual({ success: false, error: "exit ?" });
	});

	it("says why the runner could not start, and frees the slot", async () => {
		const run = translate();
		(await started(1)).emit("error", new Error("spawn python3 ENOENT"));
		expect(await run).toEqual({ success: false, error: "spawn python3 ENOENT" });
		expect(await call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_CANCEL)).toMatchObject({ success: false });
	});

	it("streams text only to a window still open, and reads a last line without newline", async () => {
		const run = translate();
		const proc = await started(1);
		proc.stdout.emit("data", Buffer.from('Loading model...\n__DELTA__:"fn"\n'));
		destroyed = true;
		proc.stdout.emit("data", Buffer.from('__DELTA__:" main"\n__RESULT__:{"translated_code":"x"}'));
		proc.emit("close", 0);
		expect(await run).toMatchObject({ success: true, data: { translated_code: "x" } });
		expect(sent).toEqual(["fn"]);
	});
});

describe("history", () => {
	const file = () => path.join(projectDir, ".workpilot", "translation_history.json");

	it("reads an empty history from a missing, broken or non-list file, and limits what it answers", async () => {
		expect(await history()).toEqual({ success: true, data: [] });
		mkdirSync(path.dirname(file()), { recursive: true });
		writeFileSync(file(), "{ broken");
		expect(await history()).toEqual({ success: true, data: [] });
		writeFileSync(file(), JSON.stringify({ not: "a list" }));
		expect(await history()).toEqual({ success: true, data: [] });
		writeFileSync(file(), JSON.stringify([{ id: "1" }, { id: "2" }, { id: "3" }]));
		expect(await call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_GET_HISTORY, projectDir, 2)).toEqual({
			success: true,
			data: [{ id: "1" }, { id: "2" }],
		});
	});

	it("clears the history, and says when it cannot", async () => {
		mkdirSync(path.dirname(file()), { recursive: true });
		writeFileSync(file(), "[]");
		expect(await call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_CLEAR_HISTORY, projectDir)).toEqual({
			success: true,
		});
		expect(await call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_CLEAR_HISTORY, projectDir)).toEqual({
			success: true,
		});
		// A folder where the file would be cannot be unlinked.
		mkdirSync(file());
		const answer = await call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_CLEAR_HISTORY, projectDir);
		expect(answer.success).toBe(false);
		expect(String(answer.error)).toMatch(/Error/);
	});

	it("says when the history cannot be read", async () => {
		const answer = await call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_GET_HISTORY, 42);
		expect(answer.success).toBe(false);
		expect(String(answer.error)).toMatch(/TypeError/);
	});

	it("leaves the history alone when its entry is gone by the end of the run", async () => {
		const run = translate();
		const proc = await started(1);
		writeFileSync(file(), "[]");
		proc.emit("close", 1);
		await run;
		expect(JSON.parse(readFileSync(file(), "utf-8"))).toEqual([]);
	});
});

describe("parseRunnerLine", () => {
	it("ignores a marker whose payload is not what it should be", () => {
		expect(parseRunnerLine("__DELTA__:42")).toBeNull();
		expect(parseRunnerLine('__RESULT__:{"code":"x"}')).toBeNull();
		expect(parseRunnerLine("__RESULT__:null")).toBeNull();
		expect(parseRunnerLine("__ERROR__:{ broken")).toBeNull();
		expect(parseRunnerLine("__ERROR__:null")).toEqual({
			kind: "error",
			message: "Translation failed",
			code: "unknown",
		});
	});
});

describe("languages", () => {
	it("lists the languages, WLangage as a source only", async () => {
		const answer = (await call(IPC_CHANNELS.CROSS_LANG_TRANSLATION_GET_SUPPORTED_LANGUAGES)) as {
			data: Array<{ id: string; sourceOnly?: boolean }>;
		};
		expect(answer.data.find((language) => language.id === "wlangage")?.sourceOnly).toBe(true);
		expect(answer.data.map((language) => language.id)).toContain("csharp");
	});
});

describe("backend path", () => {
	it("uses the backend shipped with a packaged app", () => {
		state.packaged = true;
		const original = process.resourcesPath;
		Object.defineProperty(process, "resourcesPath", { value: "/opt/app/resources", configurable: true });
		try {
			expect(resolveBackendPath()).toBe(path.resolve("/opt/app/resources", "backend"));
		} finally {
			Object.defineProperty(process, "resourcesPath", { value: original, configurable: true });
			state.packaged = false;
		}
	});
});
