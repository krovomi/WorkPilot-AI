/**
 * Frontend logs in the terminal: coloured only where the terminal shows
 * colours (never with NO_COLOR, a pipe or a dumb terminal; always with
 * FORCE_COLOR and on Windows consoles), the scope of a message kept in its
 * own stable colour, and debug lines printed only with DEBUG=true.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ isWindows: vi.fn(() => false) }));
vi.mock("../../platform", () => platform);

import { debugError, debugLog, debugWarn, isDebugEnabled } from "../debug-logger";
import { formatFrontendLog, frontendDebugLog, frontendErrorLog, frontendWarningLog, supportsColor } from "../frontend-colored-logs";

const ESC = "\u001b[";
const tty = Object.getOwnPropertyDescriptor(process.stdout, "isTTY");
const setTty = (value: boolean) => Object.defineProperty(process.stdout, "isTTY", { value, configurable: true });

beforeEach(() => {
	for (const name of ["NO_COLOR", "FORCE_COLOR", "TERM", "PSModulePath", "WINDIR", "WT_SESSION", "ConEmuANSI", "TERM_PROGRAM", "DEBUG"]) {
		vi.stubEnv(name, "");
	}
	platform.isWindows.mockReturnValue(false);
	setTty(true);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	if (tty) Object.defineProperty(process.stdout, "isTTY", tty);
	else delete (process.stdout as { isTTY?: boolean }).isTTY;
});

describe("colour support", () => {
	it("is off with NO_COLOR, through a pipe and in a dumb terminal", () => {
		vi.stubEnv("NO_COLOR", "1");
		expect(supportsColor()).toBe(false);
		vi.stubEnv("NO_COLOR", "");
		setTty(false);
		expect(supportsColor()).toBe(false);
		setTty(true);
		for (const term of ["dumb", "unknown"]) {
			vi.stubEnv("TERM", term);
			expect(supportsColor()).toBe(false);
		}
	});

	it("is on with FORCE_COLOR, even through a pipe", () => {
		setTty(false);
		vi.stubEnv("FORCE_COLOR", "1");
		expect(supportsColor()).toBe(true);
	});

	it("is on in a Windows console, whichever shell it is", () => {
		platform.isWindows.mockReturnValue(true);
		vi.stubEnv("PSModulePath", "C:\\ps");
		expect(supportsColor()).toBe(true);
		vi.stubEnv("PSModulePath", "");
		vi.stubEnv("WT_SESSION", "1");
		expect(supportsColor()).toBe(true);
		vi.stubEnv("WT_SESSION", "");
		expect(supportsColor()).toBe(true);
	});

	it("is on in an ordinary terminal", () => {
		vi.stubEnv("TERM", "xterm-256color");
		expect(supportsColor()).toBe(true);
	});
});

describe("a formatted line", () => {
	it("is the bare message without colours", () => {
		vi.stubEnv("NO_COLOR", "1");
		expect(formatFrontendLog("[Kanban] moved", "INFO")).toBe("[Kanban] moved");
	});

	it("carries the time, the side, the level, the module, the scope and the message", () => {
		const line = formatFrontendLog("[Kanban] card moved", "WARNING", "renderer");
		expect(line).toContain(ESC);
		const plain = line.replace(/\u001b\[[0-9;]*m/g, "");
		expect(plain).toMatch(/^\[\d{2}:\d{2}:\d{2}\.\d{3}\] \[FRONTEND\] \[WARNING\] \[renderer\] \[Kanban\] card moved$/);
		expect(formatFrontendLog("no scope here").replace(/\u001b\[[0-9;]*m/g, "")).toMatch(/\[DEBUG\] \[frontend\] no scope here$/);
	});

	it("keeps one colour per scope", () => {
		const colourOf = (message: string) => /(\u001b\[[0-9;]*m)\[[A-Za-z]+\]\u001b\[0m \u001b\[[0-9;]*m[a-z]/.exec(formatFrontendLog(message))?.[1];
		const kanban = colourOf("[Kanban] a");
		expect(colourOf("[Kanban] b")).toBe(kanban);
		expect(colourOf("[Terminal] c")).not.toBe(kanban);
	});
});

describe("printing", () => {
	it("prints debug lines only with DEBUG=true", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		frontendDebugLog("[A] hidden");
		debugLog("[A] hidden too");
		debugWarn("[A] hidden");
		expect(warn).not.toHaveBeenCalled();
		expect(isDebugEnabled()).toBe(false);

		vi.stubEnv("DEBUG", "true");
		frontendDebugLog("[A] shown", 1);
		debugLog("[A] shown", 2);
		debugWarn("[A] warned", 3);
		expect(warn).toHaveBeenCalledTimes(3);
		expect(warn.mock.calls.map((c) => c[1])).toEqual([1, 2, 3]);
	});

	it("prints warnings and errors on their own streams", () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		frontendWarningLog("[A] careful", { a: 1 });
		frontendErrorLog("[A] broken", "detail");
		expect(warn).toHaveBeenCalledWith(expect.stringContaining("careful"), { a: 1 });
		expect(error).toHaveBeenCalledWith(expect.stringContaining("broken"), "detail");

		debugError("[A] hidden");
		expect(error).toHaveBeenCalledTimes(1);
		vi.stubEnv("DEBUG", "true");
		debugError("[A] shown");
		expect(error).toHaveBeenCalledTimes(2);
	});
});
