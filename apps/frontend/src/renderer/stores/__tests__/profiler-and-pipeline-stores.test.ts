/**
 * Two streamed runner pages, Performance Profiler and CI pipeline generator:
 * a start that clears the last run and forwards the chosen options, a cancel,
 * and listeners that follow the runner until its result.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	cancelPerformanceProfiling,
	setupPerformanceProfilerListeners,
	startPerformanceProfiling,
	usePerformanceProfilerStore,
} from "../performance-profiler-store";
import {
	cancelPipelineGeneration,
	generatePipelines,
	setupPipelineGeneratorListeners,
	usePipelineGeneratorStore,
} from "../pipeline-generator-store";

type Handler = (value: unknown) => void;
const handlers: Record<string, Handler> = {};
const unsubscribed: string[] = [];
let api: Record<string, ReturnType<typeof vi.fn>>;

function listen(names: string[]) {
	for (const name of names) {
		api[name] = vi.fn((cb: Handler) => {
			handlers[name] = cb;
			return () => unsubscribed.push(name);
		});
	}
}

beforeEach(() => {
	api = {
		startPerformanceProfiling: vi.fn(),
		cancelPerformanceProfiling: vi.fn(),
		generatePipelines: vi.fn(),
		cancelPipelineGeneration: vi.fn(),
	};
	unsubscribed.length = 0;
	vi.stubGlobal("window", { electronAPI: api });
	usePerformanceProfilerStore.getState().reset();
	usePipelineGeneratorStore.getState().reset();
});

afterEach(() => vi.unstubAllGlobals());

describe("performance profiler", () => {
	const store = () => usePerformanceProfilerStore.getState();
	const names = [
		"onPerformanceProfilerStreamChunk",
		"onPerformanceProfilerStatus",
		"onPerformanceProfilerError",
		"onPerformanceProfilerComplete",
		"onPerformanceProfilerImplementationComplete",
	];

	it("starts with the chosen options and clears the last run", () => {
		usePerformanceProfilerStore.setState({
			streamingOutput: "old",
			error: "old",
			result: {} as never,
			implementationResult: {},
		});
		store().setAutoImplement(true);
		store().setModel("opus");
		store().setThinkingLevel("low");
		startPerformanceProfiling("/repo");
		expect(api.startPerformanceProfiling).toHaveBeenCalledWith({
			projectDir: "/repo",
			autoImplement: true,
			model: "opus",
			thinkingLevel: "low",
		});
		expect(store()).toMatchObject({
			phase: "profiling",
			streamingOutput: "",
			error: null,
			result: null,
			implementationResult: null,
		});
		cancelPerformanceProfiling();
		expect(api.cancelPerformanceProfiling).toHaveBeenCalledOnce();
		expect(store().phase).toBe("idle");
	});

	it("opens, and closes on a clean slate", () => {
		store().openDashboard();
		expect(store().isOpen).toBe(true);
		usePerformanceProfilerStore.setState({ phase: "error", error: "x", status: "y" });
		store().closeDashboard();
		expect(store()).toMatchObject({ isOpen: false, phase: "idle", error: null, status: "" });
	});

	it.each([
		["Phase 1: scanning", "profiling"],
		["Detecting the stack", "profiling"],
		["Phase 2", "analyzing"],
		["Running benchmarks", "analyzing"],
		["Phase 3", "optimizing"],
		["Suggesting fixes", "optimizing"],
	])("reads %j as the %s phase", (status, phase) => {
		listen(names);
		const off = setupPerformanceProfilerListeners();
		handlers.onPerformanceProfilerStatus(status);
		expect(store()).toMatchObject({ status, phase });
		off();
	});

	it("follows the runner to its result and unsubscribes", () => {
		listen(names);
		const off = setupPerformanceProfilerListeners();
		store().setPhase("analyzing");
		handlers.onPerformanceProfilerStatus("Waiting");
		expect(store().phase).toBe("analyzing");
		handlers.onPerformanceProfilerStreamChunk("a");
		handlers.onPerformanceProfilerStreamChunk("b");
		expect(store().streamingOutput).toBe("ab");
		handlers.onPerformanceProfilerComplete({ hotspots: [] });
		expect(store()).toMatchObject({ phase: "complete", result: { hotspots: [] } });
		handlers.onPerformanceProfilerImplementationComplete({ applied: 2 });
		expect(store().implementationResult).toEqual({ applied: 2 });
		handlers.onPerformanceProfilerError("crashed");
		expect(store()).toMatchObject({ phase: "error", error: "crashed" });
		off();
		expect(unsubscribed.sort()).toEqual([...names].sort());
	});
});

describe("pipeline generator", () => {
	const store = () => usePipelineGeneratorStore.getState();
	const names = [
		"onPipelineGeneratorStreamChunk",
		"onPipelineGeneratorStatus",
		"onPipelineGeneratorError",
		"onPipelineGeneratorComplete",
	];

	it("generates for the chosen platforms and clears the last run", () => {
		usePipelineGeneratorStore.setState({ streamingOutput: "x", error: "y", result: {} as never });
		store().togglePlatform("gitlab");
		store().togglePlatform("azure" as never);
		store().setModel("haiku");
		store().setThinkingLevel("medium");
		generatePipelines("/repo");
		expect(api.generatePipelines).toHaveBeenCalledWith({
			projectDir: "/repo",
			platforms: ["github", "azure"],
			model: "haiku",
			thinkingLevel: "medium",
		});
		expect(store()).toMatchObject({
			phase: "generating",
			streamingOutput: "",
			error: null,
			result: null,
		});
		cancelPipelineGeneration();
		expect(api.cancelPipelineGeneration).toHaveBeenCalledOnce();
		expect(store().phase).toBe("idle");
	});

	it("shows the first generated platform when the result arrives", () => {
		listen(names);
		const off = setupPipelineGeneratorListeners();
		handlers.onPipelineGeneratorStatus("Writing workflows");
		expect(store().status).toBe("Writing workflows");
		handlers.onPipelineGeneratorStreamChunk("yaml");
		expect(store().streamingOutput).toBe("yaml");
		handlers.onPipelineGeneratorComplete({ platforms_generated: ["gitlab", "github"] });
		expect(store()).toMatchObject({ phase: "complete", selectedPlatformView: "gitlab" });
		off();
		expect(unsubscribed.sort()).toEqual([...names].sort());
	});

	it("keeps the view when nothing was generated, and shows errors", () => {
		listen(names);
		const off = setupPipelineGeneratorListeners();
		store().setSelectedPlatformView("github");
		handlers.onPipelineGeneratorComplete({ platforms_generated: [] });
		handlers.onPipelineGeneratorComplete({});
		expect(store().selectedPlatformView).toBe("github");
		handlers.onPipelineGeneratorError("no CI detected");
		expect(store()).toMatchObject({ phase: "error", error: "no CI detected" });
		off();
	});
});
