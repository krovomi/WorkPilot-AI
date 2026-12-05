// @vitest-environment node
/**
 * Terminal sessions: which Claude session a terminal gets (read from a real
 * ~/.claude/projects folder), the claims that stop two terminals taking the
 * same one, and what reaches the session store.
 */
import { mkdirSync, mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";
import type { TerminalProcess } from "../types";

const h = vi.hoisted(() => ({
	home: "",
	send: vi.fn(),
	store: {
		saveSession: vi.fn(),
		saveSessionAsync: vi.fn(async (_s: unknown) => undefined),
		removeSession: vi.fn(),
		updateClaudeSessionId: vi.fn(),
		getSessions: vi.fn(() => [{ id: "s" }]),
		getAvailableDates: vi.fn(() => [{ date: "2026-11-29" }]),
		getSessionsForDate: vi.fn(() => [{ id: "d" }]),
		updateDisplayOrders: vi.fn(),
	},
}));

vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, homedir: () => h.home };
});
vi.mock("../../ipc-handlers/utils", () => ({ safeSendToRenderer: h.send }));
vi.mock("../../terminal-session-store", () => ({
	getTerminalSessionStore: () => h.store,
}));

import {
	captureClaudeSessionId,
	claimSessionId,
	findClaudeSessionAfter,
	findMostRecentClaudeSession,
	getAvailableSessionDates,
	getClaimedSessionIds,
	getSavedSessions,
	getSessionsForDate,
	persistAllSessions,
	persistAllSessionsAsync,
	persistSession,
	persistSessionAsync,
	releaseSessionId,
	removePersistedSession,
	updateClaudeSessionId,
	updateDisplayOrders,
} from "../session-handler";

const PROJECT = "/work/my-app";

function projectDir(): string {
	return path.join(h.home, ".claude", "projects", "-work-my-app");
}

/** A Claude session file last modified at `mtimeMs`. */
function session(id: string, mtimeMs: number): void {
	mkdirSync(projectDir(), { recursive: true });
	const file = path.join(projectDir(), `${id}.jsonl`);
	writeFileSync(file, "{}\n", "utf-8");
	utimesSync(file, mtimeMs / 1000, mtimeMs / 1000);
}

function terminal(overrides: Partial<TerminalProcess> = {}): TerminalProcess {
	return {
		id: "t1",
		pty: {} as TerminalProcess["pty"],
		outputBuffer: "out",
		isClaudeMode: true,
		title: "Claude",
		cwd: PROJECT,
		projectPath: PROJECT,
		...overrides,
	};
}

beforeEach(() => {
	h.home = mkdtempSync(path.join(tmpdir(), "session-handler-"));
	vi.clearAllMocks();
	for (const t of ["t1", "t2", "t3"]) releaseSessionId(t);
});

afterEach(() => {
	vi.useRealTimers();
	rmSync(h.home, { recursive: true, force: true });
});

describe("session claims", () => {
	it("lets one terminal claim a session, refuses another, and releases on demand", () => {
		expect(claimSessionId("abc", "t1")).toBe(true);
		expect(claimSessionId("abc", "t1")).toBe(true);
		expect(claimSessionId("abc", "t2")).toBe(false);
		expect(claimSessionId("def", "t1")).toBe(true);
		expect([...getClaimedSessionIds()].sort()).toEqual(["abc", "def"]);
		releaseSessionId("t2");
		expect(getClaimedSessionIds().size).toBe(2);
		releaseSessionId("t1");
		expect(getClaimedSessionIds().size).toBe(0);
		expect(claimSessionId("abc", "t2")).toBe(true);
	});
});

