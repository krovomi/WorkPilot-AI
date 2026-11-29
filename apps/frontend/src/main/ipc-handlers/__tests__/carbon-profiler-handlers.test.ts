/**
 * Carbon profiler: every channel takes a project of this app and checked
 * values (a month, a format, settings of the known shape); an export is
 * written where the person chose, and the budget schedule runs each
 * project's own check.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWindow } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
interface Run {
	result: Promise<unknown>;
	child: { kill: ReturnType<typeof vi.fn> };
	resolve: (v: unknown) => void;
	reject: (e: unknown) => void;
	onEvent?: (p: unknown) => void;
}
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	windows: [] as unknown[],
	runCarbon: vi.fn(),
	readConfig: (raw: unknown): unknown => ((raw as { region?: string })?.region === "FR" ? { region: "FR" } : null),
	showSaveDialog: vi.fn(async (..._args: unknown[]): Promise<{ canceled: boolean; filePath?: string }> => ({
		canceled: true,
	})),
	startChecks: vi.fn((..._args: unknown[]) => () => undefined),
	announce: vi.fn(),
}));
vi.mock("electron", () => ({
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	BrowserWindow: { getAllWindows: () => h.windows },
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../carbon/runner", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../carbon/runner")>()),
	runCarbon: h.runCarbon,
}));
vi.mock("../../carbon/budget-alerts", () => ({
	readCarbonConfig: (raw: unknown) => h.readConfig(raw),
	startCarbonBudgetChecks: h.startChecks,
}));
vi.mock("../../electron-utils", () => ({ showSaveDialog: h.showSaveDialog }));
vi.mock("../../app-language", () => ({ getAppLanguage: () => "fr" }));
vi.mock("../../notification-service", () => ({ notificationService: { announce: h.announce } }));
vi.mock("../../project-store", () => ({
	projectStore: { getProjects: () => [{ id: "p1", name: "Shop", path: "/work/my shop", extra: 1 }] },
}));
vi.mock("../../security/renderer-path", () => ({
	resolveKnownProject: (p: unknown) => (p === "/work/my shop" ? "/work/my shop" : null),
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerCarbonProfilerHandlers, startCarbonBudgetSchedule } from "../carbon-profiler-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, args?: unknown) => h.handlers.get(channel)?.({}, args);
const shop = { projectPath: "/work/my shop" };
const out = mkdtempSync(path.join(tmpdir(), "carbon-export-"));
afterAll(() => rmSync(out, { recursive: true, force: true }));

function nextRun(): Run {
	const run = { child: { kill: vi.fn() } } as unknown as Run;
	run.result = new Promise((resolve, reject) => {
		run.resolve = resolve;
		run.reject = reject;
	});
	h.runCarbon.mockImplementationOnce(async (_root: string, _args: string[], onEvent?: (p: unknown) => void) => {
		run.onEvent = onEvent;
		return run;
	});
	return run;
}
const answers = (value: unknown) => nextRun().resolve(value);

beforeEach(() => {
	h.handlers.clear();
	h.runCarbon.mockReset();
	h.showSaveDialog.mockReset().mockResolvedValue({ canceled: true });
	h.windows = [];
	registerCarbonProfilerHandlers();
});

describe("carbonProfiler:run", () => {
	it("refuses a project of no one or a value that is not a month", async () => {
		await expect(call(C.CARBON_PROFILER_RUN, { projectPath: "/etc" })).rejects.toThrow("Not a project of this app");
		await expect(call(C.CARBON_PROFILER_RUN)).rejects.toThrow("Not a project of this app");
		await expect(call(C.CARBON_PROFILER_RUN, { ...shop, month: "2026-00" })).rejects.toThrow("Not a month");
		await expect(call(C.CARBON_PROFILER_RUN, { ...shop, month: 11 })).rejects.toThrow("Not a month");
		expect(h.runCarbon).not.toHaveBeenCalled();
	});

	it("sums the current month, or the month asked with a backfill, streaming progress to every window", async () => {
		const win = fakeWindow();
		h.windows = [win];
		answers({ kg: 1 });
		await expect(call(C.CARBON_PROFILER_RUN, { ...shop, month: "" })).resolves.toEqual({ kg: 1 });
		const run = nextRun();
		const pending = call(C.CARBON_PROFILER_RUN, { ...shop, month: "2026-10", backfill: true });
		await vi.waitFor(() => expect(run.onEvent).toBeTypeOf("function"));
		run.onEvent?.({ done: 3 });
		run.resolve({ kg: 2 });
		await expect(pending).resolves.toEqual({ kg: 2 });
		expect(h.runCarbon.mock.calls.map((c) => c.slice(0, 2))).toEqual([
			["/work/my shop", []],
			["/work/my shop", ["--month", "2026-10", "--backfill"]],
		]);
		expect(win.sent).toEqual([[C.CARBON_PROFILER_EVENT, { done: 3 }]]);
	});

	it("stops the run in progress when a new one starts, or on cancel", async () => {
		const first = nextRun();
		const one = call(C.CARBON_PROFILER_RUN, shop);
		await vi.waitFor(() => expect(first.onEvent).toBeDefined());
		const second = nextRun();
		const two = call(C.CARBON_PROFILER_RUN, shop);
		await vi.waitFor(() => expect(second.onEvent).toBeDefined());
		expect(first.child.kill).toHaveBeenCalledWith("SIGTERM");
		first.reject(new Error("stopped"));
		await expect(one).rejects.toThrow("stopped");
		expect(call(C.CARBON_PROFILER_CANCEL)).toBe(true);
		expect(second.child.kill).toHaveBeenCalledWith("SIGTERM");
		second.resolve({});
		await two;
		expect(call(C.CARBON_PROFILER_CANCEL)).toBe(true);
		expect(second.child.kill).toHaveBeenCalledTimes(1);
	});
});

describe("carbonProfiler:config", () => {
	it("refuses settings of another shape", async () => {
		await expect(call(C.CARBON_PROFILER_CONFIG, { ...shop, config: { region: "../x" } })).rejects.toThrow(
			"Not carbon settings",
		);
	});

	it("hands checked settings to the runner in a temporary file it removes afterwards", async () => {
		let seen: { file: string; text: string } | null = null;
		h.runCarbon.mockImplementationOnce(async (_root: string, args: string[]) => {
			seen = { file: args[1], text: readFileSync(args[1], "utf-8") };
			return { result: Promise.resolve({ saved: true }), child: { kill: vi.fn() } };
		});
		await expect(call(C.CARBON_PROFILER_CONFIG, { ...shop, config: { region: "FR", extra: 1 } })).resolves.toEqual({
			saved: true,
		});
		expect(JSON.parse(seen?.text ?? "")).toEqual({ region: "FR" });
		expect(existsSync(seen?.file ?? "")).toBe(false);
	});
});

describe("carbonProfiler:export", () => {
	it("refuses a missing month, an unknown format or an empty export", async () => {
		await expect(call(C.CARBON_PROFILER_EXPORT, { ...shop, format: "csv" })).rejects.toThrow("Not a month");
		await expect(call(C.CARBON_PROFILER_EXPORT, { ...shop, month: "2026-10", format: "exe" })).rejects.toThrow(
			"Unknown export format",
		);
		answers({ content: 3 });
		await expect(call(C.CARBON_PROFILER_EXPORT, { ...shop, month: "2026-10", format: "csv" })).rejects.toThrow(
			"The export is empty",
		);
		answers(null);
		await expect(call(C.CARBON_PROFILER_EXPORT, { ...shop, month: "2026-10", format: "csv" })).rejects.toThrow(
			"The export is empty",
		);
	});

	it("writes the month's export where the person chose, named after the project", async () => {
		const file = path.join(out, "c.md");
		answers({ content: "# October" });
		h.showSaveDialog.mockResolvedValueOnce({ canceled: false, filePath: file });
		await expect(call(C.CARBON_PROFILER_EXPORT, { ...shop, month: "2026-10", format: "md" })).resolves.toBe(file);
		expect(h.runCarbon).toHaveBeenCalledWith("/work/my shop", ["--export", "2026-10", "--format", "md"], undefined);
		expect(h.showSaveDialog).toHaveBeenCalledWith({
			defaultPath: "carbon-my_shop-2026-10.md",
			filters: [{ name: "MD", extensions: ["md"] }],
		});
		expect(readFileSync(file, "utf-8")).toBe("# October");
	});

	it("writes nothing when the dialog is cancelled or gives no file", async () => {
		answers({ content: "x" });
		await expect(call(C.CARBON_PROFILER_EXPORT, { ...shop, month: "2026-10", format: "json" })).resolves.toBeNull();
		answers({ content: "x" });
		h.showSaveDialog.mockResolvedValueOnce({ canceled: false });
		await expect(call(C.CARBON_PROFILER_EXPORT, { ...shop, month: "2026-10", format: "json" })).resolves.toBeNull();
	});
});

describe("startCarbonBudgetSchedule", () => {
	it("checks the budget of the app's projects and announces it", async () => {
		expect(startCarbonBudgetSchedule()).toBeTypeOf("function");
		const deps = h.startChecks.mock.calls[0][0] as {
			projects: () => unknown;
			resolve: (p: string) => unknown;
			run: (root: string) => Promise<unknown>;
			announce: (id: string, text: unknown) => void;
			language: () => string;
		};
		expect(deps.projects()).toEqual([{ id: "p1", name: "Shop", path: "/work/my shop" }]);
		expect(deps.resolve("/work/my shop")).toBe("/work/my shop");
		expect(deps.resolve("/etc")).toBeNull();
		answers({ over: false });
		await expect(deps.run("/work/my shop")).resolves.toEqual({ over: false });
		expect(h.runCarbon).toHaveBeenCalledWith("/work/my shop", ["--budget-check"]);
		deps.announce("p1", { title: "t" });
		expect(h.announce).toHaveBeenCalledWith("p1", { title: "t" });
		expect(deps.language()).toBe("fr");
	});
});
