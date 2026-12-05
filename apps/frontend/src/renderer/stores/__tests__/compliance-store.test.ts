/**
 * Compliance page: the framework catalog and saved reports, a scan for the
 * chosen framework and period (saved reports listed again), a saved report
 * reopened, and the monthly schedule kept per framework.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { setupComplianceListeners, useComplianceStore } from "../compliance-store";

let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useComplianceStore.getState();
const catalog = (config = { frameworks: ["iso27001"], monthly: true }) => ({
	frameworks: [{ id: "iso27001" }, { id: "gdpr" }],
	config,
});

beforeEach(() => {
	api = {
		getComplianceFrameworks: vi.fn().mockResolvedValue(catalog()),
		listComplianceReports: vi.fn().mockResolvedValue({ reports: [{ name: "r1" }] }),
		runComplianceScan: vi.fn(),
		loadComplianceReport: vi.fn(),
		saveComplianceConfig: vi.fn(),
		cancelComplianceScan: vi.fn().mockResolvedValue(undefined),
		onComplianceEvent: vi.fn(),
	};
	vi.stubGlobal("electronAPI", api);
	useComplianceStore.setState({
		phase: "idle",
		status: "",
		report: null,
		error: null,
		framework: "soc2",
		period: "",
		catalog: null,
		reports: [],
		savingConfig: false,
	});
});

afterEach(() => vi.unstubAllGlobals());

describe("catalog", () => {
	it("falls back to the first known framework, and keeps a known choice", async () => {
		await store().loadCatalog("/repo");
		expect(store()).toMatchObject({ framework: "iso27001", reports: [{ name: "r1" }] });
		store().setFramework("gdpr");
		await store().loadCatalog("/repo");
		expect(store().framework).toBe("gdpr");
	});

	it("keeps the choice when the catalog lists no framework", async () => {
		api.getComplianceFrameworks.mockResolvedValue({ frameworks: [], config: null });
		await store().loadCatalog("/repo");
		expect(store().framework).toBe("soc2");
	});

	it("empties the page and says why the catalog could not be read", async () => {
		useComplianceStore.setState({ reports: [{ name: "x" }] as never });
		api.listComplianceReports.mockRejectedValue(new Error("unreadable"));
		await store().loadCatalog("/repo");
		expect(store()).toMatchObject({ catalog: null, reports: [], error: "unreadable" });
	});
});

describe("scan", () => {
	it("refuses without a project", async () => {
		await store().startScan("");
		expect(store()).toMatchObject({ phase: "error", error: "No project selected" });
	});

	it("scans the chosen framework and period, and lists saved reports again", async () => {
		store().setFramework("gdpr");
		store().setPeriod("2026-11");
		api.runComplianceScan.mockResolvedValue({ score: 80 });
		await store().startScan("/repo", true);
		expect(api.runComplianceScan).toHaveBeenCalledWith({
			projectPath: "/repo",
			framework: "gdpr",
			period: "2026-11",
			save: true,
		});
		expect(store()).toMatchObject({ phase: "complete", report: { score: 80 }, reports: [{ name: "r1" }] });
	});

	it("leaves the period to the runner and the list alone when not saving", async () => {
		api.runComplianceScan.mockResolvedValue({ score: 1 });
		await store().startScan("/repo");
		expect(api.runComplianceScan).toHaveBeenCalledWith(expect.objectContaining({ period: undefined, save: false }));
		expect(api.listComplianceReports).not.toHaveBeenCalled();
	});

	it("shows why a scan failed", async () => {
		api.runComplianceScan.mockRejectedValue("runner missing");
		await store().startScan("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "runner missing" });
	});

	it("reopens a saved report on its framework and period", async () => {
		api.loadComplianceReport.mockResolvedValueOnce({
			framework: { id: "gdpr" },
			period: { label: "2026-10" },
		});
		await store().openReport("/repo", "r1");
		expect(api.loadComplianceReport).toHaveBeenCalledWith("/repo", "r1");
		expect(store()).toMatchObject({ phase: "complete", framework: "gdpr", period: "2026-10" });

		api.loadComplianceReport.mockRejectedValueOnce(new Error("deleted"));
		await store().openReport("/repo", "r2");
		expect(store()).toMatchObject({ phase: "error", error: "deleted" });
	});

	it("goes back to idle on cancel, follows status events and resets", async () => {
		useComplianceStore.setState({ phase: "scanning", status: "x" });
		await store().cancelScan();
		expect(store()).toMatchObject({ phase: "idle", status: "" });

		let push: (e: unknown) => void = () => undefined;
		const off = vi.fn();
		api.onComplianceEvent.mockImplementation((cb: (e: unknown) => void) => {
			push = cb;
			return off;
		});
		expect(setupComplianceListeners()).toBe(off);
		push({ data: { status: "Checking controls" } });
		push({ data: {} });
		push(undefined);
		expect(store().status).toBe("Checking controls");
		useComplianceStore.setState({ report: {} as never, error: "e" });
		store().reset();
		expect(store()).toMatchObject({ report: null, error: null, status: "" });
	});
});

describe("monthly schedule", () => {
	it("adds the framework once, and drops it to turn the schedule off", async () => {
		await store().loadCatalog("/repo");
		store().setFramework("gdpr");
		api.saveComplianceConfig.mockImplementation(async (_p: string, config: unknown) => ({ config }));
		await store().setMonthly("/repo", true);
		expect(api.saveComplianceConfig).toHaveBeenLastCalledWith("/repo", {
			frameworks: ["iso27001", "gdpr"],
			monthly: true,
		});
		expect(store()).toMatchObject({ savingConfig: false, catalog: { config: { frameworks: ["iso27001", "gdpr"] } } });

		store().setFramework("iso27001");
		await store().setMonthly("/repo", false);
		await store().setMonthly("/repo", false);
		expect(api.saveComplianceConfig).toHaveBeenLastCalledWith("/repo", { frameworks: ["gdpr"], monthly: true });
	});

	it("starts from an empty schedule before the catalog is read", async () => {
		api.saveComplianceConfig.mockResolvedValue({ config: { frameworks: [], monthly: false } });
		await store().setMonthly("/repo", false);
		expect(api.saveComplianceConfig).toHaveBeenCalledWith("/repo", { frameworks: [], monthly: false });
		expect(store().catalog).toBeNull();
	});

	it("says why the schedule could not be saved", async () => {
		api.saveComplianceConfig.mockRejectedValue(new Error("read-only"));
		await store().setMonthly("/repo", true);
		expect(store()).toMatchObject({ error: "read-only", savingConfig: false });
	});
});
