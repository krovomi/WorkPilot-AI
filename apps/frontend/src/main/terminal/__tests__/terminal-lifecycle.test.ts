// @vitest-environment node
/**
 * Creating, restoring and destroying terminals: the environment a shell
 * receives, the folder it opens in when the saved one is gone, and the
 * shutdown that waits for every PTY.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";
import type { TerminalSession } from "../../terminal-session-store";
import type { TerminalProcess } from "../types";

const h = vi.hoisted(() => ({
	windows: false,
	profileEnv: {} as Record<string, string>,
	claudeCodeEnv: {} as Record<string, string>,
	spawn: vi.fn(),
	setupHandlers: vi.fn(),
	kill: vi.fn(),
	setShuttingDown: vi.fn(),
	send: vi.fn(),
	saved: [] as TerminalSession[],
	byDate: [] as TerminalSession[],
	session: {
		persistSessionAsync: vi.fn(),
		persistAllSessionsAsync: vi.fn(async () => undefined),
		removePersistedSession: vi.fn(),
		releaseSessionId: vi.fn(),
	},
}));

vi.mock("../pty-manager", () => ({
	getActiveProfileEnv: () => h.profileEnv,
	spawnPtyProcess: h.spawn,
	setupPtyHandlers: h.setupHandlers,
	killPty: h.kill,
	setShuttingDown: h.setShuttingDown,
}));
vi.mock("../session-handler", () => ({
	...h.session,
	getSavedSessions: () => h.saved,
	getSessionsForDate: () => h.byDate,
}));
vi.mock("../../claude-code-settings", () => ({
	getClaudeCodeEnv: () => h.claudeCodeEnv,
}));
vi.mock("../../ipc-handlers/utils", () => ({ safeSendToRenderer: h.send }));
vi.mock("../../platform", () => ({ isWindows: () => h.windows }));

import {
	createTerminal,
	destroyAllTerminals,
	destroyTerminal,
	restoreSessionsFromDate,
	restoreTerminal,
} from "../terminal-lifecycle";

let root: string;
const getWindow = () => null;
const noData = vi.fn();

function spawnedWith() {
	const [cwd, cols, rows, env] = h.spawn.mock.calls.at(-1) as [
		string,
		number,
		number,
		Record<string, string>,
	];
	return { cwd, cols, rows, env };
}

function savedSession(overrides: Partial<TerminalSession> = {}): TerminalSession {
	return {
		id: "s1",
		title: "Build",
		cwd: root,
		projectPath: root,
		isClaudeMode: false,
		outputBuffer: "previous output",
		createdAt: "2026-11-29T10:00:00Z",
		lastActiveAt: "2026-11-29T10:00:00Z",
		...overrides,
	} as TerminalSession;
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "terminal-lifecycle-"));
	vi.clearAllMocks();
	h.windows = false;
	h.profileEnv = {};
	h.claudeCodeEnv = {};
	h.saved = [];
	h.byDate = [];
	h.spawn.mockImplementation(() => ({ pty: { pid: 42 }, shellType: undefined }));
	h.kill.mockImplementation((_t: unknown, wait?: boolean) =>
		wait ? Promise.resolve() : undefined,
	);
});

afterEach(() => {
	vi.useRealTimers();
	rmSync(root, { recursive: true, force: true });
});

describe("createTerminal", () => {
	it("returns success for an id that already runs, without a second shell", async () => {
		const terminals = new Map([["t1", {} as TerminalProcess]]);
		const result = await createTerminal({ id: "t1" }, terminals, getWindow, noData);
		expect(result).toEqual({ success: true });
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("starts a shell in the folder with settings < profile < custom environment", async () => {
		h.claudeCodeEnv = { A: "settings", B: "settings" };
		h.profileEnv = { B: "profile", CLAUDE_CODE_OAUTH_TOKEN: "tok" };
		const terminals = new Map<string, TerminalProcess>();
		const result = await createTerminal(
			{ id: "t1", cwd: root, cols: 120, rows: 40, projectPath: root, env: { C: "custom" } },
			terminals,
			getWindow,
			noData,
		);
		expect(result.success).toBe(true);
		const { cwd, cols, rows, env } = spawnedWith();
		expect({ cwd, cols, rows }).toEqual({ cwd: root, cols: 120, rows: 40 });
		expect(env).toEqual({
			A: "settings",
			B: "profile",
			CLAUDE_CODE_OAUTH_TOKEN: "tok",
			C: "custom",
		});
		const t = terminals.get("t1");
		expect(t).toMatchObject({ cwd: root, projectPath: root, title: "Terminal 1" });
		expect(h.session.persistSessionAsync).toHaveBeenCalledWith(t);
	});

	it("gives an auth terminal the profile folder but never the old token", async () => {
		h.profileEnv = { CLAUDE_CONFIG_DIR: "/profiles/work", CLAUDE_CODE_OAUTH_TOKEN: "old" };
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		await createTerminal({ id: "auth", skipOAuthToken: true }, new Map(), getWindow, noData);
		expect(spawnedWith().env).toEqual({ CLAUDE_CONFIG_DIR: "/profiles/work" });
		expect(JSON.stringify(warn.mock.calls)).toContain("/profiles/work/.credentials.json");

		h.profileEnv = { CLAUDE_CODE_OAUTH_TOKEN: "old" };
		await createTerminal({ id: "auth2", skipOAuthToken: true }, new Map(), getWindow, noData);
		expect(spawnedWith().env).toEqual({});
		expect(JSON.stringify(warn.mock.calls)).toContain("(default)");
		warn.mockRestore();
	});

	it("opens in the project when the folder is gone, then in the home folder", async () => {
		const missing = path.join(root, "removed-worktree");
		const terminals = new Map<string, TerminalProcess>();
		await createTerminal({ id: "a", cwd: missing, projectPath: root }, terminals, getWindow, noData);
		expect(spawnedWith().cwd).toBe(root);
		await createTerminal(
			{ id: "b", cwd: missing, projectPath: path.join(root, "gone") },
			terminals,
			getWindow,
			noData,
		);
		expect(spawnedWith().cwd).toBe(homedir());
		await createTerminal({ id: "c" }, terminals, getWindow, noData);
		expect(spawnedWith().cwd).toBe(homedir());
		expect(terminals.get("c")?.title).toBe("Terminal 3");
		// No project: nothing persisted.
		expect(h.session.persistSessionAsync).toHaveBeenCalledTimes(2);
	});

	it("wires output to the data handler and keeps the session on exit", async () => {
		const terminals = new Map<string, TerminalProcess>();
		const onData = vi.fn();
		await createTerminal({ id: "t1", cwd: root }, terminals, getWindow, onData);
		const [t, , , dataCb, exitCb] = h.setupHandlers.mock.calls[0];
		dataCb(t, "hello");
		expect(onData).toHaveBeenCalledWith(t, "hello");
		exitCb(t);
		expect(h.session.removePersistedSession).not.toHaveBeenCalled();
	});

	it("reports a shell that cannot start", async () => {
		h.spawn.mockImplementationOnce(() => {
			throw new Error("posix_spawnp failed");
		});
		h.spawn.mockImplementationOnce(() => {
			throw "odd";
		});
		const terminals = new Map<string, TerminalProcess>();
		expect(await createTerminal({ id: "x" }, terminals, getWindow, noData)).toEqual({
			success: false,
			error: "posix_spawnp failed",
		});
		expect(await createTerminal({ id: "y" }, terminals, getWindow, noData)).toEqual({
			success: false,
			error: "Failed to create terminal",
		});
		expect(terminals.size).toBe(0);
	});
});

describe("restoreTerminal", () => {
	const options = { resumeClaudeSession: true, captureSessionId: vi.fn() };

	it("restores title and worktree, and marks a stored Claude session for a deferred resume", async () => {
		const worktreeConfig = { name: "feat", path: root } as never;
		h.saved = [
			savedSession({ isClaudeMode: true, claudeSessionId: "stored", worktreeConfig }),
		];
		const terminals = new Map<string, TerminalProcess>();
		const result = await restoreTerminal(
			savedSession({ isClaudeMode: false }),
			terminals,
			getWindow,
			noData,
			options,
		);
		expect(result).toEqual({ success: true, outputBuffer: "previous output" });
		const t = terminals.get("s1");
		expect(t).toMatchObject({
			title: "Build",
			worktreeConfig,
			isClaudeMode: true,
			claudeSessionId: "stored",
			pendingClaudeResume: true,
		});
		const channels = h.send.mock.calls.map((c) => c[1]);
		expect(channels).toEqual([
			IPC_CHANNELS.TERMINAL_TITLE_CHANGE,
			IPC_CHANNELS.TERMINAL_WORKTREE_CONFIG_CHANGE,
			IPC_CHANNELS.TERMINAL_PENDING_RESUME,
		]);
		expect(h.send.mock.calls[2].slice(2)).toEqual(["s1", "stored"]);
	});

	it("uses the passed session when nothing is stored, and does not resume when asked not to", async () => {
		const terminals = new Map<string, TerminalProcess>();
		await restoreTerminal(
			savedSession({ isClaudeMode: true, claudeSessionId: "passed" }),
			terminals,
			getWindow,
			noData,
			{ ...options, resumeClaudeSession: false },
		);
		expect(terminals.get("s1")?.pendingClaudeResume).toBeUndefined();
		expect(h.send.mock.calls.map((c) => c[1])).not.toContain(
			IPC_CHANNELS.TERMINAL_PENDING_RESUME,
		);
	});

	it("drops the worktree label when the worktree folder was deleted", async () => {
		const gone = path.join(root, "wt");
		const session = savedSession({
			cwd: gone,
			worktreeConfig: { name: "wt", path: gone } as never,
		});
		const terminals = new Map<string, TerminalProcess>();
		await restoreTerminal(session, terminals, getWindow, noData, options);
		const t = terminals.get("s1");
		expect(t?.cwd).toBe(root);
		expect(t?.worktreeConfig).toBeUndefined();
		expect(h.send.mock.calls[1].slice(2)).toEqual(["s1", undefined]);
	});

	it("opens in the home folder when the project itself is gone", async () => {
		const gone = path.join(root, "gone");
		const terminals = new Map<string, TerminalProcess>();
		await restoreTerminal(
			savedSession({ cwd: gone, projectPath: gone, outputBuffer: undefined as never }),
			terminals,
			getWindow,
			noData,
			options,
		);
		expect(spawnedWith().cwd).toBe(homedir());
	});

	it("passes a creation failure through", async () => {
		h.spawn.mockImplementationOnce(() => {
			throw new Error("no pty");
		});
		const result = await restoreTerminal(savedSession(), new Map(), getWindow, noData, options);
		expect(result).toEqual({ success: false, error: "no pty" });
	});

	it("fails when the terminal vanished right after creation", async () => {
		const terminals = new Map<string, TerminalProcess>();
		h.setupHandlers.mockImplementationOnce((t: TerminalProcess, map: Map<string, TerminalProcess>) =>
			map.delete(t.id),
		);
		const result = await restoreTerminal(savedSession(), terminals, getWindow, noData, options);
		expect(result).toEqual({ success: false, error: "Terminal not found after creation" });
	});

	it("restores every session of a day and counts failures", async () => {
		h.byDate = [savedSession({ id: "a" }), savedSession({ id: "b" })];
		h.spawn
			.mockImplementationOnce(() => ({ pty: { pid: 1 } }))
			.mockImplementationOnce(() => {
				throw new Error("busy");
			});
		const result = await restoreSessionsFromDate(
			"2026-11-29",
			root,
			new Map(),
			getWindow,
			noData,
			options,
		);
		expect(result).toEqual({
			restored: 1,
			failed: 1,
			sessions: [
				{ id: "a", success: true, error: undefined },
				{ id: "b", success: false, error: "busy" },
			],
		});
	});
});

describe("destroyTerminal", () => {
	it("refuses an unknown id", async () => {
		expect(await destroyTerminal("nope", new Map(), vi.fn())).toEqual({
			success: false,
			error: "Terminal not found",
		});
	});

	it("forgets the session and kills the shell (waiting for its exit on Windows)", async () => {
		const t = { id: "t1" } as TerminalProcess;
		const terminals = new Map([["t1", t]]);
		const cleanup = vi.fn();
		expect(await destroyTerminal("t1", terminals, cleanup)).toEqual({ success: true });
		expect(h.session.removePersistedSession).toHaveBeenCalledWith(t);
		expect(h.session.releaseSessionId).toHaveBeenCalledWith("t1");
		expect(cleanup).toHaveBeenCalledWith("t1");
		expect(terminals.size).toBe(0);
		expect(h.kill).toHaveBeenLastCalledWith(t);

		h.windows = true;
		terminals.set("t1", t);
		await destroyTerminal("t1", terminals, cleanup);
		expect(h.kill).toHaveBeenLastCalledWith(t, true);
	});

	it("reports a kill that fails", async () => {
		h.kill.mockImplementationOnce(() => {
			throw new Error("ESRCH");
		});
		h.kill.mockImplementationOnce(() => {
			throw 1;
		});
		const terminals = () => new Map([["t1", { id: "t1" } as TerminalProcess]]);
		expect(await destroyTerminal("t1", terminals(), vi.fn())).toEqual({
			success: false,
			error: "ESRCH",
		});
		expect(await destroyTerminal("t1", terminals(), vi.fn())).toEqual({
			success: false,
			error: "Failed to destroy terminal",
		});
	});
});

describe("destroyAllTerminals", () => {
	it("sets the shutdown flag, saves, stops the timer and waits for every PTY", async () => {
		const timer = setInterval(() => undefined, 60_000);
		const terminals = new Map([
			["a", { id: "a" } as TerminalProcess],
			["b", { id: "b" } as TerminalProcess],
		]);
		h.kill.mockImplementationOnce(() => Promise.reject(new Error("already dead")));
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const result = await destroyAllTerminals(terminals, timer);
		expect(result).toBeNull();
		expect(h.setShuttingDown).toHaveBeenCalledWith(true);
		expect(h.session.persistAllSessionsAsync).toHaveBeenCalled();
		expect(h.kill).toHaveBeenCalledTimes(2);
		expect(terminals.size).toBe(0);
		expect(JSON.stringify(warn.mock.calls)).toContain("Error during PTY cleanup");
		warn.mockRestore();
	});

	it("never waits more than 3 s for a PTY that does not exit", async () => {
		vi.useFakeTimers();
		h.kill.mockImplementation(() => new Promise(() => undefined));
		const terminals = new Map([["a", { id: "a" } as TerminalProcess]]);
		const pending = destroyAllTerminals(terminals, null);
		await vi.advanceTimersByTimeAsync(3_000);
		await expect(pending).resolves.toBeNull();
		expect(terminals.size).toBe(0);
	});
});
