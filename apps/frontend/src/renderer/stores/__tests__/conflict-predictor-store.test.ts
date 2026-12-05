/**
 * The conflict predictor follows the main process's events, registered once
 * for the window: a missing or failing listener never stops the others, and
 * the returned cleanup removes every listener that was set.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	openConflictPredictorDialog,
	setupConflictPredictorListeners,
	startConflictPrediction,
	useConflictPredictorStore,
} from "../conflict-predictor-store";

type Handler = (data: never) => void;
const handlers: Record<string, Handler> = {};
const initial = useConflictPredictorStore.getState();
const store = () => useConflictPredictorStore.getState();

function listen(name: string, unsub: (() => void) | undefined) {
	return vi.fn((cb: Handler) => {
		handlers[name] = cb;
		return unsub;
	});
}

beforeEach(() => {
	useConflictPredictorStore.setState(initial, true);
	for (const k of Object.keys(handlers)) delete handlers[k];
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
	vi.unstubAllGlobals();
});

describe("setupConflictPredictorListeners", () => {
	it("follows a run from its start to its result, then removes its listeners", () => {
		const offEvent = vi.fn();
		const offComplete = vi.fn();
		vi.stubGlobal("electronAPI", {
			onConflictPredictionEvent: listen("event", offEvent),
			onConflictPredictionComplete: listen("complete", offComplete),
			// A listener that returns nothing to remove is kept out of the cleanup.
			onConflictPredictionError: listen("error", undefined),
		});
		const cleanup = setupConflictPredictorListeners();

		handlers.event({ type: "start", data: { status: "Reading branches" } } as never);
		expect(store()).toMatchObject({ phase: "analyzing", status: "Reading branches" });
		handlers.event({ type: "start", data: {} } as never);
		expect(store().status).toBe("Starting analysis...");
		handlers.event({ type: "progress", data: { status: "Comparing" } } as never);
		expect(store().status).toBe("Comparing");
		handlers.event({ type: "progress", data: {} } as never);
		expect(store().status).toBe("");
		handlers.event({ type: "output", data: "a" } as never);
		handlers.event({ type: "output", data: "b" } as never);
		expect(store().streamingOutput).toBe("ab");
		handlers.event({ type: "unknown", data: {} } as never);
		expect(store().streamingOutput).toBe("ab");

		const result = { risks: [], summary: "none" };
		handlers.complete(result as never);
		expect(store()).toMatchObject({ phase: "complete", result, status: "Analysis complete" });

		cleanup();
		expect(offEvent).toHaveBeenCalledOnce();
		expect(offComplete).toHaveBeenCalledOnce();
	});

	it("records a failed run", () => {
		vi.stubGlobal("electronAPI", { onConflictPredictionError: listen("error", vi.fn()) });
		setupConflictPredictorListeners();
		handlers.error("git failed" as never);
		expect(store()).toMatchObject({ phase: "error", error: "git failed", status: "Analysis failed" });
	});

	it("keeps the other listeners when one cannot be set, and works without the bridge", () => {
		const offError = vi.fn();
		vi.stubGlobal("electronAPI", {
			onConflictPredictionEvent: vi.fn(() => {
				throw new Error("closed");
			}),
			onConflictPredictionError: listen("error", offError),
		});
		const cleanup = setupConflictPredictorListeners();
		expect(console.error).toHaveBeenCalledWith(
			"Failed to setup conflict prediction event listener:",
			expect.any(Error),
		);
		cleanup();
		expect(offError).toHaveBeenCalledOnce();

		vi.stubGlobal("electronAPI", undefined);
		expect(() => setupConflictPredictorListeners()()).not.toThrow();
	});
});

describe("startConflictPrediction", () => {
	it("asks the main process for a run", async () => {
		const run = vi.fn(async () => undefined);
		vi.stubGlobal("electronAPI", { runConflictPrediction: run });
		useConflictPredictorStore.setState({ error: "old", streamingOutput: "old" });
		await startConflictPrediction("p1");
		expect(run).toHaveBeenCalledWith("p1");
		expect(store()).toMatchObject({ phase: "analyzing", error: null, streamingOutput: "" });
	});

	it("shows why the run could not start", async () => {
		vi.stubGlobal("electronAPI", {
			runConflictPrediction: vi.fn(async () => {
				throw new Error("no repo");
			}),
		});
		await startConflictPrediction("p1");
		expect(store()).toMatchObject({ phase: "error", error: "no repo" });

		vi.stubGlobal("electronAPI", {
			runConflictPrediction: vi.fn(async () => {
				throw "refused";
			}),
		});
		await startConflictPrediction("p1");
		expect(store().error).toBe("Failed to start conflict analysis");

		vi.stubGlobal("electronAPI", {});
		await startConflictPrediction("p1");
		expect(store().error).toBe("Conflict prediction API not available");
	});
});

describe("the dialog", () => {
	it("opens on a fresh state and keeps its result until reset", () => {
		useConflictPredictorStore.setState({ phase: "error", error: "x", streamingOutput: "y" });
		openConflictPredictorDialog();
		expect(store()).toMatchObject({ isOpen: true, phase: "idle", error: null, streamingOutput: "" });
		store().setPhase("analyzing");
		store().setStatus("s");
		store().appendStreamingOutput("o");
		store().setResult({ risks: [] } as never);
		expect(store()).toMatchObject({ phase: "complete", status: "s", streamingOutput: "o" });
		store().setError("e");
		expect(store()).toMatchObject({ phase: "error", error: "e" });
		store().reset();
		expect(store()).toMatchObject({ phase: "idle", result: null, error: null, isOpen: true });
		store().setError("e");
		store().closeDialog();
		expect(store()).toMatchObject({ isOpen: false, phase: "idle", error: null });
		store().openDialog();
		expect(store()).toMatchObject({ isOpen: true, phase: "idle" });
	});
});
