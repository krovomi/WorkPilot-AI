/**
 * Shared IPC helpers: a send reaches only a live window and its live page,
 * a disposed frame is warned about once per channel every five seconds (the
 * warnings remembered stay bounded), any other failure is logged; a .env
 * reads as key/value pairs; a line break is found in a value or a key.
 */
import { afterEach, beforeEach, describe, expect, it, type MockInstance, vi } from "vitest";
import { _clearWarnTimestampsForTest, findEnvLineBreak, parseEnvFile, safeSendToRenderer } from "../utils";

const live = () => {
	const sent: unknown[][] = [];
	return {
		sent,
		isDestroyed: () => false,
		webContents: { isDestroyed: () => false, send: (...args: unknown[]) => sent.push(args) },
	};
};
let warn: MockInstance<typeof console.warn>;
let error: MockInstance<typeof console.error>;

beforeEach(() => {
	_clearWarnTimestampsForTest();
	vi.useFakeTimers();
	warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	error = vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterEach(() => {
	vi.useRealTimers();
});

describe("safeSendToRenderer", () => {
	it("sends to a live window only", () => {
		const win = live();
		expect(safeSendToRenderer(() => win as never, "ch", 1, "two")).toBe(true);
		expect(win.sent).toEqual([["ch", 1, "two"]]);
		expect(safeSendToRenderer(() => null, "ch")).toBe(false);
		expect(safeSendToRenderer(() => ({ ...win, isDestroyed: () => true }) as never, "a")).toBe(false);
		expect(safeSendToRenderer(() => ({ ...win, webContents: undefined }) as never, "b")).toBe(false);
		const gonePage = { ...win, webContents: { ...win.webContents, isDestroyed: () => true } };
		expect(safeSendToRenderer(() => gonePage as never, "c")).toBe(false);
		expect(win.sent).toHaveLength(1);
		expect(warn.mock.calls.map(([m]) => m)).toEqual([
			"[safeSendToRenderer] Skipping send to destroyed window: a",
			"[safeSendToRenderer] Skipping send to destroyed webContents: b",
			"[safeSendToRenderer] Skipping send to destroyed webContents: c",
		]);
	});

	it("warns about a disposed frame once per channel every five seconds, and logs any other failure", () => {
		const throwing = (thrown: unknown) => () => {
			throw thrown;
		};
		expect(safeSendToRenderer(throwing(new Error("Render frame was disposed")), "log")).toBe(false);
		safeSendToRenderer(throwing("object destroyed"), "log");
		expect(warn).toHaveBeenCalledTimes(1);
		vi.advanceTimersByTime(5000);
		safeSendToRenderer(throwing(new Error("disposed")), "log");
		expect(warn).toHaveBeenCalledTimes(2);
		expect(safeSendToRenderer(throwing(new Error("boom")), "log")).toBe(false);
		expect(error).toHaveBeenCalledWith("[safeSendToRenderer] Error sending to renderer:", new Error("boom"));
	});

	it("keeps at most a hundred channels in mind, dropping the expired ones first, then the oldest", () => {
		const gone = () => ({ isDestroyed: () => true }) as never;
		for (let i = 0; i < 50; i++) safeSendToRenderer(gone, `old-${i}`);
		vi.advanceTimersByTime(5000);
		for (let i = 0; i < 101; i++) safeSendToRenderer(gone, `new-${i}`);
		// The 50 expired channels went first, then the oldest new one.
		warn.mockClear();
		safeSendToRenderer(gone, "new-0");
		safeSendToRenderer(gone, "new-2");
		safeSendToRenderer(gone, "old-0");
		expect(warn.mock.calls.map(([m]) => m)).toEqual([
			"[safeSendToRenderer] Skipping send to destroyed window: new-0",
			"[safeSendToRenderer] Skipping send to destroyed window: old-0",
		]);
	});
});

describe("parseEnvFile", () => {
	it("reads keys and unquoted values, skipping blanks, comments and lines without a key", () => {
		expect(parseEnvFile('# c\r\nA=1\n\nB = "two"\nC=\'3\'\n=x\nnothing\nD="open')).toEqual({
			A: "1",
			B: "two",
			C: "3",
			D: '"open',
		});
	});
});

describe("findEnvLineBreak", () => {
	it("names where a line break is, in a value or a key, walking each object once", () => {
		const cyclic: Record<string, unknown> = { ok: "fine" };
		cyclic.self = cyclic;
		expect(findEnvLineBreak(cyclic)).toBeNull();
		expect(findEnvLineBreak({ servers: ["a", "b c"] })).toBe("config.servers[1]");
		expect(findEnvLineBreak({ mcp: { "bad\nkey": 1 } })).toBe("config.mcp (a key)");
		expect(findEnvLineBreak(7)).toBeNull();
	});
});
