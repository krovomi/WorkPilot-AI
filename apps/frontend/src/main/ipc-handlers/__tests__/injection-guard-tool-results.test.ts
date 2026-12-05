/**
 * The Injection Guard page's view of what the agents read (#388): flagged tool
 * results of every task, and the person's trusted sources, revalidated in main.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	ALERTS_FILENAME,
	readToolResultAlerts,
	readTrustedSources,
	TRUSTED_SOURCES_FILE,
	validateTrustedSources,
	writeTrustedSources,
} from "../injection-guard-tool-results";

// Real files throughout; a test can make one fs call fail once, the way a file
// removed between two calls or a disk error would.
const failOnce = vi.hoisted(() => ({ lstat: false, read: false }));
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	return {
		...fs,
		lstatSync: ((...args: Parameters<typeof fs.lstatSync>) => {
			if (failOnce.lstat) {
				failOnce.lstat = false;
				throw new Error("ENOENT");
			}
			return fs.lstatSync(...args);
		}) as typeof fs.lstatSync,
		readSync: ((...args: Parameters<typeof fs.readSync>) => {
			if (failOnce.read) {
				failOnce.read = false;
				throw new Error("EIO");
			}
			return fs.readSync(...args);
		}) as typeof fs.readSync,
	};
});

let root: string;

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "wp-guard-"));
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

function writeAlerts(dir: string, lines: string[]): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, ALERTS_FILENAME), `${lines.join("\n")}\n`, "utf-8");
}

const alert = (at: string, source: string, level = "suspect") =>
	JSON.stringify({ at, tool: "Read", source, level, findings: ["override"], action: "fenced" });

describe("validateTrustedSources", () => {
	it("keeps the well-formed entries once, in order", () => {
		expect(
			validateTrustedSources({
				sources: ["path:tests/*", "host:docs.python.org", "path:tests/*", "*", "path:*", "x:y", 3],
			}),
		).toEqual(["path:tests/*", "host:docs.python.org"]);
		expect(validateTrustedSources("path:a")).toEqual([]);
	});

	it("drops an entry with no pattern or a pattern too long", () => {
		expect(
			validateTrustedSources(["path:", "host:   ", `path:${"a".repeat(201)}`, `path:${"a".repeat(200)}`]),
		).toEqual([`path:${"a".repeat(200)}`]);
	});
});

describe("trusted sources", () => {
	it("writes the valid entries and reads them back", () => {
		expect(writeTrustedSources(root, ["command:gh issue", "bad"])).toEqual(["command:gh issue"]);
		expect(readTrustedSources(root)).toEqual(["command:gh issue"]);
		const saved = JSON.parse(readFileSync(path.join(root, TRUSTED_SOURCES_FILE), "utf-8"));
		expect(saved).toEqual({ sources: ["command:gh issue"] });
	});

	it("refuses to write through a link", () => {
		const elsewhere = mkdtempSync(path.join(tmpdir(), "wp-elsewhere-"));
		try {
			symlinkSync(elsewhere, path.join(root, ".workpilot"));
			expect(() => writeTrustedSources(root, ["path:a"])).toThrow();
		} finally {
			rmSync(elsewhere, { recursive: true, force: true });
		}
	});

	it("neither reads nor writes a linked list", () => {
		const elsewhere = mkdtempSync(path.join(tmpdir(), "wp-elsewhere-"));
		try {
			const target = path.join(elsewhere, "sources.json");
			writeFileSync(target, JSON.stringify({ sources: ["path:x"] }));
			mkdirSync(path.join(root, ".workpilot"));
			symlinkSync(target, path.join(root, TRUSTED_SOURCES_FILE));
			expect(readTrustedSources(root)).toEqual([]);
			expect(() => writeTrustedSources(root, ["path:a"])).toThrow();
			expect(JSON.parse(readFileSync(target, "utf-8"))).toEqual({ sources: ["path:x"] });
		} finally {
			rmSync(elsewhere, { recursive: true, force: true });
		}
	});

	it("overwrites a longer list completely", () => {
		writeTrustedSources(root, ["path:tests/fixtures/very/long/folder/*", "host:docs.python.org"]);
		expect(writeTrustedSources(root, ["path:a"])).toEqual(["path:a"]);
		expect(readTrustedSources(root)).toEqual(["path:a"]);
	});

	it("reads nothing when there is no list", () => {
		expect(readTrustedSources(root)).toEqual([]);
	});

	it("reads nothing from a list that is a folder, too big or not JSON", () => {
		const file = path.join(root, TRUSTED_SOURCES_FILE);
		mkdirSync(file, { recursive: true });
		expect(readTrustedSources(root)).toEqual([]);
		expect(() => writeTrustedSources(root, ["path:a"])).toThrow();
		rmSync(file, { recursive: true });
		writeFileSync(file, JSON.stringify({ sources: ["path:a"], pad: "x".repeat(256 * 1024) }));
		expect(readTrustedSources(root)).toEqual([]);
		writeFileSync(file, "{ not json");
		expect(readTrustedSources(root)).toEqual([]);
	});

	it("reads nothing when the list goes away while it is opened, or cannot be read", () => {
		writeTrustedSources(root, ["path:a"]);
		failOnce.lstat = true;
		expect(readTrustedSources(root)).toEqual([]);
		failOnce.read = true;
		expect(readTrustedSources(root)).toEqual([]);
		expect(readTrustedSources(root)).toEqual(["path:a"]);
	});
});

describe("readToolResultAlerts", () => {
	it("gathers every task's alerts, worktrees included, newest first, once each", () => {
		const main = path.join(root, ".workpilot", "specs", "001-a");
		const tree = path.join(root, ".workpilot", "worktrees", "tasks", "001-a", ".workpilot", "specs", "001-a");
		writeAlerts(main, [alert("2026-11-09T10:00:00+00:00", "path:a.md")]);
		writeAlerts(tree, [
			alert("2026-11-09T10:00:00+00:00", "path:a.md"),
			alert("2026-11-09T11:00:00+00:00", "host:evil.example", "blocked"),
			"not json",
			JSON.stringify({ at: "x", source: "y", level: "safe" }),
		]);
		const alerts = readToolResultAlerts(root);
		expect(alerts.map((a) => a.source)).toEqual(["host:evil.example", "path:a.md"]);
		expect(alerts[0]).toMatchObject({ spec: "001-a", level: "blocked", tool: "Read" });
	});

	it("keeps what a note says, reads defaults for the rest, and skips a task without notes", () => {
		const spec = path.join(root, ".workpilot", "specs", "002-b");
		mkdirSync(path.join(root, ".workpilot", "specs", "001-quiet"), { recursive: true });
		writeAlerts(spec, [
			"null",
			"3",
			JSON.stringify({ at: "2026-11-09T09:00:00Z", source: "path:x", level: "suspect", tool: 7, findings: "x" }),
			JSON.stringify({ at: "2026-11-09T12:00:00Z", source: "path:y", level: "blocked", action: "withheld" }),
			JSON.stringify({ at: "2026-11-09T12:00:00Z", source: "path:z", level: "suspect", findings: ["a", 2] }),
			JSON.stringify({ at: "2026-11-09T10:00:00Z", source: "path:w", level: "suspect" }),
		]);
		const alerts = readToolResultAlerts(root);
		expect(alerts.map((a) => a.source)).toEqual(["path:y", "path:z", "path:w", "path:x"]);
		expect(alerts[0]).toMatchObject({ tool: "", action: "withheld", findings: [] });
		expect(alerts[1]).toMatchObject({ action: "fenced", findings: ["a"] });
		expect(alerts[3]).toMatchObject({ tool: "", findings: [] });
	});

	it("is empty for a project without tasks", () => {
		expect(readToolResultAlerts(root)).toEqual([]);
	});
});