describe("finding Claude sessions on disk", () => {
	it("returns null for a project Claude never ran in", () => {
		expect(findMostRecentClaudeSession(PROJECT)).toBeNull();
		expect(findClaudeSessionAfter(PROJECT, 0)).toBeNull();
	});

	it("returns null when the folder holds no session file", () => {
		mkdirSync(projectDir(), { recursive: true });
		writeFileSync(path.join(projectDir(), "notes.txt"), "x", "utf-8");
		expect(findMostRecentClaudeSession(PROJECT)).toBeNull();
	});

	it("picks the most recently modified session", () => {
		const now = Date.now();
		session("old", now - 60_000);
		session("new", now - 1_000);
		session("middle", now - 30_000);
		expect(findMostRecentClaudeSession(PROJECT)).toBe("new");
	});

	it("only considers sessions after the start time that no one claimed", () => {
		const start = Date.now() - 10_000;
		session("before", start - 5_000);
		session("taken", start + 3_000);
		session("free", start + 2_000);
		expect(findClaudeSessionAfter(PROJECT, start)).toBe("taken");
		expect(findClaudeSessionAfter(PROJECT, start, new Set(["taken"]))).toBe("free");
		expect(
			findClaudeSessionAfter(PROJECT, start, new Set(["taken", "free"])),
		).toBeNull();
	});

	it("treats an unreadable project folder as no session", () => {
		// A file where the folder should be: readdir fails.
		mkdirSync(path.dirname(projectDir()), { recursive: true });
		writeFileSync(projectDir(), "not a folder", "utf-8");
		expect(findMostRecentClaudeSession(PROJECT)).toBeNull();
		expect(findClaudeSessionAfter(PROJECT, 0)).toBeNull();
	});

	it("maps Windows separators the way Claude names its folders", () => {
		mkdirSync(path.join(h.home, ".claude", "projects", "C--work-app"), {
			recursive: true,
		});
		writeFileSync(
			path.join(h.home, ".claude", "projects", "C--work-app", "win.jsonl"),
			"{}",
			"utf-8",
		);
		expect(findMostRecentClaudeSession("C:\\work\\app")).toBe("win");
	});

	it("dashes every character that is not a letter or a digit, as Claude does", () => {
		const dir = path.join(h.home, ".claude", "projects", "-work-my-app-v2-0");
		mkdirSync(dir, { recursive: true });
		writeFileSync(path.join(dir, "dots.jsonl"), "{}", "utf-8");
		expect(findMostRecentClaudeSession("/work/my_app.v2.0")).toBe("dots");
	});
});

describe("persisting sessions", () => {
	it("saves a project terminal with its state", () => {
		const t = terminal({ claudeSessionId: "sess", worktreeConfig: undefined });
		persistSession(t);
		expect(h.store.saveSession).toHaveBeenCalledWith(
			expect.objectContaining({
				id: "t1",
				title: "Claude",
				cwd: PROJECT,
				projectPath: PROJECT,
				isClaudeMode: true,
				claudeSessionId: "sess",
				outputBuffer: "out",
			}),
		);
	});

	it("skips terminals that belong to no project", async () => {
		const loose = terminal({ projectPath: undefined });
		persistSession(loose);
		persistSessionAsync(loose);
		removePersistedSession(loose);
		persistAllSessions(new Map([["t1", loose]]));
		await persistAllSessionsAsync(new Map([["t1", loose]]));
		expect(h.store.saveSession).not.toHaveBeenCalled();
		expect(h.store.saveSessionAsync).not.toHaveBeenCalled();
		expect(h.store.removeSession).not.toHaveBeenCalled();
	});

	it("saves in the background and survives a failed write", async () => {
		h.store.saveSessionAsync.mockRejectedValueOnce(new Error("disk full"));
		expect(() => persistSessionAsync(terminal())).not.toThrow();
		await new Promise((r) => setImmediate(r));
		expect(h.store.saveSessionAsync).toHaveBeenCalledTimes(1);
	});

	it("saves every project terminal, sync and async", async () => {
		const terminals = new Map([
			["t1", terminal()],
			["t2", terminal({ id: "t2" })],
			["t3", terminal({ id: "t3", projectPath: undefined })],
		]);
		persistAllSessions(terminals);
		expect(h.store.saveSession).toHaveBeenCalledTimes(2);
		await persistAllSessionsAsync(terminals);
		expect(h.store.saveSessionAsync).toHaveBeenCalledTimes(2);
	});

	it("passes reads and updates through to the store", () => {
		removePersistedSession(terminal());
		expect(h.store.removeSession).toHaveBeenCalledWith(PROJECT, "t1");
		updateClaudeSessionId(PROJECT, "t1", "s1");
		expect(h.store.updateClaudeSessionId).toHaveBeenCalledWith(PROJECT, "t1", "s1");
		expect(getSavedSessions(PROJECT)).toEqual([{ id: "s" }]);
		expect(getAvailableSessionDates(PROJECT)).toEqual([{ date: "2026-11-29" }]);
		expect(getSessionsForDate("2026-11-29", PROJECT)).toEqual([{ id: "d" }]);
		const orders = [{ terminalId: "t1", displayOrder: 2 }];
		updateDisplayOrders(PROJECT, orders);
		expect(h.store.updateDisplayOrders).toHaveBeenCalledWith(PROJECT, orders);
	});
});

