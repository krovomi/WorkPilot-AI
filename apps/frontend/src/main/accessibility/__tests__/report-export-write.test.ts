// @vitest-environment node
/**
 * The report written to the file the person chose: CSV with its byte order
 * mark, HTML as is, and a PDF printed from that same HTML in a hidden window
 * with JavaScript off, torn down even when the print fails.
 */
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	windows: [] as Array<{ options: unknown; loaded: string; destroyed: boolean }>,
	printFails: false,
}));

vi.mock("electron", () => ({
	BrowserWindow: class {
		loaded = "";
		destroyed = false;
		webContents = {
			printToPDF: async (options: unknown) => {
				if (world.printFails) throw new Error("printer gone");
				return Buffer.from(`%PDF ${JSON.stringify(options)}`);
			},
		};
		constructor(public options: unknown) {
			world.windows.push(this);
		}
		async loadURL(url: string) {
			this.loaded = url;
		}
		destroy() {
			this.destroyed = true;
		}
	},
}));

import { writeExport } from "../report-export";

const REPORT = {
	score: 80,
	targetLevel: "AA",
	filesScanned: 3,
	criteria: [],
	violations: [{ severity: "serious", ruleId: "img-alt", description: "<b>no alt</b>", file: "a.tsx", line: 2 }],
};

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "a11y-export-"));
	world.windows = [];
	world.printFails = false;
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("writeExport", () => {
	it("writes the CSV with a byte order mark, and the HTML as rendered, without a window", async () => {
		const csv = path.join(dir, "report.csv");
		await writeExport("csv", REPORT, csv, "Report");
		const text = readFileSync(csv, "utf-8");
		expect(text.startsWith("﻿")).toBe(true);
		expect(text).toContain('"img-alt"');

		const html = path.join(dir, "report.html");
		await writeExport("html", REPORT, html, "Accessibility");
		const page = readFileSync(html, "utf-8");
		expect(page).toContain("<h1>Accessibility</h1>");
		expect(page).toContain("&lt;b&gt;no alt&lt;/b&gt;");
		expect(page).toMatch(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}/);
		expect(world.windows).toEqual([]);
	});

	it("prints the PDF from the HTML in a hidden window with no script, then closes it", async () => {
		const pdf = path.join(dir, "report.pdf");
		await writeExport("pdf", REPORT, pdf, "Accessibility");

		expect(readFileSync(pdf, "utf-8")).toBe(`%PDF ${JSON.stringify({ printBackground: true, pageSize: "A4" })}`);
		const [win] = world.windows;
		expect(win.options).toEqual({
			show: false,
			webPreferences: { javascript: false, sandbox: true, contextIsolation: true, nodeIntegration: false },
		});
		expect(win.loaded.startsWith("data:text/html;charset=utf-8,")).toBe(true);
		expect(decodeURIComponent(win.loaded)).toContain("<h1>Accessibility</h1>");
		expect(win.destroyed).toBe(true);
	});

	it("closes the window and writes nothing when the print fails", async () => {
		world.printFails = true;
		const pdf = path.join(dir, "report.pdf");
		await expect(writeExport("pdf", REPORT, pdf, "Accessibility")).rejects.toThrow("printer gone");
		expect(world.windows[0].destroyed).toBe(true);
		expect(() => readFileSync(pdf)).toThrow();
	});
});
