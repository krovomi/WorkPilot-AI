/**
 * Compliance: every channel takes a project of this app and checked values;
 * the last report the runner returned is the one a JSON export writes, and
 * the monthly schedule runs the projects' own reports.
 */
import { existsSync, readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWindow } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
interface Run {
	result: Promise<unknown>;
	child: { kill: ReturnType<typeof vi.fn> };
}
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	windows: [] as unknown[],
	runCompliance: vi.fn(),
	writeExport: vi.fn(async (..._args: unknown[]) => undefined),
	showSaveDialog: vi.fn(async (..._args: unknown[]): Promise<{ canceled: boolean; filePath?: string }> => ({
		canceled: true,
	})),
	startMonthly: vi.fn((..._args: unknown[]) => () => undefined),
	announce: vi.fn(),
	projects: [{ id: "p1", name: "Shop", path: "/work/shop", extra: 1 }],
}));
vi.mock("electron", () => ({
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	BrowserWindow: { getAllWindows: () => h.windows },
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../compliance/runner", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../compliance/runner")>()),
	runCompliance: h.runCompliance,
}));
vi.mock("../../compliance/monthly", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../compliance/monthly")>()),
	startMonthlyCompliance: h.startMonthly,
}));
vi.mock("../../compliance/report-export", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../compliance/report-export")>()),
	writeExport: h.writeExport,
}));
vi.mock("../../electron-utils", () => ({ showSaveDialog: h.showSaveDialog }));
vi.mock("../../app-language", () => ({ getAppLanguage: () => "fr" }));
vi.mock("../../notification-service", () => ({ notificationService: { announce: h.announce } }));
vi.mock("../../project-store", () => ({ projectStore: { getProjects: () => h.projects } }));
vi.mock("../../security/renderer-path", () => ({
	resolveKnownProject: (p: unknown) => (p === "/work/shop" ? "/work/shop" : null),
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerComplianceHandlers, startComplianceSchedule } from "../compliance-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, args?: unknown) => h.handlers.get(channel)?.({}, args);
const shop = { projectPath: "/work/shop" };

/** The runner's next run, settled by the test. */
function nextRun(): Run & { resolve: (v: unknown) => void; reject: (e: unknown) => void; onEvent?: (p: unknown) => void } {
	let resolve: (v: unknown) => void = () => undefined;
	let reject: (e: unknown) => void = () => undefined;
	const result = new Promise((res, rej) => {
		resolve = res;
		reject = rej;
	});
	const run = { result, child: { kill: vi.fn() }, resolve, reject } as ReturnType<typeof nextRun>;
	h.runCompliance.mockImplementationOnce(async (_root: string, _args: string[], onEvent?: (p: unknown) => void) => {
		run.onEvent = onEvent;
		return run;
	});
	return run;
}
function answers(value: unknown) {
	nextRun().resolve(value);
}

beforeEach(() => {
	h.handlers.clear();
	h.runCompliance.mockReset();
	h.writeExport.mockClear();
	h.showSaveDialog.mockReset().mockResolvedValue({ canceled: true });
	h.windows = [];
	registerComplianceHandlers();
});

describe("compliance:run", () => {
	it("refuses a project of no one, an unknown framework or a period that is not a month", async () => {
		await expect(call(C.COMPLIANCE_RUN, { projectPath: "/etc", framework: "gdpr" })).rejects.toThrow(
			"Not a project of this app",
		);
		await expect(call(C.COMPLIANCE_RUN)).rejects.toThrow("Not a project of this app");
		await expect(call(C.COMPLIANCE_RUN, { ...shop, framework: "../x" })).rejects.toThrow("Unknown framework");
		await expect(call(C.COMPLIANCE_RUN, { ...shop, framework: 1 })).rejects.toThrow("Unknown framework");
		await expect(call(C.COMPLIANCE_RUN, { ...shop, framework: "gdpr", period: "2026-13" })).rejects.toThrow(
			"Not a month",
		);
		await expect(call(C.COMPLIANCE_RUN, { ...shop, framework: "gdpr", period: 202611 })).rejects.toThrow(
			"Not a month",
		);
		expect(h.runCompliance).not.toHaveBeenCalled();
	});

	it("runs the framework for a month, saved when asked, and streams its progress to every window", async () => {
		const win = fakeWindow();
		h.windows = [win];
		const run = nextRun();
		const pending = call(C.COMPLIANCE_RUN, { ...shop, framework: "gdpr", period: "2026-10", save: true });
		await vi.waitFor(() => expect(run.onEvent).toBeTypeOf("function"));
		run.onEvent?.({ step: 1 });
		run.resolve({ score: 90 });
		await expect(pending).resolves.toEqual({ score: 90 });
		expect(h.runCompliance).toHaveBeenCalledWith(
			"/work/shop",
			["--framework", "gdpr", "--period", "2026-10", "--save"],
			expect.any(Function),
		);
		expect(win.sent).toEqual([[C.COMPLIANCE_EVENT, { step: 1 }]]);
	});

	it("stops the run in progress when a new one starts, or on cancel", async () => {
		const first = nextRun();
		const one = call(C.COMPLIANCE_RUN, { ...shop, framework: "gdpr" });
		await vi.waitFor(() => expect(first.onEvent).toBeDefined());
		const second = nextRun();
		const two = call(C.COMPLIANCE_RUN, { ...shop, framework: "soc2" });
		await vi.waitFor(() => expect(second.onEvent).toBeDefined());
		expect(first.child.kill).toHaveBeenCalledWith("SIGTERM");
		expect(h.runCompliance.mock.calls[1][1]).toEqual(["--framework", "soc2"]);
		// The first run ending does not forget the second one.
		first.reject(new Error("stopped"));
		await expect(one).rejects.toThrow("stopped");
		expect(call(C.COMPLIANCE_CANCEL)).toBe(true);
		expect(second.child.kill).toHaveBeenCalledWith("SIGTERM");
		second.resolve({});
		await two;
		expect(call(C.COMPLIANCE_CANCEL)).toBe(true);
		expect(second.child.kill).toHaveBeenCalledTimes(1);
	});
});

describe("listing, loading and configuring", () => {
	it("lists the frameworks and the saved reports, without progress", async () => {
		answers(["gdpr"]);
		await expect(call(C.COMPLIANCE_FRAMEWORKS, shop)).resolves.toEqual(["gdpr"]);
		answers(["gdpr-2026-10.json"]);
		await expect(call(C.COMPLIANCE_REPORTS, shop)).resolves.toEqual(["gdpr-2026-10.json"]);
		expect(h.runCompliance.mock.calls).toEqual([
			["/work/shop", ["--frameworks"], undefined],
			["/work/shop", ["--list"], undefined],
		]);
		expect(() => call(C.COMPLIANCE_FRAMEWORKS, { projectPath: "/elsewhere" })).toThrow("Not a project of this app");
	});

	it("loads a saved report by its name only", async () => {
		await expect(call(C.COMPLIANCE_LOAD, { ...shop, name: "../../secret.json" })).rejects.toThrow("Not a report");
		await expect(call(C.COMPLIANCE_LOAD, { ...shop })).rejects.toThrow("Not a report");
		answers({ framework: { id: "gdpr" } });
		await expect(call(C.COMPLIANCE_LOAD, { ...shop, name: "gdpr-2026-10.json" })).resolves.toEqual({
			framework: { id: "gdpr" },
		});
		expect(h.runCompliance).toHaveBeenCalledWith("/work/shop", ["--load", "gdpr-2026-10.json"], undefined);
	});

	it("hands a checked config to the runner in a temporary file it removes afterwards", async () => {
		await expect(call(C.COMPLIANCE_CONFIG, { ...shop, config: { frameworks: ["../x"] } })).rejects.toThrow(
			"Not a compliance configuration",
		);
		let seen: { file: string; text: string } | null = null;
		h.runCompliance.mockImplementationOnce(async (_root: string, args: string[]) => {
			seen = { file: args[1], text: readFileSync(args[1], "utf-8") };
			return { result: Promise.resolve({ saved: true }), child: { kill: vi.fn() } };
		});
		await expect(
			call(C.COMPLIANCE_CONFIG, { ...shop, config: { frameworks: ["gdpr"], monthly: true, other: "x" } }),
		).resolves.toEqual({ saved: true });
		expect(JSON.parse(seen?.text ?? "")).toEqual({ frameworks: ["gdpr"], monthly: true });
		expect(existsSync(seen?.file ?? "")).toBe(false);
	});
});

describe("compliance:export", () => {
	it("refuses an unknown format, or when no report was run or loaded", async () => {
		await expect(call(C.COMPLIANCE_EXPORT, { format: "exe" })).rejects.toThrow("Unknown export format");
		await expect(call(C.COMPLIANCE_EXPORT, { format: "json" })).rejects.toThrow("No report to export");
	});

	it("writes the last report where the person chose, named after its framework and month", async () => {
		answers({ framework: { id: "gdpr" }, period: { label: "2026/10 (Oct)" } });
		await call(C.COMPLIANCE_RUN, { ...shop, framework: "gdpr" });
		h.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: "/out/r.pdf" });
		await expect(
			call(C.COMPLIANCE_EXPORT, { format: "pdf", document: { title: "T" }, language: "en" }),
		).resolves.toBe("/out/r.pdf");
		expect(h.showSaveDialog).toHaveBeenCalledWith({
			defaultPath: "gdpr-2026_10__Oct_.pdf",
			filters: [{ name: "PDF", extensions: ["pdf"] }],
		});
		expect(h.writeExport).toHaveBeenCalledWith(
			"pdf",
			{ report: { framework: { id: "gdpr" }, period: { label: "2026/10 (Oct)" } }, document: { title: "T" }, language: "en" },
			"/out/r.pdf",
		);
	});

	it("names a report without framework or month generically, in the app's language", async () => {
		answers({ framework: { id: 3 } });
		await call(C.COMPLIANCE_LOAD, { ...shop, name: "gdpr-2026-10.json" });
		h.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: "/out/r.csv" });
		await call(C.COMPLIANCE_EXPORT, { format: "csv" });
		expect(h.showSaveDialog.mock.calls[0][0]).toMatchObject({ defaultPath: "compliance-report.csv" });
		expect(h.writeExport.mock.calls[0][1]).toMatchObject({ language: "fr", document: undefined });
	});

	it("writes nothing when the dialog is cancelled or gives no file", async () => {
		answers({});
		await call(C.COMPLIANCE_LOAD, { ...shop, name: "gdpr-2026-10.json" });
		await expect(call(C.COMPLIANCE_EXPORT, { format: "json" })).resolves.toBeNull();
		h.showSaveDialog.mockResolvedValueOnce({ canceled: false });
		await expect(call(C.COMPLIANCE_EXPORT, { format: "json" })).resolves.toBeNull();
		expect(h.writeExport).not.toHaveBeenCalled();
	});
});

describe("startComplianceSchedule", () => {
	it("runs the monthly report of the app's projects and announces it", async () => {
		const stop = startComplianceSchedule();
		expect(stop).toBeTypeOf("function");
		const deps = h.startMonthly.mock.calls[0][0] as {
			projects: () => unknown;
			resolve: (p: string) => unknown;
			run: (root: string) => Promise<unknown>;
			announce: (id: string, text: unknown) => void;
			language: () => string;
		};
		expect(deps.projects()).toEqual([{ id: "p1", name: "Shop", path: "/work/shop" }]);
		expect(deps.resolve("/work/shop")).toBe("/work/shop");
		expect(deps.resolve("/etc")).toBeNull();
		answers({ made: [] });
		await expect(deps.run("/work/shop")).resolves.toEqual({ made: [] });
		expect(h.runCompliance).toHaveBeenCalledWith("/work/shop", ["--monthly"]);
		deps.announce("p1", { title: "t" });
		expect(h.announce).toHaveBeenCalledWith("p1", { title: "t" });
		expect(deps.language()).toBe("fr");
	});
});
