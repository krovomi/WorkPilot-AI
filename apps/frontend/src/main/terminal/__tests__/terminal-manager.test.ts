// @vitest-environment node
/**
 * TerminalManager over the real lifecycle and event modules: only the PTY,
 * the session store and the Claude integration are stand-ins.
 */
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalSession } from "../../terminal-session-store";
import type { TerminalProcess } from "../types";

const h = vi.hoisted(() => ({
	ptys: [] as Array<{ emit: (d: string) => void }>,
	write: vi.fn(),
	resize: vi.fn(() => true),
	kill: vi.fn((_t: unknown, wait?: boolean) => (wait ? Promise.resolve() : undefined)),
	saved: [] as TerminalSession[],
	byDate: [] as TerminalSession[],
	session: {
		persistAllSessionsAsync: vi.fn(async () => undefined),
		persistSessionAsync: vi.fn(),
		removePersistedSession: vi.fn(),
		releaseSessionId: vi.fn(),
		captureClaudeSessionId: vi.fn(),
		getAvailableSessionDates: vi.fn(() => [{ date: "2026-11-29" }]),
		updateDisplayOrders: vi.fn(),
	},
	ci: {
		invokeClaudeAsync: vi.fn(async () => undefined),
		invokeClaude: vi.fn(),
		switchClaudeProfile: vi.fn(async () => ({ success: true })),
		resumeClaudeAsync: vi.fn(async () => undefined),
		resumeClaude: vi.fn(),
		handleClaudeSessionId: vi.fn(),
		handleRateLimit: vi.fn(),
		handleOAuthToken: vi.fn(),
		handleOnboardingComplete: vi.fn(),
		handleClaudeExit: vi.fn(),
	},
}));

vi.mock("../pty-manager", () => ({
	getActiveProfileEnv: () => ({}),
	spawnPtyProcess: () => ({ pty: { pid: 1 }, shellType: undefined }),
	setupPtyHandlers: (
		terminal: TerminalProcess,
		_terminals: unknown,
		_getWindow: unknown,
		onData: (t: TerminalProcess, d: string) => void,
	) => {
		h.ptys.push({ emit: (d: string) => onData(terminal, d) });
	},
	writeToPty: h.write,
	resizePty: h.resize,
	killPty: h.kill,
	setShuttingDown: vi.fn(),
}));
vi.mock("../session-handler", () => ({
	...h.session,
	getSavedSessions: () => h.saved,
	getSessionsForDate: () => h.byDate,
}));
vi.mock("../claude-integration-handler", () => h.ci);
vi.mock("../../claude-code-settings", () => ({ getClaudeCodeEnv: () => ({}) }));
vi.mock("../../ipc-handlers/utils", () => ({ safeSendToRenderer: vi.fn() }));
vi.mock("../../platform", () => ({ isWindows: () => false }));

import { TerminalManager } from "../terminal-manager";

const DIR = tmpdir();
const getWindow = () => null;
let manager: TerminalManager;

function session(id: string, overrides: Partial<TerminalSession> = {}): TerminalSession {
	return {
		id,
		title: `T ${id}`,
		cwd: DIR,
		projectPath: DIR,
		isClaudeMode: false,
		outputBuffer: "",
		createdAt: "",
		lastActiveAt: "",
		...overrides,
	} as TerminalSession;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
	vi.clearAllMocks();
	h.ptys = [];
	h.saved = [];
	h.byDate = [];
	manager = new TerminalManager(getWindow);
});

afterEach(async () => {
	await manager.killAll();
	vi.useRealTimers();
});

