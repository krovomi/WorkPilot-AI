// @vitest-environment node
/**
 * Insights sessions on a real project folder: SessionManager over the real
 * SessionStorage and InsightsPaths.
 */
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InsightsSession } from "../../../shared/types";
import { InsightsPaths } from "../paths";
import { SessionManager } from "../session-manager";
import { SessionStorage } from "../session-storage";

let project: string;
let paths: InsightsPaths;
let storage: SessionStorage;
let manager: SessionManager;

const insightsDir = () => path.join(project, ".workpilot", "insights");
const sessionsDir = () => path.join(insightsDir(), "sessions");

/** A session as saved on disk, where dates are ISO strings. */
function writeSession(
	session: Omit<Partial<InsightsSession>, "createdAt" | "updatedAt"> & { id: string; createdAt?: string; updatedAt?: string },
) {
	mkdirSync(sessionsDir(), { recursive: true });
	writeFileSync(
		path.join(sessionsDir(), `${session.id}.json`),
		JSON.stringify({
			projectId: "p1",
			messages: [],
			createdAt: "2026-11-01T10:00:00Z",
			updatedAt: "2026-11-01T10:00:00Z",
			...session,
		}),
	);
}

function pointTo(id: string) {
	mkdirSync(insightsDir(), { recursive: true });
	writeFileSync(path.join(insightsDir(), "current_session.json"), JSON.stringify({ currentSessionId: id }));
}

let clock = 1_700_000_000_000;

beforeEach(() => {
	project = mkdtempSync(path.join(tmpdir(), "insights-project-"));
	paths = new InsightsPaths();
	storage = new SessionStorage(paths);
	manager = new SessionManager(storage, paths);
	vi.spyOn(Date, "now").mockImplementation(() => ++clock);
});

afterEach(() => {
	rmSync(project, { recursive: true, force: true });
	vi.restoreAllMocks();
});

describe("loading the current session", () => {
	it("has none in a fresh project", () => {
		expect(manager.loadSession("p1", project)).toBeNull();
	});

	it("reads the session the pointer names, with its dates, and keeps it cached", () => {
		writeSession({
			id: "session-1",
			title: "Auth",
			messages: [
				{
					id: "m1",
					role: "assistant",
					content: "hi",
					timestamp: "2026-11-01T10:01:00Z",
					toolsUsed: [{ name: "Read", timestamp: "2026-11-01T10:00:30Z" }],
				} as never,
			],
		});
		pointTo("session-1");
		const session = manager.loadSession("p1", project);
		expect(session?.title).toBe("Auth");
		expect(session?.createdAt).toBeInstanceOf(Date);
		expect(session?.messages[0].timestamp).toBeInstanceOf(Date);
		expect(session?.messages[0].toolsUsed?.[0].timestamp).toBeInstanceOf(Date);

		rmSync(sessionsDir(), { recursive: true });
		expect(manager.loadSession("p1", project)).toBe(session);
		expect(manager.getCachedSession("p1")).toBe(session);
		manager.clearCache("p1");
		expect(manager.getCachedSession("p1")).toBeNull();
		expect(manager.loadSession("p1", project)).toBeNull();
	});

	it.each([
		["an unreadable pointer", "{"],
		["a pointer without an id", "{}"],
	])("has none with %s", (_label, content) => {
		mkdirSync(insightsDir(), { recursive: true });
		writeFileSync(path.join(insightsDir(), "current_session.json"), content);
		expect(manager.loadSession("p1", project)).toBeNull();
	});

	it("has none when the session file is broken", () => {
		mkdirSync(sessionsDir(), { recursive: true });
		writeFileSync(path.join(sessionsDir(), "session-1.json"), "{ broken");
		pointTo("session-1");
		expect(manager.loadSession("p1", project)).toBeNull();
	});

	it("never reads a pointer that is not a session id", () => {
		pointTo("../../secrets");
		expect(manager.loadSession("p1", project)).toBeNull();
	});
});