describe("captureClaudeSessionId", () => {
	it("claims the new session after the first wait and tells the window", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		const start = Date.now() - 1_000;
		session("fresh", Date.now());
		const t = terminal();
		const getWindow = () => null;
		captureClaudeSessionId("t1", PROJECT, start, new Map([["t1", t]]), getWindow);
		expect(t.claudeSessionId).toBeUndefined();
		await vi.advanceTimersByTimeAsync(2_000);
		expect(t.claudeSessionId).toBe("fresh");
		expect(getClaimedSessionIds().has("fresh")).toBe(true);
		expect(h.store.updateClaudeSessionId).toHaveBeenCalledWith(PROJECT, "t1", "fresh");
		expect(h.send).toHaveBeenCalledWith(
			getWindow,
			IPC_CHANNELS.TERMINAL_CLAUDE_SESSION,
			"t1",
			"fresh",
		);
	});

	it("keeps polling once a second, then gives up after 10 tries", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		const t = terminal({ projectPath: undefined });
		captureClaudeSessionId("t1", PROJECT, Date.now(), new Map([["t1", t]]), () => null);
		await vi.advanceTimersByTimeAsync(2_000 + 4_000);
		session("late", Date.now() + 60_000);
		await vi.advanceTimersByTimeAsync(1_000);
		expect(t.claudeSessionId).toBe("late");
		// No project: nothing is written to the store.
		expect(h.store.updateClaudeSessionId).not.toHaveBeenCalled();

		const other = terminal({ id: "t2" });
		captureClaudeSessionId("t2", "/elsewhere", Date.now(), new Map([["t2", other]]), () => null);
		await vi.advanceTimersByTimeAsync(2_000 + 20_000);
		expect(other.claudeSessionId).toBeUndefined();
		expect(vi.getTimerCount()).toBe(0);
	});

	it("never takes a session claimed meanwhile by another terminal", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		const start = Date.now() - 1_000;
		session("shared", Date.now());
		const t = terminal();
		captureClaudeSessionId("t1", PROJECT, start, new Map([["t1", t]]), () => null);
		await vi.advanceTimersByTimeAsync(2_000);
		const second = terminal({ id: "t2" });
		captureClaudeSessionId("t2", PROJECT, start, new Map([["t2", second]]), () => null);
		await vi.advanceTimersByTimeAsync(2_000 + 12_000);
		expect(t.claudeSessionId).toBe("shared");
		expect(second.claudeSessionId).toBeUndefined();
	});

	it("stops when the terminal left Claude, closed, or already has a session", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		session("any", Date.now() + 60_000);
		const shell = terminal({ isClaudeMode: false });
		const known = terminal({ id: "t2", claudeSessionId: "kept" });
		captureClaudeSessionId("t1", PROJECT, 0, new Map([["t1", shell]]), () => null);
		captureClaudeSessionId("t2", PROJECT, 0, new Map([["t2", known]]), () => null);
		captureClaudeSessionId("t3", PROJECT, 0, new Map(), () => null);
		await vi.advanceTimersByTimeAsync(2_000);
		expect(shell.claudeSessionId).toBeUndefined();
		expect(known.claudeSessionId).toBe("kept");
		expect(h.send).not.toHaveBeenCalled();
		expect(vi.getTimerCount()).toBe(0);
	});
});
