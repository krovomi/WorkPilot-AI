/**
 * Prompt optimizer channels: an optimization runs on a registered project
 * with the backend's runner, the configured Python, the runner environment
 * and the page's model; a missing project, runner or Python, or a failure
 * to start, is sent as an error; the service's events reach the window.
 */
import { EventEmitter } from "node:events";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWindow } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => ({
	listeners: new Map<string, Handler>(),
	project: { path: "/work/app" } as { path: string } | undefined,
	runnerExists: true,
	python: "/venv/bin/python" as string | null,
	runnerEnv: vi.fn(async (..._args: unknown[]): Promise<Record<string, string>> => ({ RUNNER: "1" })),
	service: null as unknown as EventEmitter & { optimize: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> },
}));
vi.mock("electron", () => ({
	ipcMain: { on: (channel: string, fn: Handler) => h.listeners.set(channel, fn) },
}));
vi.mock("node:fs", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs")>()),
	existsSync: () => h.runnerExists,
}));
vi.mock("../../project-store", () => ({ projectStore: { getProject: () => h.project } }));
vi.mock("../../prompt-optimizer-service", async () => {
	const { EventEmitter } = await import("node:events");
	h.service = Object.assign(new EventEmitter(), { optimize: vi.fn(), cancel: vi.fn() });
	return { PROMPT_OPTIMIZER_RUNNER: "runners/prompt_optimizer_runner.py", promptOptimizerService: h.service };
});
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => h.python }));
vi.mock("../../services/page-llm-config", () => ({
	getPageFeatureSettings: () => ({ model: "sonnet", thinkingLevel: "medium" }),
}));
vi.mock("../../updater/path-resolver", () => ({ getEffectiveSourcePath: () => "/app/backend" }));
vi.mock("../github/utils/runner-env", () => ({ getRunnerEnv: h.runnerEnv }));
vi.mock("../../../shared/utils/debug-logger", () => ({ debugError: vi.fn() }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerPromptOptimizerHandlers } from "../prompt-optimizer-handlers";

const C = IPC_CHANNELS;
const optimize = (...args: unknown[]) => h.listeners.get(C.PROMPT_OPTIMIZER_OPTIMIZE)?.({}, ...args);
let win: ReturnType<typeof fakeWindow> | null;
const errors = () => win?.sent.filter(([channel]) => channel === C.PROMPT_OPTIMIZER_ERROR).map(([, e]) => e);

beforeEach(() => {
	h.listeners.clear();
	h.service.removeAllListeners();
	h.service.optimize.mockReset();
	h.service.cancel.mockReset();
	h.project = { path: "/work/app" };
	h.runnerExists = true;
	h.python = "/venv/bin/python";
	win = fakeWindow();
	registerPromptOptimizerHandlers(() => win as never);
});

describe("promptOptimizer:optimize", () => {
	it("runs on the project with the backend's runner, Python, runner environment and the page's model", async () => {
		await optimize("p1", "make it faster", "coder");
		expect(h.runnerEnv).toHaveBeenCalledWith({}, { page: "prompt-optimizer" });
		expect(h.service.optimize).toHaveBeenCalledWith(
			{ projectDir: "/work/app", prompt: "make it faster", agentType: "coder", model: "sonnet", thinkingLevel: "medium" },
			{ pythonPath: "/venv/bin/python", backendPath: "/app/backend", env: { RUNNER: "1" } },
		);
		expect(errors()).toEqual([]);
	});

	it("sends an error for a missing project, runner or Python, or a failure to start", async () => {
		h.project = undefined;
		await optimize("ghost", "x", "coder");
		h.project = { path: "/work/app" };
		h.runnerExists = false;
		await optimize("p1", "x", "coder");
		h.runnerExists = true;
		h.python = null;
		await optimize("p1", "x", "coder");
		h.python = "/venv/bin/python";
		h.runnerEnv.mockRejectedValueOnce(new Error("no profile"));
		await optimize("p1", "x", "coder");
		h.service.optimize.mockImplementationOnce(() => {
			throw "spawn EACCES";
		});
		await optimize("p1", "x", "coder");
		expect(errors()).toEqual([
			{ code: "project_not_found", message: "ghost" },
			{ code: "runner_missing", message: path.join("/app/backend", "runners/prompt_optimizer_runner.py") },
			{ code: "python_missing", message: "" },
			{ code: "spawn_failed", message: "no profile" },
			{ code: "spawn_failed", message: "spawn EACCES" },
		]);
	});

	it("cancels, and forwards the service's events to the window", () => {
		h.listeners.get(C.PROMPT_OPTIMIZER_CANCEL)?.({});
		expect(h.service.cancel).toHaveBeenCalled();
		h.service.emit("stream-chunk", "abc");
		h.service.emit("status", "thinking");
		h.service.emit("error", { code: "runner_failed", message: "x" });
		h.service.emit("complete", { prompt: "better" });
		expect(win?.sent).toEqual([
			[C.PROMPT_OPTIMIZER_STREAM_CHUNK, "abc"],
			[C.PROMPT_OPTIMIZER_STATUS, "thinking"],
			[C.PROMPT_OPTIMIZER_ERROR, { code: "runner_failed", message: "x" }],
			[C.PROMPT_OPTIMIZER_COMPLETE, { prompt: "better" }],
		]);
	});
});
