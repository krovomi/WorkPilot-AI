// @vitest-environment node
/**
 * A session id names a file inside the project's sessions folder, nothing else.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { InsightsSession } from "../../../shared/types";
import { InsightsPaths, isSessionId } from "../paths";
import { SessionStorage } from "../session-storage";

const OUTSIDE_IDS = [
	"../outside",
	"../../outside",
	"../../../outside",
	"..\\..\\outside",
	"a/b",
	"",
	"x".repeat(65),
	"session 1",
];

let project: string;
let storage: SessionStorage;
const paths = new InsightsPaths();

function session(id: string): InsightsSession {
	const now = new Date("2026-11-29T10:00:00Z");
	return { id, projectId: "p1", title: "t", messages: [], createdAt: now, updatedAt: now } as InsightsSession;
}

/** A JSON file at every level above the sessions folder, up to the project's parent. */
function decoys(): string[] {
	const files = [
		path.join(paths.getInsightsDir(project), "outside.json"),
		path.join(project, ".workpilot", "outside.json"),
		path.join(project, "outside.json"),
	];
	for (const file of files) writeFileSync(file, JSON.stringify(session("decoy")), "utf-8");
	return files;
}

beforeEach(() => {
	project = mkdtempSync(path.join(tmpdir(), "insights-ids-"));
	mkdirSync(paths.getSessionsDir(project), { recursive: true });
	storage = new SessionStorage(paths);
});

afterEach(() => {
	rmSync(project, { recursive: true, force: true });
});

describe("insights session ids", () => {
	it("accepts the ids the app creates", () => {
		expect(isSessionId(`session-${Date.now()}`)).toBe(true);
		storage.saveSession(project, session("session-1764410400000"));
		expect(storage.loadSessionById(project, "session-1764410400000")?.id).toBe("session-1764410400000");
		expect(storage.deleteSession(project, "session-1764410400000")).toBe(true);
	});

	it.each(OUTSIDE_IDS)("does not delete a file for id %j", (id) => {
		const files = decoys();
		expect(storage.deleteSession(project, id)).toBe(false);
		for (const file of files) expect(existsSync(file)).toBe(true);
	});

	it.each(OUTSIDE_IDS)("does not read a file for id %j", (id) => {
		decoys();
		expect(storage.loadSessionById(project, id)).toBeNull();
	});

	it.each(OUTSIDE_IDS)("does not write a file for id %j", (id) => {
		const files = decoys();
		expect(() => storage.saveSession(project, session(id))).toThrow();
		for (const file of files) expect(JSON.parse(readFileSync(file, "utf-8")).id).toBe("decoy");
	});

	it.each([42, null, undefined, { toString: () => "session-1" }])("refuses a non-string id %p", (id) => {
		expect(isSessionId(id)).toBe(false);
		expect(storage.deleteSession(project, id as unknown as string)).toBe(false);
	});
});
