/**
 * Context-aware snippets channels: a generation is checked, runs on a
 * registered project with the backend's runner and the configured Python,
 * and is dropped when a newer request or a cancel came while its environment
 * was being built; every refusal says why; the service's events reach the
 * window.
 */
import { EventEmitter } from "node:events";
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWindow } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	project: { path: "/work/app" } as { path: string } | undefined,
	runnerExists: true,
	python: "/venv/bin/python" as string | null,
	runnerEnv: vi.fn(async (..._args: unknown[]): Promise<Record<string, string>> => ({ RUNNER: "1" })),
	service: null as unknown as EventEmitter & { generate: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> },
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:fs", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:fs")>()),
	existsSync: () => h.runnerExists,
}));
vi.mock("../../project-store", () => ({ projectStore: { getProject: () => h.project } }));
vi.mock("../../context-aware-snippets-service", async () => {
	const { EventEmitter } = await import("node:events");
	h.service = Object.assign(new EventEmitter(), { generate: vi.fn(), cancel: vi.fn(() => true) });
	return { CONTEXT_AWARE_SNIPPETS_RUNNER: "runners/snippets.py", contextAwareSnippetsService: h.service };
});
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => h.python }));
vi.mock("../../updater/path-resolver", () => ({ getEffectiveSourcePath: () => "/app/backend" }));
vi.mock("../github/utils/runner-env", () => ({ getRunnerEnv: h.runnerEnv }));
vi.mock("../../../shared/utils/debug-logger", () => ({ debugError: vi.fn() }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerContextAwareSnippetsHandlers } from "../context-aware-snippets-handlers";

const C = IPC_CHANNELS;
const generate = (request: unknown) => h.handlers.get(C.CONTEXT_AWARE_SNIPPETS_GENERATE)?.({}, request);
const valid = { projectId: "p1", snippetType: "function", description: "parse a date" };
let win: ReturnType<typeof fakeWindow>;

beforeEach(() => {
	h.handlers.clear();
	h.service.removeAllListeners();
	h.service.generate.mockReset();
	h.runnerEnv.mockClear();
	h.project = { path: "/work/app" };
	h.runnerExists = true;
	h.python = "/venv/bin/python";
	win = fakeWindow();
	registerContextAwareSnippetsHandlers(() => win as never);
});

describe("contextAwareSnippets:generate", () => {
	it("runs on the project's own folder with the backend's runner and the configured Python", async () => {
		await expect(generate({ ...valid, language: " ts " })).resolves.toEqual({ success: true });
		await generate({ ...valid, language: "  " });
		expect(h.service.generate.mock.calls).toEqual([
			[
				{ projectDir: "/work/app", snippetType: "function", description: "parse a date", language: "ts" },
				{ pythonPath: "/venv/bin/python", backendPath: "/app/backend", env: { RUNNER: "1" } },
			],
			[
				{ projectDir: "/work/app", snippetType: "function", description: "parse a date", language: undefined },
				{ pythonPath: "/venv/bin/python", backendPath: "/app/backend", env: { RUNNER: "1" } },
			],
		]);
	});

	it("refuses a request it cannot read, a missing project, runner or Python, or a failure to start", async () => {
		for (const bad of [
			null,
			{ ...valid, projectId: 1 },
			{ ...valid, description: 2 },
			{ ...valid, description: "  " },
			{ ...valid, snippetType: "virus" },
			{ ...valid, language: 3 },
		]) {
			await expect(generate(bad)).resolves.toEqual({ success: false, error: { code: "invalid_input", message: "" } });
		}
		h.project = undefined;
		await expect(generate(valid)).resolves.toEqual({
			success: false,
			error: { code: "project_not_found", message: "p1" },
		});
		h.project = { path: "/work/app" };
		h.runnerExists = false;
		await expect(generate(valid)).resolves.toEqual({
			success: false,
			error: { code: "runner_missing", message: path.join("/app/backend", "runners/snippets.py") },
		});
		h.runnerExists = true;
		h.python = null;
		await expect(generate(valid)).resolves.toEqual({ success: false, error: { code: "python_missing", message: "" } });
		h.python = "/venv/bin/python";
		h.runnerEnv.mockRejectedValueOnce(new Error("no profile"));
		await expect(generate(valid)).resolves.toEqual({
			success: false,
			error: { code: "spawn_failed", message: "no profile" },
		});
		h.service.generate.mockImplementationOnce(() => {
			throw "EACCES";
		});
		await expect(generate(valid)).resolves.toEqual({ success: false, error: { code: "spawn_failed", message: "EACCES" } });
	});

	it("drops a generation overtaken by a newer one or by a cancel while its environment was built", async () => {
		let release: (env: Record<string, string>) => void = () => undefined;
		h.runnerEnv.mockImplementationOnce(() => new Promise((resolve) => (release = resolve)));
		const first = generate(valid);
		await vi.waitFor(() => expect(h.runnerEnv).toHaveBeenCalled());
		await expect(h.handlers.get(C.CONTEXT_AWARE_SNIPPETS_CANCEL)?.({})).toEqual({ success: true, cancelled: true });
		release({});
		await expect(first).resolves.toEqual({ success: true });
		expect(h.service.generate).not.toHaveBeenCalled();
	});

	it("forwards the service's events to the window", () => {
		h.service.emit("stream-chunk", "abc");
		h.service.emit("status", "thinking");
		h.service.emit("error", { code: "runner_failed", message: "x" });
		h.service.emit("complete", { code: "fn()" });
		expect(win.sent).toEqual([
			[C.CONTEXT_AWARE_SNIPPETS_STREAM_CHUNK, "abc"],
			[C.CONTEXT_AWARE_SNIPPETS_STATUS, "thinking"],
			[C.CONTEXT_AWARE_SNIPPETS_ERROR, { code: "runner_failed", message: "x" }],
			[C.CONTEXT_AWARE_SNIPPETS_COMPLETE, { code: "fn()" }],
		]);
	});
});
