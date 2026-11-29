/**
 * Accessibility page: a static scan at the chosen WCAG level, a dynamic scan
 * of a page URL, chosen fixes applied (and cleared once done), a cancel, and
 * the runner listeners that keep the page up to date.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupAccessibilityListeners, useAccessibilityStore } from "../accessibility-store";

type Handler = (value: unknown) => void;
const handlers: Record<string, Handler> = {};
const unsubscribed: string[] = [];
const names = ["onAccessibilityEvent", "onAccessibilityResult", "onAccessibilityError"];
let api: Record<string, ReturnType<typeof vi.fn>>;
const INITIAL = useAccessibilityStore.getState();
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
	useAccessibilityStore.setState(INITIAL, true);
});

afterEach(() => vi.unstubAllGlobals());

describe("static scan", () => {
	it("refuses without a project", async () => {
		await store().startScan("");
		expect(store()).toMatchObject({ phase: "error", error: "No project selected" });
		expect(api.runAccessibilityScan).not.toHaveBeenCalled();
	});

	it("scans at the chosen level and shows the report", async () => {
		store().setTargetLevel("AAA" as never);
		api.runAccessibilityScan.mockResolvedValue({ violations: [] });
		const pending = store().startScan("/repo", "fr");
		expect(store()).toMatchObject({ phase: "scanning", status: "Starting scan..." });
		await pending;
		expect(api.runAccessibilityScan).toHaveBeenCalledWith({ projectPath: "/repo", targetLevel: "AAA", pageLang: "fr" });
		expect(store()).toMatchObject({ phase: "complete", report: { violations: [] }, status: "" });
	});

	it("shows why a scan failed", async () => {
		api.runAccessibilityScan.mockRejectedValueOnce(new Error("no html"));
		await store().startScan("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "no html" });
		api.runAccessibilityScan.mockRejectedValueOnce("runner missing");
		await store().startScan("/repo");
		expect(store().error).toBe("runner missing");
	});

	it("goes back to idle on cancel", async () => {
		useAccessibilityStore.setState({ phase: "scanning", status: "x" });
		await store().cancelScan();
		expect(api.cancelAccessibilityScan).toHaveBeenCalled();
		expect(store()).toMatchObject({ phase: "idle", status: "" });
	});
});

describe("dynamic scan", () => {
	it("scans the trimmed URL, or lets the runner pick one", async () => {
		api.runAccessibilityDynamicScan.mockResolvedValue({ pages: 1 });
		await store().startDynamicScan("  http://localhost:5173 ");
		expect(api.runAccessibilityDynamicScan).toHaveBeenLastCalledWith({ url: "http://localhost:5173", targetLevel: "AA" });
		expect(store()).toMatchObject({ dynamicRunning: false, dynamicReport: { pages: 1 } });
		await store().startDynamicScan("   ");
		expect(api.runAccessibilityDynamicScan).toHaveBeenLastCalledWith({ url: undefined, targetLevel: "AA" });
		await store().startDynamicScan();
		expect(api.runAccessibilityDynamicScan).toHaveBeenLastCalledWith({ url: undefined, targetLevel: "AA" });
	});

	it("says why the dynamic scan failed", async () => {
		api.runAccessibilityDynamicScan.mockRejectedValueOnce(new Error("no browser"));
		await store().startDynamicScan("http://x");
		expect(store()).toMatchObject({ dynamicRunning: false, dynamicError: "no browser" });
		api.runAccessibilityDynamicScan.mockRejectedValueOnce("timeout");
		await store().startDynamicScan("http://x");
		expect(store().dynamicError).toBe("timeout");
	});
});

describe("fixes", () => {
	it("toggles and selects fixes without duplicates", () => {
		store().toggleFix("f1");
		store().toggleFix("f2");
		store().toggleFix("f1");
		expect(store().selectedFixes).toEqual(["f2"]);
		store().selectFixes(["a", "b", "a"]);
		expect(store().selectedFixes).toEqual(["a", "b"]);
	});

	it("applies nothing without a project or a chosen fix", async () => {
		await store().applyFixes("/repo", "en", false);
		store().selectFixes(["a"]);
		await store().applyFixes("", "en", false);
		expect(api.fixAccessibilityViolations).not.toHaveBeenCalled();
	});

	it("applies the chosen fixes, clears the choice, and says why it could not", async () => {
		store().selectFixes(["a", "b"]);
		api.fixAccessibilityViolations.mockResolvedValueOnce({ fixed: 2 });
		await store().applyFixes("/repo", "fr", true);
		expect(api.fixAccessibilityViolations).toHaveBeenCalledWith({ projectPath: "/repo", fixIds: ["a", "b"], pageLang: "fr", aiAlt: true });
		expect(store()).toMatchObject({ fixing: false, fixOutcome: { fixed: 2 }, selectedFixes: [] });

		store().selectFixes(["c"]);
		api.fixAccessibilityViolations.mockRejectedValueOnce(new Error("dirty tree"));
		await store().applyFixes("/repo", "fr", false);
		expect(store()).toMatchObject({ fixing: false, fixError: "dirty tree", selectedFixes: ["c"] });
		api.fixAccessibilityViolations.mockRejectedValueOnce("refused");
		await store().applyFixes("/repo", "fr", false);
		expect(store().fixError).toBe("refused");
	});
});

describe("runner listeners", () => {
	it("follow the runner, reset the page, and unsubscribe", () => {
		const off = setupAccessibilityListeners();
		handlers.onAccessibilityEvent({ data: { status: "Checking contrast" } });
		handlers.onAccessibilityEvent({ data: {} });
		handlers.onAccessibilityEvent(undefined);
		expect(store().status).toBe("Checking contrast");
		handlers.onAccessibilityError("crashed");
		expect(store()).toMatchObject({ phase: "error", error: "crashed" });
		handlers.onAccessibilityResult({ violations: [1] });
		expect(store()).toMatchObject({ phase: "complete", report: { violations: [1] } });

		useAccessibilityStore.setState({ selectedFixes: ["a"], dynamicError: "x", fixError: "y" });
		store().reset();
		expect(store()).toMatchObject({ phase: "idle", report: null, selectedFixes: [], dynamicError: null, fixError: null });
		off();
		expect(unsubscribed.sort()).toEqual([...names].sort());
	});
});
