// @vitest-environment node
/**
 * InsightsExecutor: the insights runner is spawned as a fake child process;
 * the history file is written to the real temporary folder.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	spawned: [] as Array<{ command: string; args: string[]; options: Record<string, unknown>; child: unknown }>,
	historyAtSpawn: "" as string,
	rateLimit: { isRateLimited: false } as Record<string, unknown>,
}));

vi.mock("node:child_process", async () => {
	const { EventEmitter } = await vi.importActual<typeof import("node:events")>("node:events");
	const { readFileSync: read } = await vi.importActual<typeof import("node:fs")>("node:fs");
	class FakeChild extends EventEmitter {
		stdout = new EventEmitter();
		stderr = new EventEmitter();
		kill = vi.fn();
	}
	const spawn = (command: string, args: string[], options: Record<string, unknown>) => {
		const historyIndex = args.indexOf("--history-file");
		h.historyAtSpawn = read(args[historyIndex + 1], "utf-8");
		const child = new FakeChild();
		h.spawned.push({ command, args, options, child });
		return child;
	};
	const mod = { spawn };
	return { ...mod, default: mod };
});

vi.mock("../../rate-limit-detector", () => ({
	detectRateLimit: () => h.rateLimit,
	createSDKRateLimitInfo: (source: string, _d: unknown, extra: object) => ({ source, ...extra }),
}));

import type { InsightsConfig } from "../config";
import { InsightsExecutor } from "../insights-executor";

type FakeChild = import("node:events").EventEmitter & {
	stdout: import("node:events").EventEmitter;
	stderr: import("node:events").EventEmitter;
	kill: ReturnType<typeof vi.fn>;
};

let backend: string;
let executor: InsightsExecutor;
let emitted: Array<[string, ...unknown[]]>;

function makeConfig(source: string | null): InsightsConfig {
	return {
		getAutoBuildSourcePath: () => source,
		getProcessEnv: () => Promise.resolve({ PATH: "/usr/bin" }),
		getPythonPath: () => "/venv/bin/python",
	} as unknown as InsightsConfig;
}

function child(i = h.spawned.length - 1): FakeChild {
	return h.spawned[i].child as FakeChild;
}

function historyFile(i = h.spawned.length - 1): string {
	const args = h.spawned[i].args;
	return args[args.indexOf("--history-file") + 1];
}

/** Wait until the executor has spawned its process (after the async env lookup). */
async function started(count = 1) {
	await vi.waitFor(() => expect(h.spawned).toHaveLength(count));
}

beforeEach(() => {
	backend = mkdtempSync(path.join(tmpdir(), "insights-backend-"));
	mkdirSync(path.join(backend, "runners"));
	writeFileSync(path.join(backend, "runners", "insights_runner.py"), "");
	h.spawned = [];
	h.rateLimit = { isRateLimited: false };
	executor = new InsightsExecutor(makeConfig(backend));
	emitted = [];
	for (const name of ["status", "stream-chunk", "error", "sdk-rate-limit"]) {
		executor.on(name, (...args: unknown[]) => emitted.push([name, ...args]));
	}
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	rmSync(backend, { recursive: true, force: true });
	vi.restoreAllMocks();
});

