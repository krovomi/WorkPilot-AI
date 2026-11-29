/**
 * Carbon profiler page: a scan of a month (or the backfill of the ledger), a
 * cancel that keeps a report already on screen, the project's configuration
 * saved then scanned again, and an export of the month on screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupCarbonProfilerListeners, useCarbonProfilerStore } from "../carbon-profiler-store";

let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useCarbonProfilerStore.getState();

beforeEach(() => {
	api = {
		runCarbonProfilerScan: vi.fn().mockResolvedValue({ grams: 12 }),
		cancelCarbonProfilerScan: vi.fn().mockResolvedValue(undefined),
		saveCarbonConfig: vi.fn().mockResolvedValue(undefined),
		exportCarbonReport: vi.fn(),
		onCarbonProfilerEvent: vi.fn(),
	};
	vi.stubGlobal("electronAPI", api);
	store().reset();
	store().setMonth("2026-11");
	useCarbonProfilerStore.setState({ saving: false });
});

afterEach(() => vi.unstubAllGlobals());

describe("scan", () => {
	it("refuses without a project", async () => {
		await store().startScan("");
		expect(store()).toMatchObject({ phase: "error", error: "No project selected" });
	});

	it("scans the chosen month, or the one asked for, with backfill when asked", async () => {
		await store().startScan("/repo");
		expect(api.runCarbonProfilerScan).toHaveBeenLastCalledWith({ projectPath: "/repo", month: "2026-11", backfill: false });
		expect(store()).toMatchObject({ phase: "complete", report: { grams: 12 } });
		await store().startScan("/repo", { month: "", backfill: true });
		expect(api.runCarbonProfilerScan).toHaveBeenLastCalledWith({ projectPath: "/repo", month: "", backfill: true });
	});

	it("shows why a scan failed", async () => {
		api.runCarbonProfilerScan.mockRejectedValueOnce(new Error("no ledger"));
		await store().startScan("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "no ledger" });
		api.runCarbonProfilerScan.mockRejectedValueOnce("denied");
		await store().startScan("/repo");
		expect(store().error).toBe("denied");
	});

	it("goes back to the report on screen on cancel, or to idle without one", async () => {
		useCarbonProfilerStore.setState({ phase: "scanning", status: "x" });
		await store().cancelScan();
		expect(store()).toMatchObject({ phase: "idle", status: "" });
		await store().startScan("/repo");
		useCarbonProfilerStore.setState({ phase: "scanning" });
		await store().cancelScan();
		expect(store().phase).toBe("complete");
	});
});

describe("configuration and export", () => {
	it("saves the configuration and scans again", async () => {
		await expect(store().saveConfig("/repo", { region: "FR" } as never)).resolves.toBe(true);
		expect(api.saveCarbonConfig).toHaveBeenCalledWith("/repo", { region: "FR" });
		expect(api.runCarbonProfilerScan).toHaveBeenCalledOnce();
		expect(store().saving).toBe(false);
	});

	it("says why the configuration could not be saved", async () => {
		api.saveCarbonConfig.mockRejectedValueOnce(new Error("read-only"));
		await expect(store().saveConfig("/repo", {} as never)).resolves.toBe(false);
		expect(store()).toMatchObject({ saving: false, phase: "error", error: "read-only" });
		expect(api.runCarbonProfilerScan).not.toHaveBeenCalled();
	});

	it("exports the month on screen, or the current one for the whole ledger", async () => {
		api.exportCarbonReport.mockResolvedValue("/repo/carbon.csv");
		await store().exportReport("/repo", "csv" as never);
		expect(api.exportCarbonReport).toHaveBeenLastCalledWith("/repo", "2026-11", "csv");
		expect(store().exported).toBe("/repo/carbon.csv");
		store().setMonth("");
		await store().exportReport("/repo", "json" as never);
		expect(api.exportCarbonReport.mock.lastCall?.[1]).toMatch(/^\d{4}-\d{2}$/);
	});

	it("says why the export failed", async () => {
		api.exportCarbonReport.mockRejectedValueOnce(new Error("disk full"));
		await store().exportReport("/repo", "csv" as never);
		expect(store()).toMatchObject({ phase: "error", error: "disk full" });
	});
});

describe("events", () => {
	it("shows the runner status", () => {
		let push: (e: unknown) => void = () => undefined;
		const off = vi.fn();
		api.onCarbonProfilerEvent.mockImplementation((cb: (e: unknown) => void) => {
			push = cb;
			return off;
		});
		expect(setupCarbonProfilerListeners()).toBe(off);
		push({ data: { status: "Reading sessions" } });
		push({ data: {} });
		push(null);
		expect(store().status).toBe("Reading sessions");
	});
});
