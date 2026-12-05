/**
 * Channels that hand a request to a service and forward its events: the
 * request answers success or the service's error (and code playground,
 * natural-language git and pipeline generation report it as an event); each
 * service event reaches the window on its own channel, never a missing or
 * destroyed window.
 */
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { expectEventsForwarded } from "./service-event-cases";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => {
	const { EventEmitter } = require("node:events") as typeof import("node:events");
	const service = (methods: string[]) =>
		Object.assign(new EventEmitter(), Object.fromEntries(methods.map((m) => [m, vi.fn()]))) as EventEmitter &
			Record<string, ReturnType<typeof vi.fn>>;
	return {
		handlers: new Map<string, Handler>(),
		listeners: new Map<string, Handler>(),
		windows: [] as { webContents: { send: (...args: unknown[]) => void } }[],
		sent: [] as unknown[][],
		project: { path: "/work/app" } as { path: string } | undefined,
		page: { model: "page-model", thinkingLevel: "low" },
		migration: service(["startMigration", "cancel"]),
		profiler: service(["startProfiling", "cancel"]),
		pipeline: service(["generate", "cancel"]),
		visual: service(["run"]),
		playground: service(["generate"]),
		git: service(["execute"]),
	};
});
vi.mock("electron", () => ({
	BrowserWindow: {
		getAllWindows: () => h.windows,
		fromWebContents: (sender: unknown) => (sender ? h.windows[0] : null),
	},
	ipcMain: {
		handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn),
		on: (channel: string, fn: Handler) => h.listeners.set(channel, fn),
	},
}));
vi.mock("../../code-migration-service", () => ({ codeMigrationService: h.migration }));
vi.mock("../../performance-profiler-service", () => ({ performanceProfilerService: h.profiler }));
vi.mock("../../pipeline-generator-service", () => ({ pipelineGeneratorService: h.pipeline }));
vi.mock("../../visual-programming-service", () => ({ visualProgrammingService: h.visual }));
vi.mock("../../code-playground-service", () => ({ codePlaygroundService: h.playground }));
vi.mock("../../natural-language-git-service", () => ({ naturalLanguageGitService: h.git }));
vi.mock("../../project-store", () => ({ projectStore: { getProject: () => h.project } }));
vi.mock("../../services/page-llm-config", () => ({ getPageFeatureSettings: () => h.page }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerCodeMigrationHandlers, setupCodeMigrationEventForwarding } from "../code-migration-handlers";
import { registerCodePlaygroundHandlers, setupCodePlaygroundEventForwarding } from "../code-playground-handlers";
import { setupNaturalLanguageGitHandlers } from "../natural-language-git-handlers";
import {
	registerPerformanceProfilerHandlers,
	setupPerformanceProfilerEventForwarding,
} from "../performance-profiler-handlers";
import {
	registerPipelineGeneratorHandlers,
	setupPipelineGeneratorEventForwarding,
} from "../pipeline-generator-handlers";
import {
	registerVisualProgrammingHandlers,
	setupVisualProgrammingEventForwarding,
} from "../visual-programming-handlers";

const C = IPC_CHANNELS;
const invoke = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
const send = (channel: string, ...args: unknown[]) => h.listeners.get(channel)?.({}, ...args);

beforeEach(() => {
	h.handlers.clear();
	h.listeners.clear();
	h.sent.length = 0;
	h.windows = [{ webContents: { send: (...args: unknown[]) => h.sent.push(args) } }];
	h.project = { path: "/work/app" };
	for (const service of [h.migration, h.profiler, h.pipeline, h.visual, h.playground, h.git]) {
		service.removeAllListeners();
		for (const fn of Object.values(service)) if (vi.isMockFunction(fn)) fn.mockReset();
	}
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("start and cancel channels", () => {
	const cases: [string, () => void, string, string, EventEmitter & Record<string, ReturnType<typeof vi.fn>>, string][] = [
		["code migration", registerCodeMigrationHandlers, C.CODE_MIGRATION_START, C.CODE_MIGRATION_CANCEL, h.migration, "startMigration"],
		[
			"performance profiler",
			registerPerformanceProfilerHandlers,
			C.PERFORMANCE_PROFILER_START,
			C.PERFORMANCE_PROFILER_CANCEL,
			h.profiler,
			"startProfiling",
		],
		[
			"pipeline generator",
			registerPipelineGeneratorHandlers,
			C.PIPELINE_GENERATOR_GENERATE,
			C.PIPELINE_GENERATOR_CANCEL,
			h.pipeline,
			"generate",
		],
	];
	it.each(cases)("%s answers the start and the cancel, or their error", async (_, register, start, cancel, service, method) => {
		register();
		const request = { projectDir: "/work/app" };
		await expect(invoke(start, request)).resolves.toEqual({ success: true });
		expect(service[method]).toHaveBeenCalledWith(request);
		service[method].mockRejectedValueOnce(new Error("busy"));
		await expect(invoke(start, request)).resolves.toEqual({ success: false, error: "busy" });
		service[method].mockRejectedValueOnce("odd");
		await expect(invoke(start, request)).resolves.toEqual({ success: false, error: "Unknown error" });
		service.cancel.mockReturnValueOnce(true);
		await expect(invoke(cancel)).resolves.toEqual({ success: true, cancelled: true });
		service.cancel.mockImplementationOnce(() => {
			throw new Error("gone");
		});
		await expect(invoke(cancel)).resolves.toEqual({ success: false, error: "gone" });
		service.cancel.mockImplementationOnce(() => {
			throw 1;
		});
		await expect(invoke(cancel)).resolves.toEqual({ success: false, error: "Unknown error" });
	});

	it("visual programming answers a run or its error", async () => {
		registerVisualProgrammingHandlers(() => null);
		await expect(invoke(C.VISUAL_PROGRAMMING_RUN, { nodes: [] })).resolves.toEqual({ success: true });
		expect(h.visual.run).toHaveBeenCalledWith({ nodes: [] });
		h.visual.run.mockRejectedValueOnce(new Error("bad graph"));
		await expect(invoke(C.VISUAL_PROGRAMMING_RUN, {})).resolves.toEqual({ success: false, error: "bad graph" });
		h.visual.run.mockRejectedValueOnce(null);
		await expect(invoke(C.VISUAL_PROGRAMMING_RUN, {})).resolves.toEqual({ success: false, error: "Unknown error" });
	});
});

describe("code playground", () => {
	it("generates in the registered project's folder, and reports a missing project or a failure as an error event", async () => {
		registerCodePlaygroundHandlers();
		const errors: unknown[] = [];
		h.playground.on("error", (e) => errors.push(e));
		const request = { projectId: "p1", idea: "a clock", playgroundType: "html", sandboxType: "iframe" };
		await send(C.CODE_PLAYGROUND_START, request);
		expect(h.playground.generate).toHaveBeenCalledWith({
			projectDir: "/work/app",
			idea: "a clock",
			playgroundType: "html",
			sandboxType: "iframe",
		});
		h.playground.generate.mockRejectedValueOnce(new Error("no model"));
		await send(C.CODE_PLAYGROUND_START, request);
		h.playground.generate.mockRejectedValueOnce(42);
		await send(C.CODE_PLAYGROUND_START, request);
		h.project = undefined;
		await send(C.CODE_PLAYGROUND_START, request);
		expect(errors).toEqual(["no model", "Unknown error", "Project not found"]);
		expect(h.playground.generate).toHaveBeenCalledTimes(3);
	});
});

describe("natural-language git", () => {
	it("runs with the page's model unless the request names one, and sends a failure to the asking window", async () => {
		setupNaturalLanguageGitHandlers();
		await invoke(C.EXECUTE_NATURAL_LANGUAGE_GIT, { command: "undo last commit", projectPath: "/work/app" });
		await invoke(C.EXECUTE_NATURAL_LANGUAGE_GIT, { command: "x", model: "own", thinkingLevel: "high" });
		expect(h.git.execute.mock.calls).toEqual([
			[{ command: "undo last commit", projectPath: "/work/app", model: "page-model", thinkingLevel: "low" }],
			[{ command: "x", model: "own", thinkingLevel: "high" }],
		]);
		h.git.execute.mockRejectedValueOnce(new Error("not a repo"));
		await h.handlers.get(C.EXECUTE_NATURAL_LANGUAGE_GIT)?.({ sender: {} }, { command: "x" });
		h.git.execute.mockRejectedValueOnce("odd");
		await h.handlers.get(C.EXECUTE_NATURAL_LANGUAGE_GIT)?.({ sender: {} }, { command: "x" });
		h.git.execute.mockRejectedValueOnce(new Error("no window"));
		await h.handlers.get(C.EXECUTE_NATURAL_LANGUAGE_GIT)?.({ sender: null }, { command: "x" });
		expect(h.sent).toEqual([
			[C.NATURAL_LANGUAGE_GIT_ERROR, "not a repo"],
			[C.NATURAL_LANGUAGE_GIT_ERROR, "Unknown error"],
		]);
	});

	it("sends the service's events to every window", () => {
		setupNaturalLanguageGitHandlers();
		const events: [string, string][] = [
			["status", C.NATURAL_LANGUAGE_GIT_STATUS],
			["stream-chunk", C.NATURAL_LANGUAGE_GIT_STREAM_CHUNK],
			["error", C.NATURAL_LANGUAGE_GIT_ERROR],
			["complete", C.NATURAL_LANGUAGE_GIT_COMPLETE],
		];
		for (const [event] of events) h.git.emit(event, event);
		expect(h.sent).toEqual(events.map(([event, channel]) => [channel, event]));
	});
});

describe("event forwarding", () => {
	it("forwards each service's events to the main window while it is open", () => {
		expectEventsForwarded(h.migration, setupCodeMigrationEventForwarding, [
			["status", C.CODE_MIGRATION_STATUS],
			["stream-chunk", C.CODE_MIGRATION_STREAM_CHUNK],
			["error", C.CODE_MIGRATION_ERROR],
			["complete", C.CODE_MIGRATION_COMPLETE],
			["task-progress", C.CODE_MIGRATION_TASK_PROGRESS],
		]);
		expectEventsForwarded(h.profiler, setupPerformanceProfilerEventForwarding, [
			["status", C.PERFORMANCE_PROFILER_STATUS],
			["stream-chunk", C.PERFORMANCE_PROFILER_STREAM_CHUNK],
			["error", C.PERFORMANCE_PROFILER_ERROR],
			["complete", C.PERFORMANCE_PROFILER_COMPLETE],
			["implementation-complete", C.PERFORMANCE_PROFILER_IMPLEMENTATION_COMPLETE],
		]);
		expectEventsForwarded(h.pipeline, setupPipelineGeneratorEventForwarding, [
			["status", C.PIPELINE_GENERATOR_STATUS],
			["stream-chunk", C.PIPELINE_GENERATOR_STREAM_CHUNK],
			["error", C.PIPELINE_GENERATOR_ERROR],
			["complete", C.PIPELINE_GENERATOR_COMPLETE],
		]);
		expectEventsForwarded(h.visual, setupVisualProgrammingEventForwarding, [
			["status", C.VISUAL_PROGRAMMING_STATUS],
			["file", C.VISUAL_PROGRAMMING_FILE],
			["writing", C.VISUAL_PROGRAMMING_WRITING],
			["error", C.VISUAL_PROGRAMMING_ERROR],
			["complete", C.VISUAL_PROGRAMMING_COMPLETE],
		]);
		expectEventsForwarded(h.playground, setupCodePlaygroundEventForwarding, [
			["status", C.CODE_PLAYGROUND_STATUS],
			["stream-chunk", C.CODE_PLAYGROUND_STREAM_CHUNK],
			["error", C.CODE_PLAYGROUND_ERROR],
			["complete", C.CODE_PLAYGROUND_COMPLETE],
		]);
	});
});