describe("migrating the single-session file", () => {
	function writeOld(session: Record<string, unknown>) {
		mkdirSync(insightsDir(), { recursive: true });
		writeFileSync(path.join(insightsDir(), "session.json"), JSON.stringify(session));
	}

	it("turns it into a titled session and makes it current", () => {
		writeOld({
			id: "session-old",
			projectId: "p1",
			messages: [{ id: "m", role: "user", content: "  Why is the build slow?  ", timestamp: "2026-10-01T00:00:00Z" }],
			createdAt: "2026-10-01T00:00:00Z",
			updatedAt: "2026-10-01T00:00:00Z",
		});
		const session = manager.loadSession("p1", project);
		expect(session?.title).toBe("Why is the build slow?");
		expect(existsSync(path.join(insightsDir(), "session.json"))).toBe(false);
	});

	it("names a conversation without a user message Imported Conversation", () => {
		writeOld({
			id: "session-old",
			projectId: "p1",
			messages: [{ id: "m", role: "assistant", content: "hello", timestamp: "2026-10-01T00:00:00Z" }],
			createdAt: "2026-10-01T00:00:00Z",
			updatedAt: "2026-10-01T00:00:00Z",
		});
		expect(manager.listSessions(project)[0].title).toBe("Imported Conversation");
	});

	it("drops an empty old session", () => {
		writeOld({ id: "session-old", messages: [] });
		expect(manager.listSessions(project)).toEqual([]);
		expect(existsSync(path.join(insightsDir(), "session.json"))).toBe(false);
	});

	it("leaves a broken or unsafe old file without failing", () => {
		writeOld({ id: "../escape", messages: [{ role: "user", content: "x" }] });
		expect(manager.listSessions(project)).toEqual([]);
		expect(existsSync(path.join(project, ".workpilot", "escape.json"))).toBe(false);
	});
});

describe("listing sessions", () => {
	it("lists the most recent first, titles missing ones, and skips broken files", () => {
		writeSession({ id: "session-a", title: "Old", updatedAt: "2026-11-01T10:00:00Z" });
		writeSession({
			id: "session-b",
			title: "",
			updatedAt: "2026-11-03T10:00:00Z",
			messages: [{ role: "user", content: "a".repeat(60) } as never],
		});
		writeSession({
			id: "session-c",
			title: "",
			updatedAt: "2026-11-02T10:00:00Z",
			messages: [{ role: "assistant", content: "hello" } as never],
		});
		writeSession({ id: "session-d", title: "", updatedAt: "2026-10-01T10:00:00Z" });
		writeFileSync(path.join(sessionsDir(), "session-e.json"), "{");
		writeFileSync(path.join(sessionsDir(), "notes.txt"), "x");

		expect(manager.listSessions(project).map((s) => [s.id, s.title, s.messageCount])).toEqual([
			["session-b", `${"a".repeat(50)}...`, 1],
			["session-c", "Untitled Conversation", 1],
			["session-a", "Old", 0],
			["session-d", "New Conversation", 0],
		]);
	});

	it("answers an empty list when the folder cannot be listed", () => {
		mkdirSync(path.join(insightsDir()), { recursive: true });
		writeFileSync(sessionsDir(), "not a folder");
		expect(manager.listSessions(project)).toEqual([]);
	});
});