describe("InsightsExecutor", () => {
	it("refuses without a backend folder", async () => {
		const bare = new InsightsExecutor(makeConfig(null));
		await expect(bare.execute("p1", "/proj", "hi", [])).rejects.toThrow("WorkPilot AI source not found");
	});

	it("refuses when the insights runner is missing", async () => {
		rmSync(path.join(backend, "runners", "insights_runner.py"));
		await expect(executor.execute("p1", "/proj", "hi", [])).rejects.toThrow("insights_runner.py not found");
	});

	it("runs the runner with the message, the history file, the model and Learning Mode", async () => {
		const history = [{ role: "user", content: "hi" }];
		const done = executor.execute(
			"p1",
			"/proj",
			"How is auth built?",
			history,
			{ model: "opus", thinkingLevel: "high" } as never,
			{ enabled: true, level: "" },
		);
		await started();
		const { command, args, options } = h.spawned[0];
		expect(command).toBe("/venv/bin/python");
		expect(options).toMatchObject({ cwd: backend, env: { PATH: "/usr/bin" } });
		expect(args).toEqual([
			path.join(backend, "runners", "insights_runner.py"),
			"--project-dir",
			"/proj",
			"--message",
			"How is auth built?",
			"--history-file",
			historyFile(),
			"--model",
			"claude-opus-5-5",
			"--thinking-level",
			"high",
			"--learning-mode",
			"--explanation-level",
			"intermediate",
		]);
		expect(JSON.parse(h.historyAtSpawn)).toEqual(history);
		expect(executor.isSessionActive("p1")).toBe(true);

		const proc = child();
		// A marker whose JSON is broken is dropped, not shown as text.
		proc.stdout.emit("data", Buffer.from('Auth uses OAuth.\n__TOOL_START__:{bad\n__TOOL_START__:{"name":"Read","input":"auth.ts"}\n'));
		proc.stdout.emit("data", Buffer.from('__TOOL_END__:{"name":"Read"}\n__TASK_SUGGESTION__:{"title":"Add 2FA"'));
		proc.stdout.emit("data", Buffer.from("}\nThe end"));
		proc.emit("close", 0);

		const result = await done;
		expect(result.fullResponse).toBe("Auth uses OAuth.\nThe end");
		expect(result.suggestedTask).toEqual({ title: "Add 2FA" });
		expect(result.toolsUsed).toEqual([{ name: "Read", input: "auth.ts", timestamp: expect.any(Date) }]);
		expect(emitted[0]).toEqual(["status", "p1", { phase: "thinking", message: "Processing your message..." }]);
		expect(emitted.at(-2)).toEqual(["stream-chunk", "p1", { type: "done" }]);
		expect(emitted.at(-1)).toEqual(["status", "p1", { phase: "complete" }]);
		expect(existsSync(historyFile())).toBe(false);
		expect(executor.isSessionActive("p1")).toBe(false);
	});

	it("falls back to Sonnet for a model it does not know", async () => {
		const done = executor.execute("p1", "/proj", "hi", [], { model: "gpt-9", thinkingLevel: "low" } as never);
		await started();
		expect(h.spawned[0].args).toContain("claude-sonnet-5-5");
		child().emit("close", 0);
		await done;
	});

	it("reports a failed run with the end of its error output, and a rate limit", async () => {
		h.rateLimit = { isRateLimited: true, resetTime: "5pm", limitType: "session" };
		const done = executor.execute("p1", "/proj", "hi", []);
		await started();
		child().stderr.emit("data", Buffer.from("You've hit your limit"));
		child().emit("close", 1);
		await expect(done).rejects.toThrow("Process exited with code 1\n\nError output:\nYou've hit your limit");
		expect(emitted.find(([n]) => n === "sdk-rate-limit")).toEqual(["sdk-rate-limit", { source: "other", projectId: "p1" }]);
		expect(emitted.find(([n]) => n === "error")?.[2]).toMatch(/^Process exited with code 1/);
		expect(existsSync(historyFile())).toBe(false);
	});

	it("reports a failed run without error output by its code alone", async () => {
		const done = executor.execute("p1", "/proj", "hi", []);
		await started();
		child().emit("close", 2);
		await expect(done).rejects.toThrow(/^Process exited with code 2$/);
		expect(emitted.some(([n]) => n === "sdk-rate-limit")).toBe(false);
	});

	it("rejects when the process cannot start, and removes the history file", async () => {
		const done = executor.execute("p1", "/proj", "hi", []);
		await started();
		child().emit("error", new Error("ENOENT"));
		await expect(done).rejects.toThrow("ENOENT");
		expect(emitted.at(-1)).toEqual(["error", "p1", "ENOENT"]);
		expect(existsSync(historyFile())).toBe(false);
		expect(executor.isSessionActive("p1")).toBe(false);
	});

	it.each(["close", "error"])("logs, and goes on, when the history file is already gone at %s", async (event) => {
		const done = executor.execute("p1", "/proj", "hi", []);
		await started();
		// A folder in its place: it exists, and unlinking it fails.
		const file = historyFile();
		rmSync(file);
		mkdirSync(file);
		if (event === "close") child().emit("close", 0);
		else child().emit("error", new Error("boom"));
		await done.catch(() => undefined);
		expect(console.error).toHaveBeenCalledWith("[Insights] Failed to cleanup history file:", expect.anything());
		rmSync(file, { recursive: true, force: true });
	});

	it("cancels the running session of a project before a new one", async () => {
		const first = executor.execute("p1", "/proj", "one", []);
		await started();
		const firstChild = child();
		const second = executor.execute("p1", "/proj", "two", []);
		expect(firstChild.kill).toHaveBeenCalled();
		await started(2);
		child(1).emit("close", 0);
		await second;
		firstChild.emit("close", 0);
		await first;
		expect(executor.cancelSession("p1")).toBe(false);
	});

	it("refuses when the history file cannot be written", async () => {
		const tmp = vi.spyOn(os, "tmpdir").mockReturnValue(path.join(backend, "missing", "dir"));
		await expect(executor.execute("p1", "/proj", "hi", [])).rejects.toThrow(
			"Failed to write conversation history to temp file",
		);
		tmp.mockRestore();
		expect(h.spawned).toEqual([]);
	});
});

describe("history file content", () => {
	it("is the conversation as JSON", async () => {
		const done = executor.execute("p1", "/proj", "hi", [{ role: "assistant", content: "é" }]);
		await started();
		expect(readFileSync(historyFile(), "utf-8")).toBe('[{"role":"assistant","content":"é"}]');
		child().emit("close", 0);
		await done;
	});
});
