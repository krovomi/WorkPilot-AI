// @vitest-environment node
/**
 * The automations' files on a real disk: a rules file that is not JSON reads
 * as no rules, a ledger keeps the 2000 newest events it has seen and the 100
 * last activities, and the board's issue cards are read from the spec
 * folders only.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { Project } from "../../../shared/types";
import { issueNumbersOnBoard } from "../cards";
import { automationsDir, readLedger, readRules, writeLedger } from "../store";

/** The ledger's limits (store.ts). */
const MAX_SEEN = 2000;
const MAX_ACTIVITY = 100;

let root: string;
let project: Project;

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "automations-store-"));
	project = { id: "p1", path: root, autoBuildPath: ".workpilot" } as Project;
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("the automations' files", () => {
	it("reads a rules file that is not JSON as no rules", () => {
		mkdirSync(automationsDir(project), { recursive: true });
		writeFileSync(path.join(automationsDir(project), "rules.json"), "{ not json");
		expect(readRules(project)).toEqual([]);
	});

	it("keeps the newest events seen and the last activities", () => {
		const ledger = readLedger(project);
		for (let i = 0; i < MAX_SEEN + 2; i++) {
			// Written newest first, so the order of the keys is not the order of age.
			const at = new Date(Date.UTC(2026, 0, 1, 0, 0, MAX_SEEN + 2 - i)).toISOString();
			ledger.seen[`event:${i}`] = { at } as never;
		}
		ledger.activity = Array.from({ length: MAX_ACTIVITY + 5 }, (_, i) => ({ at: String(i) }) as never);
		writeLedger(project, ledger);

		const stored = JSON.parse(readFileSync(path.join(automationsDir(project), "ledger.json"), "utf-8"));
		expect(Object.keys(stored.seen)).toHaveLength(MAX_SEEN);
		expect(stored.seen["event:0"]).toBeDefined();
		expect(stored.seen[`event:${MAX_SEEN + 1}`]).toBeUndefined();
		expect(stored.seen[`event:${MAX_SEEN}`]).toBeUndefined();
		expect(stored.activity).toHaveLength(MAX_ACTIVITY);
		expect(stored.activity[0].at).toBe("5");
	});

	it("reads the board's issue cards from the spec folders only", () => {
		const specs = path.join(root, ".workpilot", "specs");
		mkdirSync(path.join(specs, "001-issue"), { recursive: true });
		writeFileSync(path.join(specs, "001-issue", "task_metadata.json"), JSON.stringify({ githubIssueNumber: 7 }));
		writeFileSync(path.join(specs, "notes.md"), "not a card");
		expect(issueNumbersOnBoard(project)).toEqual(new Set([7]));
	});
});