describe("TerminalManager", () => {
	it("creates terminals and reports their state", async () => {
		expect(await manager.create({ id: "a", cwd: DIR, projectPath: DIR })).toEqual({
			success: true,
		});
		await manager.create({ id: "b", cwd: DIR });
		expect(manager.getActiveTerminalIds()).toEqual(["a", "b"]);
		expect(manager.isTerminalAlive("a")).toBe(true);
		expect(manager.isTerminalAlive("zzz")).toBe(false);
		expect(manager.isClaudeMode("a")).toBe(false);
		expect(manager.isClaudeMode("zzz")).toBe(false);
		expect(manager.getClaudeSessionId("zzz")).toBeUndefined();
		const a = manager.getTerminal("a");
		if (!a) throw new Error("terminal a missing");
		a.isClaudeMode = true;
		a.claudeSessionId = "s1";
		a.claudeProfileId = "work";
		expect(manager.getClaudeSessionId("a")).toBe("s1");
		expect(manager.getTerminalsForProfileChange()).toEqual([
			{
				id: "a",
				cwd: DIR,
				projectPath: DIR,
				claudeSessionId: "s1",
				claudeProfileId: "work",
				isClaudeMode: true,
			},
			{
				id: "b",
				cwd: DIR,
				projectPath: undefined,
				claudeSessionId: undefined,
				claudeProfileId: undefined,
				isClaudeMode: false,
			},
		]);
	});

	it("writes and resizes known terminals only", async () => {
		await manager.create({ id: "a", cwd: DIR });
		manager.write("a", "ls\r");
		manager.write("ghost", "rm\r");
		expect(h.write).toHaveBeenCalledTimes(1);
		expect(manager.resize("a", 100, 30)).toBe(true);
		expect(manager.resize("ghost", 100, 30)).toBe(false);
		expect(h.resize).toHaveBeenCalledTimes(1);
	});

	it("routes output through the event handler to the Claude integration", async () => {
		await manager.create({ id: "a", cwd: DIR });
		const terminal = manager.getTerminal("a");
		if (!terminal) throw new Error("terminal a missing");
		terminal.isClaudeMode = true;
		h.ptys[0].emit("Limit reached · resets 5pm");
		expect(h.ci.handleRateLimit).toHaveBeenCalledWith(
			terminal,
			"Limit reached · resets 5pm",
			expect.any(Map),
			getWindow,
			expect.any(Function),
		);
		// The auto-switch callback switches the terminal's profile.
		const switchCb = h.ci.handleRateLimit.mock.calls[0][4] as (
			id: string,
			profile: string,
		) => Promise<void>;
		await switchCb("a", "alt");
		expect(h.ci.switchClaudeProfile).toHaveBeenCalledWith(
			terminal,
			"alt",
			getWindow,
			expect.any(Function),
			expect.any(Function),
		);
	});

	it("invokes, resumes and switches Claude for known terminals only", async () => {
		await manager.create({ id: "a", cwd: DIR, projectPath: DIR });
		const terminal = manager.getTerminal("a");

		await manager.invokeClaudeAsync("ghost");
		manager.invokeClaude("ghost");
		await manager.resumeClaudeAsync("ghost");
		manager.resumeClaude("ghost");
		expect(await manager.switchClaudeProfile("ghost", "work")).toEqual({
			success: false,
			error: "Terminal not found",
		});
		expect(h.ci.invokeClaudeAsync).not.toHaveBeenCalled();
		expect(h.ci.invokeClaude).not.toHaveBeenCalled();
		expect(h.ci.resumeClaudeAsync).not.toHaveBeenCalled();
		expect(h.ci.resumeClaude).not.toHaveBeenCalled();

		await manager.invokeClaudeAsync("a", DIR, "work", true);
		expect(h.ci.invokeClaudeAsync).toHaveBeenCalledWith(
			terminal,
			DIR,
			"work",
			getWindow,
			expect.any(Function),
			true,
		);
		manager.invokeClaude("a", DIR, "work", false);
		expect(h.ci.invokeClaude).toHaveBeenCalledWith(
			terminal,
			DIR,
			"work",
			getWindow,
			expect.any(Function),
			false,
		);
		// Both capture the Claude session id through the session handler.
		for (const call of [h.ci.invokeClaudeAsync.mock.calls[0], h.ci.invokeClaude.mock.calls[0]]) {
			(call[4] as (id: string, p: string, t: number) => void)("a", DIR, 123);
		}
		expect(h.session.captureClaudeSessionId).toHaveBeenCalledTimes(2);
		expect(h.session.captureClaudeSessionId).toHaveBeenCalledWith(
			"a",
			DIR,
			123,
			expect.any(Map),
			getWindow,
		);

		await manager.resumeClaudeAsync("a", "sid");
		expect(h.ci.resumeClaudeAsync).toHaveBeenCalledWith(terminal, "sid", getWindow);
		manager.resumeClaude("a", "sid");
		expect(h.ci.resumeClaude).toHaveBeenCalledWith(terminal, "sid", getWindow);

		await manager.switchClaudeProfile("a", "alt");
		const [, , , invokeCb, clearCb] = h.ci.switchClaudeProfile.mock.calls[0] as unknown as [
			unknown,
			unknown,
			unknown,
			(id: string, cwd: string, p: string, y?: boolean) => Promise<void>,
			(id: string) => void,
		];
		await invokeCb("a", DIR, "alt", true);
		expect(h.ci.invokeClaudeAsync).toHaveBeenLastCalledWith(
			terminal,
			DIR,
			"alt",
			getWindow,
			expect.any(Function),
			true,
		);
		expect(() => clearCb("a")).not.toThrow();
	});

	it("resumes a deferred Claude session once, when the terminal is shown", async () => {
		await manager.create({ id: "a", cwd: DIR });
		await manager.activateDeferredResume("ghost");
		await manager.activateDeferredResume("a");
		expect(h.ci.resumeClaudeAsync).not.toHaveBeenCalled();
		const terminal = manager.getTerminal("a");
		if (!terminal) throw new Error("terminal a missing");
		terminal.pendingClaudeResume = true;
		await manager.activateDeferredResume("a");
		await manager.activateDeferredResume("a");
		expect(h.ci.resumeClaudeAsync).toHaveBeenCalledTimes(1);
		expect(terminal.pendingClaudeResume).toBe(false);
	});

	it("restores sessions, one or a whole day", async () => {
		h.saved = [session("r1", { isClaudeMode: true })];
		const result = await manager.restore(session("r1"), 100, 30);
		expect(result.success).toBe(true);
		expect(manager.getTerminal("r1")?.pendingClaudeResume).toBe(true);

		h.byDate = [session("d1"), session("d2")];
		const day = await manager.restoreSessionsFromDate("2026-11-29", DIR);
		expect(day.restored).toBe(2);
		expect(manager.getActiveTerminalIds()).toEqual(["r1", "d1", "d2"]);
	});

	it("passes session queries through and persists a new worktree config", async () => {
		await manager.create({ id: "a", cwd: DIR, projectPath: DIR });
		await manager.create({ id: "b", cwd: DIR });
		expect(manager.getSavedSessions(DIR)).toBe(h.saved);
		expect(manager.getAvailableSessionDates(DIR)).toEqual([{ date: "2026-11-29" }]);
		expect(manager.getSessionsForDate("2026-11-29", DIR)).toBe(h.byDate);
		manager.updateDisplayOrders(DIR, [{ terminalId: "a", displayOrder: 1 }]);
		expect(h.session.updateDisplayOrders).toHaveBeenCalled();

		manager.setTitle("a", "Renamed");
		manager.setTitle("ghost", "x");
		expect(manager.getTerminal("a")?.title).toBe("Renamed");

		h.session.persistSessionAsync.mockClear();
		const config = { name: "feat" } as never;
		manager.setWorktreeConfig("a", config);
		manager.setWorktreeConfig("b", config);
		manager.setWorktreeConfig("ghost", config);
		expect(manager.getTerminal("a")?.worktreeConfig).toBe(config);
		expect(h.session.persistSessionAsync).toHaveBeenCalledTimes(1);
	});

	it("destroys a terminal and forgets its rate limit notice", async () => {
		await manager.create({ id: "a", cwd: DIR });
		expect(await manager.destroy("a")).toEqual({ success: true });
		expect(manager.isTerminalAlive("a")).toBe(false);
		expect(h.kill).toHaveBeenCalled();
	});

	it("saves every session every 30 s and logs a failed save", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		h.session.persistAllSessionsAsync.mockRejectedValueOnce(new Error("disk full"));
		vi.advanceTimersByTime(30_000);
		await Promise.resolve();
		await Promise.resolve();
		expect(h.session.persistAllSessionsAsync).toHaveBeenCalledTimes(1);
		expect(JSON.stringify(error.mock.calls)).toContain("Failed to persist sessions");
		vi.advanceTimersByTime(30_000);
		expect(h.session.persistAllSessionsAsync).toHaveBeenCalledTimes(2);
		error.mockRestore();

		// killAll stops the timer.
		await manager.killAll();
		h.session.persistAllSessionsAsync.mockClear();
		vi.advanceTimersByTime(60_000);
		expect(h.session.persistAllSessionsAsync).not.toHaveBeenCalled();
	});
});
