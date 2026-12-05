// @vitest-environment node
/** What a chunk of terminal output triggers, read with the real output parser. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";
import type { TerminalProcess } from "../types";

const ci = vi.hoisted(() => ({
	handleClaudeSessionId: vi.fn(),
	handleRateLimit: vi.fn(),
	handleOAuthToken: vi.fn(),
	handleOnboardingComplete: vi.fn(),
	handleClaudeExit: vi.fn(),
}));
vi.mock("../claude-integration-handler", () => ci);

import {
	clearBusyState,
	createEventCallbacks,
	type EventHandlerCallbacks,
	handleTerminalData,
} from "../terminal-event-handler";

function terminal(overrides: Partial<TerminalProcess> = {}): TerminalProcess {
	return {
		id: "t1",
		pty: {} as TerminalProcess["pty"],
		outputBuffer: "",
		isClaudeMode: true,
		title: "Claude",
		cwd: "/work",
		...overrides,
	};
}

function callbacks() {
	return {
		onClaudeSessionId: vi.fn(),
		onRateLimit: vi.fn(),
		onOAuthToken: vi.fn(),
		onOnboardingComplete: vi.fn(),
		onClaudeBusyChange: vi.fn(),
		onClaudeExit: vi.fn(),
	} satisfies EventHandlerCallbacks;
}

beforeEach(() => {
	vi.clearAllMocks();
	clearBusyState("t1");
	clearBusyState("t2");
});

describe("handleTerminalData", () => {
	it("captures the session id once, while Claude runs", () => {
		const cb = callbacks();
		handleTerminalData(terminal(), "Session ID: abc-123", cb);
		expect(cb.onClaudeSessionId).toHaveBeenCalledWith(expect.anything(), "abc-123");

		handleTerminalData(terminal({ claudeSessionId: "known" }), "Session ID: other", cb);
		handleTerminalData(terminal({ isClaudeMode: false }), "Session ID: shell", cb);
		handleTerminalData(terminal(), "no id here", cb);
		expect(cb.onClaudeSessionId).toHaveBeenCalledTimes(1);
	});

	it("checks rate limits only in Claude mode, logins in every terminal", () => {
		const cb = callbacks();
		handleTerminalData(terminal({ isClaudeMode: false }), "text", cb);
		expect(cb.onRateLimit).not.toHaveBeenCalled();
		expect(cb.onOAuthToken).toHaveBeenCalledTimes(1);
		expect(cb.onOnboardingComplete).toHaveBeenCalledTimes(1);
		handleTerminalData(terminal(), "text", cb);
		expect(cb.onRateLimit).toHaveBeenCalledTimes(1);
	});

	it("reports busy and idle changes, never the same state twice", () => {
		const cb = callbacks();
		const t = terminal();
		handleTerminalData(t, "Thinking...", cb);
		handleTerminalData(t, "Working...", cb);
		handleTerminalData(t, "\n> ", cb);
		handleTerminalData(t, "plain text", cb);
		expect(cb.onClaudeBusyChange.mock.calls.map((c) => c[1])).toEqual([true, false]);
	});

	it("detects the return to the shell and forgets the busy state", () => {
		const cb = callbacks();
		const t = terminal();
		handleTerminalData(t, "Thinking...", cb);
		handleTerminalData(t, "me@laptop:~/work$ ", cb);
		expect(cb.onClaudeExit).toHaveBeenCalledWith(t);
		// After the exit, a new busy period is reported again.
		handleTerminalData(t, "Thinking...", cb);
		expect(cb.onClaudeBusyChange.mock.calls.map((c) => c[1])).toEqual([true, true]);
	});

	it("does not see an exit in busy output or in a plain shell", () => {
		const cb = callbacks();
		handleTerminalData(terminal(), "● Read(me@laptop:~/x$)", cb);
		handleTerminalData(terminal({ id: "t2", isClaudeMode: false }), "me@laptop:~$ ", cb);
		expect(cb.onClaudeExit).not.toHaveBeenCalled();
	});
});

describe("createEventCallbacks", () => {
	it("routes each event to the Claude integration with the window getter", () => {
		const send = vi.fn();
		const getWindow = () => ({ webContents: { send } }) as never;
		const seen = new Map<string, string>();
		const switchProfile = vi.fn(async () => undefined);
		const cb = createEventCallbacks(getWindow, seen, switchProfile);
		const t = terminal();

		cb.onClaudeSessionId(t, "s1");
		cb.onRateLimit(t, "limit");
		cb.onOAuthToken(t, "tok");
		cb.onOnboardingComplete(t, "welcome");
		cb.onClaudeExit(t);
		cb.onClaudeBusyChange(t, true);

		expect(ci.handleClaudeSessionId).toHaveBeenCalledWith(t, "s1", getWindow);
		expect(ci.handleRateLimit).toHaveBeenCalledWith(t, "limit", seen, getWindow, switchProfile);
		expect(ci.handleOAuthToken).toHaveBeenCalledWith(t, "tok", getWindow);
		expect(ci.handleOnboardingComplete).toHaveBeenCalledWith(t, "welcome", getWindow);
		expect(ci.handleClaudeExit).toHaveBeenCalledWith(t, getWindow);
		expect(send).toHaveBeenCalledWith(IPC_CHANNELS.TERMINAL_CLAUDE_BUSY, "t1", true);
	});

	it("drops a busy change when the window is gone", () => {
		const cb = createEventCallbacks(() => null, new Map(), vi.fn());
		expect(() => cb.onClaudeBusyChange(terminal(), false)).not.toThrow();
	});
});
