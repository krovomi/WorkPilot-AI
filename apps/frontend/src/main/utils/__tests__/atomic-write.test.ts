import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { writeJsonAtomic } from "../atomic-write";

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "atomic-write-"));
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("writeJsonAtomic", () => {
	it("replaces the file with the new JSON and leaves nothing beside it", () => {
		const file = path.join(dir, "implementation_plan.json");
		writeFileSync(file, '{"status":"backlog"}');
		writeJsonAtomic(file, { status: "in_progress", feature: "A card" });
		expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({ status: "in_progress", feature: "A card" });
		expect(readFileSync(file, "utf-8")).toContain('\n  "status"');
		expect(readdirSync(dir)).toEqual(["implementation_plan.json"]);
	});

	it("keeps the old file and removes its temporary copy when the write cannot land", () => {
		// A folder where the file should be: the rename fails.
		const target = path.join(dir, "task_metadata.json");
		mkdirSync(target);
		writeFileSync(path.join(target, "keep"), "x");
		expect(() => writeJsonAtomic(target, { priority: "high" })).toThrow();
		expect(readdirSync(dir)).toEqual(["task_metadata.json"]);
		expect(readdirSync(target)).toEqual(["keep"]);
	});
});
