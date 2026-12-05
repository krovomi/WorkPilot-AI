/**
 * Moving a terminal into a folder before Claude starts, on each shell, and the
 * escaping of a Windows argument: the folder is reached as written, and no
 * character of it runs as a command.
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const platform = vi.hoisted(() => ({ windows: false }));
vi.mock("../../platform", () => ({ isWindows: () => platform.windows }));

import { buildCdCommand, escapeShellArgWindows, isPathSafe } from "../shell-escape";

afterEach(() => {
	platform.windows = false;
});

describe("buildCdCommand", () => {
	it("does nothing without a folder", () => {
		expect(buildCdCommand(undefined)).toBe("");
	});

	it("quotes the folder for a POSIX shell", () => {
		expect(buildCdCommand("/home/me/it's here")).toBe("cd '/home/me/it'\\''s here' && ");
	});

	it("changes drive and folder in cmd.exe, doubling a quote", () => {
		platform.windows = true;
		expect(buildCdCommand('D:\\Repos\\a"b', "cmd")).toBe('cd /d "D:\\Repos\\a""b" && ');
		expect(buildCdCommand("D:\\Repos\\app")).toBe('cd /d "D:\\Repos\\app" && ');
	});

	it("uses a literal Set-Location in PowerShell, which has no cd /d", () => {
		platform.windows = true;
		expect(buildCdCommand("D:\\Repos\\it's [app]", "powershell")).toBe("Set-Location -LiteralPath 'D:\\Repos\\it''s [app]'; ");
		expect(buildCdCommand("D:\\Repos\\a\r\nb", "powershell")).toBe("Set-Location -LiteralPath 'D:\\Repos\\ab'; ");
	});
});

describe("escapeShellArgWindows", () => {
	it("drops line breaks and escapes every cmd.exe metacharacter", () => {
		expect(escapeShellArgWindows('a\r\nb "x" & y | z < 1 > 2 ^ 50%')).toBe('ab ^"x^" ^& y ^| z ^< 1 ^> 2 ^^ 50%%');
	});
});

describe("isPathSafe", () => {
	it("accepts a plain path and refuses one that carries shell syntax", () => {
		expect(isPathSafe("C:\\Users\\me\\My Project (2)")).toBe(true);
		for (const bad of ["a$(rm)", "a`id`", "a|b", "a;b", "a&&b", "a>b", "a<b", "a\nb", "a\rb"]) {
			expect(isPathSafe(bad), bad).toBe(false);
		}
	});
});
