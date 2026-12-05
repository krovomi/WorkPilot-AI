import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Windows refuses a rename over a file another process holds open.
const busy = vi.hoisted(() => ({ refusals: 0, code: "EBUSY", calls: 0 }));
vi.mock("node:fs", async (importOriginal) => {
	const fs = await importOriginal<typeof import("node:fs")>();
	return {
		...fs,
		renameSync: (from: string, to: string) => {
			busy.calls++;
			if (busy.refusals > 0) {
				busy.refusals--;
				throw Object.assign(new Error("resource busy"), { code: busy.code });
			}
			fs.renameSync(from, to);
		},
	};
});

const { writeJsonAtomic } = await import("../atomic-write");

let dir: string;
let file: string;

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "atomic-write-busy-"));
	file = path.join(dir, "implementation_plan.json");
	writeFileSync(file, '{"status":"backlog"}');
	busy.calls = 0;
	busy.code = "EBUSY";
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("writeJsonAtomic on a busy file", () => {
	it("renames again once the reader lets go", () => {
		busy.refusals = 2;
		writeJsonAtomic(file, { status: "queue" });
		expect(busy.calls).toBe(3);
		expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({ status: "queue" });
		expect(readdirSync(dir)).toEqual(["implementation_plan.json"]);
	});

	it("writes in place, as before, when the file stays busy", () => {
		busy.refusals = 99;
		busy.code = "EPERM";
		writeJsonAtomic(file, { status: "done" });
		expect(busy.calls).toBe(5);
		expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({ status: "done" });
		expect(readdirSync(dir)).toEqual(["implementation_plan.json"]);
		busy.refusals = 0;
	});
});