describe("creating, switching, renaming and deleting", () => {
	it("creates a session, makes it current and switches between sessions", () => {
		const first = manager.createNewSession("p1", project);
		expect(first).toMatchObject({ projectId: "p1", title: "New Conversation", messages: [] });
		expect(JSON.parse(readFileSync(path.join(insightsDir(), "current_session.json"), "utf-8"))).toEqual({
			currentSessionId: first.id,
		});

		const second = manager.createNewSession("p1", project);
		expect(manager.switchSession("p1", project, first.id)?.id).toBe(first.id);
		expect(manager.getCachedSession("p1")?.id).toBe(first.id);
		expect(manager.switchSession("p1", project, "session-missing")).toBeNull();
		expect(manager.getCachedSession("p1")?.id).toBe(first.id);
		expect(storage.getCurrentSessionId(project)).toBe(first.id);
		expect(second.id).not.toBe(first.id);
	});

	it("renames a session and changes its model, cached copy included", () => {
		const session = manager.createNewSession("p1", project);
		expect(manager.renameSession(project, session.id, "Payments")).toBe(true);
		expect(storage.loadSessionById(project, session.id)?.title).toBe("Payments");
		expect(manager.renameSession(project, "session-missing", "x")).toBe(false);

		const model = { model: "opus", thinkingLevel: "high" } as never;
		expect(manager.updateSessionModelConfig(project, session.id, model)).toBe(true);
		expect(storage.loadSessionById(project, session.id)?.modelConfig).toEqual(model);
		expect(manager.getCachedSession("p1")?.modelConfig).toEqual(model);
		expect(manager.updateSessionModelConfig(project, "session-missing", model)).toBe(false);
	});

	it("changes the model of a session that is not the cached one", () => {
		const other = manager.createNewSession("p1", project);
		const current = manager.createNewSession("p1", project);
		manager.updateSessionModelConfig(project, other.id, { model: "haiku" } as never);
		expect(manager.getCachedSession("p1")?.id).toBe(current.id);
		expect(manager.getCachedSession("p1")?.modelConfig).toBeUndefined();
	});

	it("moves to the most recent remaining session when the current one is deleted", () => {
		const older = manager.createNewSession("p1", project);
		const current = manager.createNewSession("p1", project);
		expect(manager.deleteSession("p1", project, current.id)).toBe(true);
		expect(manager.getCachedSession("p1")?.id).toBe(older.id);
		expect(storage.getCurrentSessionId(project)).toBe(older.id);
	});

	it("clears the pointer when the last session is deleted", () => {
		const only = manager.createNewSession("p1", project);
		manager.deleteSession("p1", project, only.id);
		expect(storage.getCurrentSessionId(project)).toBeNull();
		expect(manager.getCachedSession("p1")).toBeNull();
		// Clearing twice is harmless.
		storage.clearCurrentSessionId(project);
	});

	it("keeps the current session when another one is deleted", () => {
		const other = manager.createNewSession("p1", project);
		const current = manager.createNewSession("p1", project);
		manager.deleteSession("p1", project, other.id);
		expect(manager.getCachedSession("p1")?.id).toBe(current.id);
	});

	it("refuses to delete a missing session or a name that is not an id", () => {
		expect(manager.deleteSession("p1", project, "session-missing")).toBe(false);
		expect(manager.deleteSession("p1", project, "../current_session")).toBe(false);
	});

	it("answers false when the session file cannot be removed", () => {
		mkdirSync(path.join(sessionsDir(), "session-dir.json"), { recursive: true });
		expect(storage.deleteSession(project, "session-dir")).toBe(false);
	});

	it("starts a new session on clear, and saves a session to disk and cache", () => {
		const before = manager.createNewSession("p1", project);
		manager.clearSession("p1", project);
		const after = manager.getCachedSession("p1");
		expect(after?.id).not.toBe(before.id);

		const edited = { ...(after as InsightsSession), title: "Edited" };
		manager.saveSession(project, edited);
		expect(manager.getCachedSession("p1")?.title).toBe("Edited");
		expect(storage.loadSessionById(project, edited.id)?.title).toBe("Edited");
	});

	it("never builds a path from a session id that is not one", () => {
		expect(() => paths.getSessionPath(project, "../x")).toThrow("Invalid session id");
		expect(storage.loadSessionById(project, "../x")).toBeNull();
	});
});

describe("generateTitle", () => {
	it("keeps a short message whole and cuts a long one at 50 characters", () => {
		expect(storage.generateTitle("  Fix\nthe login  ")).toBe("Fix the login");
		expect(storage.generateTitle("b".repeat(51))).toBe(`${"b".repeat(50)}...`);
	});
});
