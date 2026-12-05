/**
 * The walk every scanner shares: how deep it goes, and what it does with a
 * folder, an entry or a file it cannot read.
 */
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readDirectory, readFile, walkFiles } from "./source-files";

const roots: string[] = [];

afterEach(() => {
	for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function root(): string {
	const dir = mkdtempSync(path.join(tmpdir(), "workpilot-walk-"));
	roots.push(dir);
	return dir;
}

describe("walkFiles", () => {
	it("stops at the depth it is given", () => {
		const dir = root();
		mkdirSync(path.join(dir, "a", "b"), { recursive: true });
		writeFileSync(path.join(dir, "top.go"), "");
		writeFileSync(path.join(dir, "a", "mid.go"), "");
		writeFileSync(path.join(dir, "a", "b", "deep.go"), "");

		expect(walkFiles(dir, [".go"], 1).map((file) => path.relative(dir, file)).sort()).toEqual([
			path.join("a", "mid.go"),
			"top.go",
		]);
	});

	it("answers nothing for a folder it cannot list, and passes over a link to nowhere", () => {
		const dir = root();
		symlinkSync(path.join(dir, "gone.go"), path.join(dir, "dangling.go"));
		writeFileSync(path.join(dir, "kept.go"), "");

		expect(walkFiles(path.join(dir, "missing"), [".go"])).toEqual([]);
		expect(readDirectory(path.join(dir, "missing"))).toBeNull();
		expect(walkFiles(dir, [".go"])).toEqual([path.join(dir, "kept.go")]);
	});
});

describe("readFile", () => {
	it("answers null for a file it cannot read", () => {
		const dir = root();
		writeFileSync(path.join(dir, "a.txt"), "text");
		expect(readFile(path.join(dir, "a.txt"))).toBe("text");
		expect(readFile(path.join(dir, "missing.txt"))).toBeNull();
	});
});
