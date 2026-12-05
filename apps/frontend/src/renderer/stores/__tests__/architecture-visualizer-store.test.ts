/**
 * Architecture map page: what is on disk is read back on open, a generation in
 * flight is never reported as stopped, and a finished map shows its artifact.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	cancelArchitectureVisualization,
	generateArchitectureMap,
	loadArchitectureState,
	setupArchitectureVisualizerListeners,
	useArchitectureVisualizerStore,
} from "../architecture-visualizer-store";

type Handler = (value: unknown) => void;
const handlers: Record<string, Handler> = {};
const unsubscribed: string[] = [];
const names = [
	"onArchitectureVisualizerStreamChunk",
	"onArchitectureVisualizerStatus",
	"onArchitectureVisualizerError",
	"onArchitectureVisualizerComplete",
];
let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useArchitectureVisualizerStore.getState();

beforeEach(() => {
	api = {
		checkArchifyReadiness: vi.fn(),
		resolveArchitectureArtifact: vi.fn(),
		generateArchitectureMap: vi.fn().mockResolvedValue(undefined),
		cancelArchitectureVisualization: vi.fn().mockResolvedValue(undefined),
	};
	for (const name of names) {
		api[name] = vi.fn((cb: Handler) => {
			handlers[name] = cb;
			return () => unsubscribed.push(name);
		});
	}
	unsubscribed.length = 0;
	vi.stubGlobal("window", { electronAPI: api });
	store().reset();
});

afterEach(() => vi.unstubAllGlobals());

describe("reading the state on open", () => {
	it("shows the saved baseline and its artifact", async () => {
		api.checkArchifyReadiness.mockResolvedValue({
			success: true,
			data: { readiness: { ok: true }, baseline: { path: "a.json", artifact: "a.html" } },
		});
		api.resolveArchitectureArtifact.mockResolvedValue({
			success: true,
			data: { url: "workpilot-artifact://a.html" },
		});
		const run = loadArchitectureState("/repo");
		expect(store().phase).toBe("checking");
		await run;
		expect(api.resolveArchitectureArtifact).toHaveBeenCalledWith("a.html");
		expect(store()).toMatchObject({
			phase: "idle",
			readiness: { ok: true },
			baseline: { path: "a.json" },
			artifactUrl: "workpilot-artifact://a.html",
		});
	});

	it("has no artifact address when the artifact cannot be resolved", async () => {
		api.checkArchifyReadiness.mockResolvedValue({
			success: true,
			data: { baseline: { path: "a.json", artifact: "a.html" } },
		});
		api.resolveArchitectureArtifact.mockResolvedValueOnce({ success: false });
		await loadArchitectureState("/repo");
		expect(store().artifactUrl).toBeNull();
		api.resolveArchitectureArtifact.mockResolvedValueOnce({ success: true });
		await loadArchitectureState("/repo");
		expect(store().artifactUrl).toBeNull();
	});

	it("recovers a generation the service is still running", async () => {
		api.checkArchifyReadiness.mockResolvedValue({ success: true, data: { running: true } });
		await loadArchitectureState("/repo");
		expect(store()).toMatchObject({ phase: "generating", readiness: null, baseline: null });
		expect(api.resolveArchitectureArtifact).not.toHaveBeenCalled();
	});

	it("keeps a generation started here even when the service forgot it", async () => {
		useArchitectureVisualizerStore.setState({ phase: "generating" });
		api.checkArchifyReadiness.mockResolvedValueOnce({ success: true, data: {} });
		await loadArchitectureState("/repo");
		expect(store().phase).toBe("generating");
		api.checkArchifyReadiness.mockResolvedValueOnce({ success: false, error: "doctor failed" });
		await loadArchitectureState("/repo");
		expect(store()).toMatchObject({ phase: "generating", error: null });
	});

	it("shows why the runtime could not be checked", async () => {
		api.checkArchifyReadiness.mockResolvedValueOnce({ success: false, error: "no node" });
		await loadArchitectureState("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "no node" });
		api.checkArchifyReadiness.mockResolvedValueOnce({ success: true });
		await loadArchitectureState("/repo");
		expect(store().error).toBe("could not check the archify runtime");
	});
});

describe("generating", () => {
	it("starts with the chosen model and cancels back to idle", () => {
		useArchitectureVisualizerStore.setState({ streamingOutput: "x", error: "y" });
		store().setModel("sonnet");
		store().setThinkingLevel("high");
		generateArchitectureMap("/repo");
		expect(api.generateArchitectureMap).toHaveBeenCalledWith({
			projectDir: "/repo",
			model: "sonnet",
			thinkingLevel: "high",
		});
		expect(store()).toMatchObject({ phase: "generating", streamingOutput: "", error: null });
		cancelArchitectureVisualization();
		expect(api.cancelArchitectureVisualization).toHaveBeenCalledOnce();
		expect(store().phase).toBe("idle");
	});

	it("follows the service to a finished map", async () => {
		api.resolveArchitectureArtifact.mockResolvedValue({
			success: true,
			data: { url: "workpilot-artifact://m.html" },
		});
		const off = setupArchitectureVisualizerListeners();
		handlers.onArchitectureVisualizerStatus("Reading modules");
		handlers.onArchitectureVisualizerStreamChunk("a");
		handlers.onArchitectureVisualizerStreamChunk("b");
		expect(store()).toMatchObject({ status: "Reading modules", streamingOutput: "ab" });

		handlers.onArchitectureVisualizerComplete({ action: "doctor" });
		expect(store().phase).toBe("idle");

		handlers.onArchitectureVisualizerComplete({
			action: "map",
			specPath: "spec.json",
			artifactPath: "m.html",
			title: "Shop",
			components: 4,
			connections: 3,
		});
		expect(store()).toMatchObject({
			phase: "complete",
			baseline: { path: "spec.json", artifact: "m.html", title: "Shop", components: 4 },
		});
		await vi.waitFor(() => expect(store().artifactUrl).toBe("workpilot-artifact://m.html"));

		handlers.onArchitectureVisualizerError("crashed");
		expect(store()).toMatchObject({ phase: "error", error: "crashed" });
		off();
		expect(unsubscribed.sort()).toEqual([...names].sort());
	});

	it("keeps a map without a spec path or an artifact", () => {
		const off = setupArchitectureVisualizerListeners();
		handlers.onArchitectureVisualizerComplete({ action: "map", title: "T" });
		expect(store().baseline).toMatchObject({ path: "", artifact: undefined, title: "T" });
		expect(api.resolveArchitectureArtifact).not.toHaveBeenCalled();
		off();
	});
});
