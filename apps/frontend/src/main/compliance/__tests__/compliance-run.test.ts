// @vitest-environment node
/**
 * The compliance runner process (its arguments, its result, progress and
 * error lines, how it ends), the export written to disk in each format, and
 * the monthly pass on its timer with the configs it does not read. The
 * process and the PDF window are stand-ins; the files are real.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	packaged: false,
	spawned: [] as Array<{ exe: string; args: string[]; options: { cwd: string; env: unknown } }>,
	child: null as unknown,
	windows: [] as Array<{ options: unknown; loaded: string[]; destroyed: boolean }>,
	printFails: false,
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return world.packaged;
		},
		getAppPath: () => path.join(path.sep, "app", "frontend"),
	},
	BrowserWindow: class {
		private readonly record: { options: unknown; loaded: string[]; destroyed: boolean };
		constructor(options: unknown) {
			this.record = { options, loaded: [], destroyed: false };
			world.windows.push(this.record);
		}
		loadURL(url: string) {
			this.record.loaded.push(url);
			return Promise.resolve();
		}
		webContents = {
			printToPDF: async () => {
				if (world.printFails) throw new Error("print failed");
				return Buffer.from("%PDF-fake");
			},
		};
		destroy() {
			this.record.destroyed = true;
		}
	},
}));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "python3" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));
vi.mock("node:child_process", async () => {
	const { EventEmitter } = await vi.importActual<typeof import("node:events")>("node:events");
	return {
		spawn: (exe: string, args: string[], options: { cwd: string; env: unknown }) => {
			world.spawned.push({ exe, args, options });
			const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
			world.child = child;
			return child;
		},
	};
});

import { checkMonthly, readMade, readMonthlyConfig, startMonthlyCompliance } from "../monthly";
import { toCsv, writeExport } from "../report-export";
import { runCompliance } from "../runner";

type Child = { stdout: NodeJS.EventEmitter; stderr: NodeJS.EventEmitter; emit(e: string, ...a: unknown[]): boolean };
const child = () => world.child as Child;
const out = (text: string) => child().stdout.emit("data", Buffer.from(text));

/** The monthly pass's timing (monthly.ts). */
const FIRST_CHECK_MS = 3 * 60_000;
const EVERY_MS = 6 * 60 * 60_000;

const DOC = {
	title: "Report",
	summary: ["one"],
	tables: [
		{ title: "First", columns: ["A"], rows: [["1"]] },
		{ title: "Second", columns: ["B"], rows: [["2"]] },
	],
};

let root: string;

beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "compliance-run-"));
	world.packaged = false;
	world.spawned = [];
	world.child = null;
	world.windows = [];
	world.printFails = false;
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe("runCompliance", () => {
	it("runs the backend's runner on the project and answers its result line, progress aside", async () => {
		const events: unknown[] = [];
		const { result } = await runCompliance("/projects/shop", ["--framework", "soc2"], (e) => events.push(e));
		const backend = path.resolve(path.sep, "app", "backend");
		expect(world.spawned[0]).toEqual({
			exe: "python3",
			args: [path.join(backend, "runners", "compliance_runner.py"), "--project-path", "/projects/shop", "--framework", "soc2"],
			options: { cwd: backend, env: { RUNNER: "1" } },
		});
		out('COMPLIANCE_EVENT:{"step":1}\nCOMPLIANCE_EVENT:{broken\n\nnoise\nCOMPLIANCE_RES');
		out('ULT:{"made":[]}\n');
		child().stderr.emit("data", Buffer.from("warning"));
		child().emit("close", 0);
		await expect(result).resolves.toEqual({ made: [] });
		expect(events).toEqual([{ step: 1 }]);
		expect(console.error).toHaveBeenCalledWith("[Compliance] stderr:", "warning");
	});

	it("runs from the packaged backend, and fails with the runner's error or its exit code", async () => {
		world.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: path.join(path.sep, "res"), configurable: true });
		const failed = await runCompliance("/p", []);
		expect(world.spawned[0].options.cwd).toBe(path.resolve(path.sep, "res", "backend"));
		out('COMPLIANCE_ERROR:"No \\"soc2\\" evidence"\n');
		child().emit("close", 1);
		await expect(failed.result).rejects.toThrow('No "soc2" evidence');

		const badResult = await runCompliance("/p", []);
		out("COMPLIANCE_RESULT:{cut\n");
		child().emit("close", 0);
		await expect(badResult.result).rejects.toThrow("compliance runner exited with code 0");
		expect(console.error).toHaveBeenCalledWith("[Compliance] Bad result line:", expect.any(SyntaxError));

		const unstartable = await runCompliance("/p", []);
		child().emit("error", new Error("spawn python3 ENOENT"));
		await expect(unstartable.result).rejects.toThrow("Failed to start compliance runner: spawn python3 ENOENT");
	});
});

