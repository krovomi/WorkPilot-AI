/**
 * Accessibility page: a static scan at the chosen WCAG level, a dynamic scan
 * of a running page, and fixes applied only for the ones the person picked.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	setupAccessibilityListeners,
	useAccessibilityStore,
} from "../accessibility-store";

type Handler = (value: unknown) => void;
const handlers: Record<string, Handler> = {};
const unsubscribed: string[] = [];
const names = ["onAccessibilityEvent", "onAccessibilityResult", "onAccessibilityError"];
let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useAccessibilityStore.getState();

beforeEach(() => {
	api = {
		runAccessibilityScan: vi.fn(),
		runAccessibilityDynamicScan: vi.fn(),
		fixAccessibilityViolations: vi.fn(),
		cancelAccessibilityScan: vi.fn().mockResolvedValue(undefined),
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
	store().setTargetLevel("AA");
});

afterEach(() => vi.unstubAllGlobals());

describe("static scan", () => {
	it("refuses without a project", async () => {
		await store().startScan("");
		expect(store()).toMatchObject({ phase: "error", error: "No project selected" });
		expect(api.runAccessibilityScan).not.toHaveBeenCalled();
	});

	it("scans at the chosen level and forgets the last fixes", async () => {
		useAccessibilityStore.setState({
			selectedFixes: ["f1"],
			fixOutcome: { applied: 1 } as never,
			fixError: "x",
		});
		store().setTargetLevel("AAA");
		api.runAccessibilityScan.mockResolvedValue({ violations: [] });
		const run = store().startScan("/repo", "fr");
		expect(store()).toMatchObject({ phase: "scanning", selectedFixes: [], fixOutcome: null });
		await run;
		expect(api.runAccessibilityScan).toHaveBeenCalledWith({
			projectPath: "/repo",
			targetLevel: "AAA",
			pageLang: "fr",
		});
		expect(store()).toMatchObject({ phase: "complete", report: { violations: [] }, status: "" });
	});

	it("shows why a scan failed", async () => {
		api.runAccessibilityScan.mockRejectedValueOnce(new Error("no browser"));
		await store().startScan("/repo");
		expect(store().error).toBe("no browser");
		api.runAccessibilityScan.mockRejectedValueOnce("refused");
		await store().startScan("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "refused" });
	});

	it("goes back to idle on cancel", async () => {
		useAccessibilityStore.setState({ phase: "scanning", status: "x" });
		await store().cancelScan();
		expect(store()).toMatchObject({ phase: "idle", status: "" });
	});

	it("follows the runner events and unsubscribes", () => {
		const off = setupAccessibilityListeners();
		handlers.onAccessibilityEvent({ data: { status: "Reading pages" } });
		handlers.onAccessibilityEvent({ data: {} });
		handlers.onAccessibilityEvent(null);
		expect(store().status).toBe("Reading pages");
		handlers.onAccessibilityResult({ violations: [1] });
		expect(store()).toMatchObject({ phase: "complete", report: { violations: [1] } });
		handlers.onAccessibilityError("crashed");
		expect(store()).toMatchObject({ phase: "error", error: "crashed" });
		off();
		expect(unsubscribed.sort()).toEqual([...names].sort());
	});
});

describe("dynamic scan", () => {
	it("scans the given address, or the detected one when blank", async () => {
		api.runAccessibilityDynamicScan.mockResolvedValue({ pages: 1 });
		const run = store().startDynamicScan("  http://localhost:3000  ");
		expect(store().dynamicRunning).toBe(true);
		await run;
		expect(api.runAccessibilityDynamicScan).toHaveBeenLastCalledWith({
			url: "http://localhost:3000",
			targetLevel: "AA",
		});
		expect(store()).toMatchObject({ dynamicRunning: false, dynamicReport: { pages: 1 } });

		await store().startDynamicScan("   ");
		await store().startDynamicScan();
		expect(api.runAccessibilityDynamicScan).toHaveBeenLastCalledWith({
			url: undefined,
			targetLevel: "AA",
		});
	});

	it("shows why the dynamic scan failed", async () => {
		api.runAccessibilityDynamicScan.mockRejectedValueOnce(new Error("timeout"));
		await store().startDynamicScan("http://x");
		expect(store()).toMatchObject({ dynamicRunning: false, dynamicError: "timeout" });
		api.runAccessibilityDynamicScan.mockRejectedValueOnce(42);
		await store().startDynamicScan("http://x");
		expect(store().dynamicError).toBe("42");
	});
});

describe("fixes", () => {
	it("toggles and selects fixes once each", () => {
		store().toggleFix("a");
		store().toggleFix("b");
		store().toggleFix("a");
		expect(store().selectedFixes).toEqual(["b"]);
		store().selectFixes(["c", "c", "d"]);
		expect(store().selectedFixes).toEqual(["c", "d"]);
	});

	it("applies nothing without a project or a selection", async () => {
		await store().applyFixes("/repo", "en", false);
		store().selectFixes(["a"]);
		await store().applyFixes("", "en", false);
		expect(api.fixAccessibilityViolations).not.toHaveBeenCalled();
	});

	it("applies the selected fixes and clears the selection", async () => {
		store().selectFixes(["a", "b"]);
		api.fixAccessibilityViolations.mockResolvedValue({ applied: 2 });
		const run = store().applyFixes("/repo", "fr", true);
		expect(store().fixing).toBe(true);
		await run;
		expect(api.fixAccessibilityViolations).toHaveBeenCalledWith({
			projectPath: "/repo",
			fixIds: ["a", "b"],
			pageLang: "fr",
			aiAlt: true,
		});
		expect(store()).toMatchObject({ fixing: false, fixOutcome: { applied: 2 }, selectedFixes: [] });
	});

	it("keeps the selection when the fixes fail", async () => {
		store().selectFixes(["a"]);
		api.fixAccessibilityViolations.mockRejectedValueOnce(new Error("read-only"));
		await store().applyFixes("/repo", "en", false);
		expect(store()).toMatchObject({ fixing: false, fixError: "read-only", selectedFixes: ["a"] });
		api.fixAccessibilityViolations.mockRejectedValueOnce("denied");
		await store().applyFixes("/repo", "en", false);
		expect(store().fixError).toBe("denied");
	});
});
