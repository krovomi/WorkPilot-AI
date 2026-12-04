/**
 * Dictation, the rest of its life: one session at a time and a checked
 * request; the model download mode; the runner's error, its silence past the
 * timeout, its failure to start, its stdin or its end close the session; a
 * line or an end from a session already closed changes nothing; chunks and
 * cancels for another session are refused.
 */
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	spawn: vi.fn(),
	quit: [] as (() => void)[],
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
	app: { on: (_name: string, fn: () => void) => h.quit.push(fn), getPath: () => "/user-data" },
}));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerDictationHandlers } from "../dictation-handlers";

const C = IPC_CHANNELS;
type Child = EventEmitter & { stdout: PassThrough; stderr: PassThrough; stdin: PassThrough; kill: ReturnType<typeof vi.fn> };
const newChild = (): Child =>
	Object.assign(new EventEmitter(), {
		stdout: new PassThrough(),
		stderr: new PassThrough(),
		stdin: new PassThrough(),
		kill: vi.fn(),
	});
let child: Child;
let owner: EventEmitter & { id: number; mainFrame: object };
let python: string | null;
let backend: string | null;
const event = () => ({ sender: owner, senderFrame: owner.mainFrame });
const start = (...args: unknown[]) => h.handlers.get(C.DICTATION_START)?.(event(), ...args) as Promise<unknown>;
const transcribe = (...args: unknown[]) => h.handlers.get(C.DICTATION_TRANSCRIBE)?.(event(), ...args);
const cancel = (id: string) => h.handlers.get(C.DICTATION_CANCEL)?.(event(), id);
const ready = async (id = "s") => {
	const answer = start(id, false);
	child.stdout.write('{"ready":true}\n');
	expect(await answer).toEqual({ ready: true });
};

beforeEach(() => {
	h.handlers.clear();
	h.quit.length = 0;
	h.spawn.mockReset();
	child = newChild();
	h.spawn.mockImplementation(() => child);
	owner = Object.assign(new EventEmitter(), { id: 1, mainFrame: {} });
	python = "python";
	backend = "backend";
	registerDictationHandlers(
		() => python,
		() => backend,
		() => ({ webContents: owner }) as never,
		() => ({ PYTHONNOUSERSITE: "1" }),
	);
});
afterEach(() => {
	vi.useRealTimers();
});

describe("dictation:start", () => {
	it("refuses a second session, a request it cannot read and a missing Python or backend", async () => {
		await ready();
		await expect(start("t", false)).resolves.toEqual({ error: "busy" });
		cancel("s");
		for (const args of [[1, false], ["x".repeat(81), false], ["s", "yes"], ["s", false, 5]]) {
			await expect(start(...args)).resolves.toEqual({ error: "request" });
		}
		python = null;
		await expect(start("s", false)).resolves.toEqual({ error: "dependency" });
		python = "python";
		backend = null;
		await expect(start("s", false)).resolves.toEqual({ error: "dependency" });
		expect(h.spawn).toHaveBeenCalledTimes(1);
	});

	it("downloads the model online for a project, then closes the session", async () => {
		const answer = start("s", true, "/work/app");
		expect(h.spawn).toHaveBeenCalledWith(
			"python",
			[
				"-u",
				path.join("backend", "runners", "dictation_runner.py"),
				"--cache",
				path.join("/user-data", "speech-models"),
				"--download",
				"--project",
				"/work/app",
			],
			{
				windowsHide: true,
				stdio: "pipe",
				env: { PYTHONNOUSERSITE: "1", PYTHONIOENCODING: "utf-8", HF_HUB_DISABLE_TELEMETRY: "1" },
			},
		);
		child.stdout.write('{"ready":true}\n');
		await expect(answer).resolves.toEqual({ ready: true });
		expect(child.kill).toHaveBeenCalledOnce();
		// The session is over: a new one may start.
		child = newChild();
		await ready("t");
	});

	it("passes the runner's error on and closes the session", async () => {
		const answer = start("s", false);
		child.stdout.write('{"error":"no model"}\n');
		await expect(answer).resolves.toEqual({ error: "no model" });
		expect(child.kill).toHaveBeenCalledOnce();
	});

	it("gives up on a runner silent past the timeout", async () => {
		vi.useFakeTimers();
		const answer = start("s", false);
		await vi.advanceTimersByTimeAsync(120_000);
		await expect(answer).resolves.toEqual({ error: "timeout" });
		expect(child.kill).toHaveBeenCalledOnce();
	});

	it("closes the session when the runner cannot start, its stdin fails or it ends", async () => {
		let answer = start("s", false);
		child.emit("error", new Error("ENOENT"));
		await expect(answer).resolves.toEqual({ error: "dependency" });
		child = newChild();
		await ready();
		const chunk = transcribe("s", new ArrayBuffer(4), "fr");
		child.stdin.emit("error", new Error("EPIPE"));
		await expect(chunk).resolves.toEqual({ error: "cancelled" });
		child = newChild();
		answer = start("s", false);
		child.emit("close");
		await expect(answer).resolves.toEqual({ error: "transcription" });
		child = newChild();
		await ready();
		owner.emit("render-process-gone");
		expect(child.kill).toHaveBeenCalledOnce();
	});

	it("ignores what a session already closed still says or does", async () => {
		await ready();
		const old = child;
		cancel("s");
		child = newChild();
		await ready("t");
		old.stdout.write('{"text":"late"}\n');
		old.stdin.emit("error", new Error("EPIPE"));
		old.emit("error", new Error("late"));
		old.emit("close");
		owner.emit("destroyed");
		// The live session was closed by its owner going, not by the old child.
		expect(child.kill).toHaveBeenCalledOnce();
		await new Promise((resolve) => setImmediate(resolve));
		expect(owner.listenerCount("destroyed")).toBe(0);
	});
});

describe("dictation:transcribe and cancel", () => {
	it("refuse a chunk or a cancel for another session, and a chunk they cannot read", async () => {
		expect(transcribe("s", new ArrayBuffer(4), "fr")).toEqual({ error: "cancelled" });
		cancel("s");
		h.quit[0]();
		await ready();
		expect(transcribe("other", new ArrayBuffer(4), "fr")).toEqual({ error: "cancelled" });
		expect(
			h.handlers.get(C.DICTATION_TRANSCRIBE)?.({ sender: owner, senderFrame: {} }, "s", new ArrayBuffer(4), "fr"),
		).toEqual({ error: "cancelled" });
		expect(transcribe("s", "audio", "fr")).toEqual({ error: "request" });
		expect(transcribe("s", new ArrayBuffer(4), 3)).toEqual({ error: "request" });
		expect(transcribe("s", new ArrayBuffer(4), "klingon")).toEqual({ error: "request" });
		cancel("other");
		h.handlers.get(C.DICTATION_CANCEL)?.({ sender: owner, senderFrame: {} }, "s");
		expect(child.kill).not.toHaveBeenCalled();
		const chunk = transcribe("s", new ArrayBuffer(4), "en");
		expect(child.stdin.read()?.toString()).toBe(`${JSON.stringify({ audio: "AAAAAA==", language: "en" })}\n`);
		child.stdout.write('{"text":"hello"}\n');
		await expect(chunk).resolves.toEqual({ text: "hello" });
	});
});