describe("writeExport", () => {
	const request = { report: { id: "soc2" }, document: DOC, language: "fr" };

	it("writes the report as JSON, the tables as CSV and the page as HTML", async () => {
		await writeExport("json", request, path.join(root, "r.json"));
		expect(JSON.parse(readFileSync(path.join(root, "r.json"), "utf-8"))).toEqual({ id: "soc2" });

		await writeExport("csv", request, path.join(root, "r.csv"));
		const csv = readFileSync(path.join(root, "r.csv"), "utf-8");
		expect(csv.startsWith("﻿")).toBe(true);
		expect(toCsv(DOC)).toBe('"First"\r\n"A"\r\n"1"\r\n\r\n"Second"\r\n"B"\r\n"2"\r\n');

		await writeExport("html", request, path.join(root, "r.html"));
		expect(readFileSync(path.join(root, "r.html"), "utf-8")).toContain('<html lang="fr">');
	});

	it("prints the PDF in a hidden window without scripts, closed even when printing fails", async () => {
		await writeExport("pdf", request, path.join(root, "r.pdf"));
		expect(readFileSync(path.join(root, "r.pdf"), "utf-8")).toBe("%PDF-fake");
		expect(world.windows[0].options).toEqual({
			show: false,
			webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false },
		});
		expect(world.windows[0].loaded[0].startsWith("data:text/html;charset=utf-8,")).toBe(true);
		expect(world.windows[0].destroyed).toBe(true);

		world.printFails = true;
		await expect(writeExport("pdf", request, path.join(root, "r2.pdf"))).rejects.toThrow("print failed");
		expect(world.windows[1].destroyed).toBe(true);
	});
});

describe("the monthly report", () => {
	const complianceDir = () => path.join(root, ".workpilot", "compliance");

	it("reads no config that is missing, not a file or not JSON", () => {
		mkdirSync(complianceDir(), { recursive: true });
		expect(readMonthlyConfig(root)).toBeNull();
		mkdirSync(path.join(complianceDir(), "config.json"));
		expect(readMonthlyConfig(root)).toBeNull();
		rmSync(path.join(complianceDir(), "config.json"), { recursive: true });
		writeFileSync(path.join(complianceDir(), "config.json"), "{ not json");
		expect(readMonthlyConfig(root)).toBeNull();
	});

	it("reads only the well-formed reports the runner made", () => {
		expect(readMade(null)).toEqual([]);
		expect(readMade({ made: "x" })).toEqual([]);
		expect(readMade({ made: [null, { name: "n", framework: { id: "soc2" }, alerts: [null] }] })).toEqual([
			{ name: "n", framework: { id: "soc2", name: "soc2" }, period: "", coveragePercent: 0, alerts: [{ controlId: "" }] },
		]);
	});

	it("announces in English, and keeps going after a project whose run failed", async () => {
		const due = (name: string) => {
			const dir = path.join(root, name, ".workpilot", "compliance");
			mkdirSync(dir, { recursive: true });
			writeFileSync(path.join(dir, "config.json"), JSON.stringify({ frameworks: ["soc2"], monthly: true }));
			return path.join(root, name);
		};
		const broken = due("broken");
		const shop = due("shop");
		const announce = vi.fn();
		const failure = new Error("runner crashed");
		const made = await checkMonthly({
			projects: () => [
				{ id: "b", name: "Broken", path: broken },
				{ id: "s", name: "Shop", path: shop },
			],
			resolve: (p) => p,
			run: async (p) => {
				if (p === broken) throw failure;
				return { made: [{ name: "x", framework: { id: "soc2", name: "SOC 2" }, period: "2026-11", coveragePercent: 50, alerts: [{ controlId: "CC1" }] }] };
			},
			announce,
			language: () => "en",
			now: () => new Date(Date.UTC(2026, 11, 1)),
		});
		expect(made).toBe(1);
		expect(console.warn).toHaveBeenCalledWith("[Compliance] The monthly report of Broken failed:", failure);
		expect(announce).toHaveBeenCalledWith("s", {
			title: "Compliance: Shop",
			body: "SOC 2 2026-11: 50% of the controls covered, 1 without evidence for over 30 days (CC1).",
		});
	});

	it("passes a few minutes after start then every six hours, one pass at a time, until stopped", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "setInterval", "clearInterval"] });
		const dir = path.join(root, ".workpilot", "compliance");
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, "config.json"), JSON.stringify({ frameworks: ["soc2"], monthly: true }));
		let release: () => void = () => undefined;
		const run = vi.fn(
			() =>
				new Promise<unknown>((resolve) => {
					release = () => resolve({ made: [] });
				}),
		);
		const stop = startMonthlyCompliance({
			projects: () => [{ id: "p", name: "Shop", path: root }],
			resolve: (p) => p,
			run,
			announce: vi.fn(),
			language: () => "en",
		});
		await vi.advanceTimersByTimeAsync(FIRST_CHECK_MS - 1);
		expect(run).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(1);
		expect(run).toHaveBeenCalledTimes(1);
		// Six hours on, the first pass is still running: no second one.
		await vi.advanceTimersByTimeAsync(EVERY_MS - FIRST_CHECK_MS);
		expect(run).toHaveBeenCalledTimes(1);
		release();
		await vi.advanceTimersByTimeAsync(EVERY_MS);
		expect(run).toHaveBeenCalledTimes(2);
		release();
		stop();
		await vi.advanceTimersByTimeAsync(EVERY_MS * 2);
		expect(run).toHaveBeenCalledTimes(2);
	});
});
