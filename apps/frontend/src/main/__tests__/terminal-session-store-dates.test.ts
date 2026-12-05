/**
 * The terminal sessions kept per day: older days read back by date, cleared,
 * dropped after ten days, and the store file repaired or rewritten when the
 * disk refuses it.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSession } from "../terminal-session-store";

const h = vi.hoisted(() => ({ userData: "" }));

vi.mock("electron", () => ({
	app: { getPath: () => h.userData },
}));

let root: string;
let sessionsDir: string;
let storePath: string;
let backupPath: string;
let tempPath: string;
let project: string;

const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().split("T")[0];

function session(id: string, extra: Partial<TerminalSession> = {}): TerminalSession {
	return {
		id,
		title: id,
		cwd: project,
		projectPath: project,
		isClaudeMode: false,
		outputBuffer: "",
		createdAt: "2026-11-01T00:00:00.000Z",
		lastActiveAt: "2026-11-01T00:00:00.000Z",
		...extra,
	};
}

function writeStore(sessionsByDate: Record<string, Record<string, TerminalSession[]>>, version = 2): void {
	writeFileSync(storePath, JSON.stringify({ version, sessionsByDate }), "utf-8");
}

const onDisk = () => JSON.parse(readFileSync(storePath, "utf-8"));

async function load() {
	vi.resetModules();
	return import("../terminal-session-store");
}

beforeEach(() => {
	root = mkdtempSync(path.join(os.tmpdir(), "terminal-dates-"));
	h.userData = path.join(root, "userData");
	sessionsDir = path.join(h.userData, "sessions");
	storePath = path.join(sessionsDir, "terminals.json");
	backupPath = `${storePath}.backup`;
	tempPath = `${storePath}.tmp`;
	project = path.join(root, "project");
	mkdirSync(sessionsDir, { recursive: true });
	mkdirSync(project);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe("older days", () => {
	it("list each day with sessions, labelled today, yesterday or by date, for one project or all", async () => {
		const other = path.join(root, "other");
		writeStore({
			[day(0)]: { [project]: [session("a")] },
			[day(-1)]: { [project]: [session("b"), session("c")], [other]: [session("d")] },
			[day(-3)]: { [other]: [session("e")] },
			[day(-4)]: { [other]: [] },
		});
		const { TerminalSessionStore } = await load();
		const store = new TerminalSessionStore();

		const all = store.getAvailableDates();
		expect(all.map(({ date, sessionCount, projectCount }) => [date, sessionCount, projectCount])).toEqual([
			[day(0), 1, 1],
			[day(-1), 3, 2],
			[day(-3), 1, 1],
		]);
		expect(all[0].label).toBe("Today");
		expect(all[1].label).toBe("Yesterday");
		expect(all[2].label).toMatch(/^[A-Z][a-z]{2} \d{1,2}$/);

		expect(store.getAvailableDates(project).map((d) => [d.date, d.sessionCount])).toEqual([
			[day(0), 1],
			[day(-1), 2],
		]);
	});

	it("read one day's sessions, dropping the worktree of a folder that is gone", async () => {
		const worktree = path.join(root, "wt");
		mkdirSync(worktree);
		const kept = { terminalId: "a", name: "kept", worktreePath: worktree, branchName: "b", baseBranch: "develop", hasGitBranch: true, createdAt: "x" };
		const gone = { ...kept, name: "gone", worktreePath: path.join(root, "gone") };
		writeStore({
			[day(-2)]: {
				[project]: [
					session("a", { worktreeConfig: kept }),
					session("b", { worktreeConfig: gone }),
					session("c"),
				],
			},
		});
		const { TerminalSessionStore } = await load();
		const store = new TerminalSessionStore();

		const read = store.getSessionsForDate(day(-2), project);
		expect(read.map((s) => [s.id, s.worktreeConfig?.name])).toEqual([
			["a", "kept"],
			["b", undefined],
			["c", undefined],
		]);
		expect(store.getSessionsForDate(day(-2), path.join(root, "nowhere"))).toEqual([]);
		expect(store.getSessionsForDate(day(-5), project)).toEqual([]);
		expect(Object.keys(store.getAllSessionsForDate(day(-2)))).toEqual([project]);
		expect(store.getAllSessionsForDate(day(-5))).toEqual({});
	});

	it("clear one project of a day, or the whole day, and save it", async () => {
		const other = path.join(root, "other");
		writeStore({
			[day(-1)]: { [project]: [session("a")], [other]: [session("b")] },
			[day(-2)]: { [project]: [session("c")] },
		});
		const { TerminalSessionStore } = await load();
		const store = new TerminalSessionStore();

		store.clearSessionsForDate(day(-1), project);
		expect(Object.keys(onDisk().sessionsByDate[day(-1)])).toEqual([other]);

		store.clearSessionsForDate(day(-6), project);
		expect(onDisk().sessionsByDate[day(-6)]).toBeUndefined();

		store.clearSessionsForDate(day(-2));
		expect(Object.keys(onDisk().sessionsByDate)).not.toContain(day(-2));
	});

	it("move a project's last day to today when it has nothing today", async () => {
		const other = path.join(root, "other");
		writeStore({
			[day(-3)]: { [project]: [session("old")] },
			[day(-1)]: { [project]: [session("a"), session("b")], [other]: [session("c")] },
		});
		const { TerminalSessionStore } = await load();
		const store = new TerminalSessionStore();
		expect(store.getSessions(project).map((s) => s.id)).toEqual(["a", "b"]);
		let saved = onDisk().sessionsByDate;
		expect(saved[day(0)][project].map((s: TerminalSession) => s.id)).toEqual(["a", "b"]);
		expect(Object.keys(saved[day(-1)])).toEqual([other]);

		expect(store.getSessions(other).map((s) => s.id)).toEqual(["c"]);
		saved = onDisk().sessionsByDate;
		expect(saved[day(-1)]).toBeUndefined();
		expect(saved[day(-3)][project][0].id).toBe("old");
		expect(store.getSessions(path.join(root, "nowhere"))).toEqual([]);
	});

	it("drop the days older than ten days when the store opens", async () => {
		writeStore({
			[day(-30)]: { [project]: [session("old")] },
			[day(-12)]: { [project]: [session("older")] },
			[day(-2)]: { [project]: [session("recent")] },
		});
		const { TerminalSessionStore } = await load();
		new TerminalSessionStore();
		expect(Object.keys(onDisk().sessionsByDate)).toEqual([day(-2)]);
	});
});

describe("a terminal running Claude", () => {
	it("keeps the Claude session id of a known terminal, and ignores the others", async () => {
		const { TerminalSessionStore } = await load();
		const store = new TerminalSessionStore();
		store.updateClaudeSessionId(project, "t1", "claude-1");
		expect(existsSync(storePath)).toBe(false);

		store.saveSession(session("t1"));
		store.updateClaudeSessionId(project, "t2", "claude-2");
		store.updateClaudeSessionId(project, "t1", "claude-1");
		const [saved] = onDisk().sessionsByDate[day(0)][project];
		expect(saved).toMatchObject({ id: "t1", claudeSessionId: "claude-1", isClaudeMode: true });
	});

	it("ignores output and tab order for a project with no terminal today", async () => {
		const { TerminalSessionStore } = await load();
		const store = new TerminalSessionStore();
		store.updateOutputBuffer(project, "t1", "hello");
		store.updateDisplayOrders(project, [{ terminalId: "t1", displayOrder: 2 }]);
		expect(store.getSession(project, "t1")).toBeUndefined();
		expect(existsSync(storePath)).toBe(false);
	});

	it("writes the output kept in memory when everything pending is saved", async () => {
		const { TerminalSessionStore } = await load();
		const store = new TerminalSessionStore();
		store.saveSession(session("t1"));
		store.updateOutputBuffer(project, "t1", "hello");
		expect(onDisk().sessionsByDate[day(0)][project][0].outputBuffer).toBe("");
		store.saveAllPending();
		expect(onDisk().sessionsByDate[day(0)][project][0].outputBuffer).toBe("hello");
	});
});

describe("the store file", () => {
	it("is one store for the whole app", async () => {
		const { getTerminalSessionStore } = await load();
		expect(getTerminalSessionStore()).toBe(getTerminalSessionStore());
	});

	it("starts empty when written by another version", async () => {
		writeStore({ [day(0)]: { [project]: [session("a")] } }, 7);
		const { TerminalSessionStore } = await load();
		expect(new TerminalSessionStore().getSessions(project)).toEqual([]);
	});

	it("still reads the backup when the main file cannot be rewritten from it", async () => {
		mkdirSync(storePath);
		writeFileSync(backupPath, JSON.stringify({ version: 2, sessionsByDate: { [day(0)]: { [project]: [session("a")] } } }));
		const { TerminalSessionStore } = await load();
		expect(new TerminalSessionStore().getSessions(project).map((s) => s.id)).toEqual(["a"]);
		expect(console.error).toHaveBeenCalledWith("[TerminalSessionStore] Failed to restore main file:", expect.anything());
	});

	it("replaces a damaged main file without backing it up", async () => {
		writeFileSync(storePath, "{ not json");
		const { TerminalSessionStore } = await load();
		const store = new TerminalSessionStore();
		store.saveSession(session("a"));
		expect(onDisk().sessionsByDate[day(0)][project][0].id).toBe("a");
		expect(existsSync(backupPath)).toBe(false);
	});

	it("is left as it was when the save cannot write, synchronously or not", async () => {
		const { TerminalSessionStore } = await load();
		const store = new TerminalSessionStore();
		mkdirSync(tempPath);
		store.saveSession(session("a"));
		expect(existsSync(storePath)).toBe(false);

		await store.saveSessionAsync(session("b"));
		await store.saveSessionAsync(session("c"));
		expect(console.error).not.toHaveBeenCalledWith(expect.stringContaining("consecutive save failures"));
		await store.saveSessionAsync(session("d"));
		expect(console.error).toHaveBeenCalledWith(expect.stringContaining("3 consecutive save failures"));
		expect(existsSync(storePath)).toBe(false);

		rmSync(tempPath, { recursive: true });
		await store.saveSessionAsync(session("e"));
		expect(onDisk().sessionsByDate[day(0)][project].map((s: TerminalSession) => s.id)).toEqual(["a", "b", "c", "d", "e"]);
	});

	it("keeps the previous file as the backup on each asynchronous save", async () => {
		const { TerminalSessionStore } = await load();
		const store = new TerminalSessionStore();
		await store.saveSessionAsync(session("a"));
		await store.saveSessionAsync(session("b"));
		await store.saveSessionAsync(session("c"));
		const backup = JSON.parse(readFileSync(backupPath, "utf-8"));
		expect(backup.sessionsByDate[day(0)][project].map((s: TerminalSession) => s.id)).toEqual(["a", "b"]);
		expect(onDisk().sessionsByDate[day(0)][project]).toHaveLength(3);
	});

	it("replaces a damaged main file on an asynchronous save too", async () => {
		const { TerminalSessionStore } = await load();
		const store = new TerminalSessionStore();
		store.saveSession(session("a"));
		writeFileSync(storePath, "{ not json");
		await store.saveSessionAsync(session("b"));
		expect(onDisk().sessionsByDate[day(0)][project].map((s: TerminalSession) => s.id)).toEqual(["a", "b"]);
		expect(console.warn).toHaveBeenCalledWith("[TerminalSessionStore] Current file corrupted, not backing up");
	});
});
