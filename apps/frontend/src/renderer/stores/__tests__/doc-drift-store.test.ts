/**
 * Documentation drift page: a scan of the project, fixes applied only for the
 * ones picked, and the runner events followed to the report.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupDocDriftListeners, useDocDriftStore } from "../doc-drift-store";

type Handler = (value: unknown) => void;
const handlers: Record<string, Handler> = {};
const unsubscribed: string[] = [];
const names = ["onDocDriftEvent", "onDocDriftResult", "onDocDriftError"];
let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useDocDriftStore.getState();

beforeEach(() => {
	api = {
		runDocDriftScan: vi.fn(),
		fixDocDrift: vi.fn(),
		cancelDocDriftScan: vi.fn().mockResolvedValue(undefined),
	};
	for (const name of names) {
		api[name] = vi.fn((cb: Handler) => {
			handlers[name] = cb;
			return () => unsubscribed.push(name);
		});
	}
	unsubscribed.length = 0;
	vi.stubGlobal("electronAPI", api);
	store().reset();
});

afterEach(() => vi.unstubAllGlobals());

describe("scan", () => {
	it("refuses without a project", async () => {
		await store().startScan("");
		expect(store()).toMatchObject({ phase: "error", error: "No project selected" });
		expect(api.runDocDriftScan).not.toHaveBeenCalled();
	});

	it("keeps the report and forgets the last fixes", async () => {
		useDocDriftStore.setState({ selectedFixes: ["f"], fixOutcome: {} as never, fixError: "x" });
		api.runDocDriftScan.mockResolvedValue({ drifts: [] });
		const run = store().startScan("/repo");
		expect(store()).toMatchObject({ phase: "scanning", selectedFixes: [], fixError: null });
		await run;
		expect(api.runDocDriftScan).toHaveBeenCalledWith({ projectPath: "/repo" });
		expect(store()).toMatchObject({ phase: "complete", report: { drifts: [] }, status: "" });
	});

	it("shows why a scan failed", async () => {
		api.runDocDriftScan.mockRejectedValueOnce(new Error("no git"));
		await store().startScan("/repo");
		expect(store().error).toBe("no git");
		api.runDocDriftScan.mockRejectedValueOnce("refused");
		await store().startScan("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "refused" });
	});

	it("goes back to idle on cancel", async () => {
		useDocDriftStore.setState({ phase: "scanning", status: "x" });
		await store().cancelScan();
		expect(api.cancelDocDriftScan).toHaveBeenCalledOnce();
		expect(store()).toMatchObject({ phase: "idle", status: "" });
	});

	it("follows the runner events and unsubscribes", () => {
		const off = setupDocDriftListeners();
		handlers.onDocDriftEvent({ data: { status: "Reading docs" } });
		handlers.onDocDriftEvent({ data: {} });
		handlers.onDocDriftEvent(undefined);
		expect(store().status).toBe("Reading docs");
		handlers.onDocDriftResult({ drifts: [1] });
		expect(store()).toMatchObject({ phase: "complete", report: { drifts: [1] } });
		handlers.onDocDriftError("crashed");
		expect(store()).toMatchObject({ phase: "error", error: "crashed" });
		off();
		expect(unsubscribed.sort()).toEqual([...names].sort());
	});
});

describe("fixes", () => {
	it("toggles and selects fixes once each", () => {
		store().toggleFix("a");
		store().toggleFix("b");
		store().toggleFix("a");
		expect(store().selectedFixes).toEqual(["b"]);
		store().selectFixes(["c", "c"]);
		expect(store().selectedFixes).toEqual(["c"]);
	});

	it("applies nothing without a project or a selection", async () => {
		await store().applyFixes("/repo");
		store().selectFixes(["a"]);
		await store().applyFixes("");
		expect(api.fixDocDrift).not.toHaveBeenCalled();
	});

	it("applies the picked fixes and clears the selection", async () => {
		store().selectFixes(["a", "b"]);
		api.fixDocDrift.mockResolvedValue({ applied: 2 });
		const run = store().applyFixes("/repo");
		expect(store().fixing).toBe(true);
		await run;
		expect(api.fixDocDrift).toHaveBeenCalledWith({ projectPath: "/repo", fixIds: ["a", "b"] });
		expect(store()).toMatchObject({ fixing: false, fixOutcome: { applied: 2 }, selectedFixes: [] });
	});

	it("keeps the selection when the fixes fail", async () => {
		store().selectFixes(["a"]);
		api.fixDocDrift.mockRejectedValueOnce(new Error("read-only"));
		await store().applyFixes("/repo");
		expect(store()).toMatchObject({ fixing: false, fixError: "read-only", selectedFixes: ["a"] });
		api.fixDocDrift.mockRejectedValueOnce(7);
		await store().applyFixes("/repo");
		expect(store().fixError).toBe("7");
	});
});
