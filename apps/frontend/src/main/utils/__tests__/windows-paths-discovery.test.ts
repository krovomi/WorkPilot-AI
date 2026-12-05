// @vitest-environment node
/**
 * How a Windows tool is found: the install folders named by environment
 * variables (on a real temporary disk), and `where.exe`, stood in for at the
 * child_process boundary, with the paths it prints checked on that disk.
 */
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	unix: false,
	where: null as string | Error | null,
	calls: [] as Array<{ file: string; args: string[] }>,
}));

vi.mock("../../platform", () => ({ isUnix: () => world.unix }));

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const answer = (file: string, args: string[]): string => {
		world.calls.push({ file, args });
		if (world.where instanceof Error) throw world.where;
		return world.where ?? "";
	};
	return {
		...actual,
		execFileSync: (file: string, args: string[]) => answer(file, args),
		execFile: (file: string, args: string[], _options: unknown, callback: (e: Error | null, out?: { stdout: string }) => void) => {
			try {
				callback(null, { stdout: answer(file, args) });
			} catch (error) {
				callback(error as Error);
			}
		},
	};
});

import {
	findWindowsExecutableViaWhere,
	findWindowsExecutableViaWhereAsync,
	getWhereExePath,
	getWindowsExecutablePaths,
	getWindowsExecutablePathsAsync,
	type WindowsToolPaths,
} from "../windows-paths";

let root: string;

/** Create a file at the path a Windows pattern expands to, on this OS. */
function place(windowsDir: string, file: string): string {
	const dir = path.normalize(windowsDir);
	mkdirSync(dir, { recursive: true });
	const full = path.join(dir, file);
	writeFileSync(full, "");
	return full;
}

const TOOL: WindowsToolPaths = {
	toolName: "Tool",
	executable: "tool.exe",
	patterns: ["%PROGRAMFILES%\\Tool", "%PROGRAMFILES(X86)%\\Tool", "%LOCALAPPDATA%\\Tool", "%USERPROFILE%\\scoop\\tool", "%APPDATA%\\Tool", "%WEIRD%\\Tool"],
};

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "windows-paths-")));
	world.unix = false;
	world.where = null;
	world.calls = [];
	vi.stubEnv("ProgramFiles", path.join(root, "pf"));
	vi.stubEnv("ProgramFiles(x86)", path.join(root, "pf86"));
	vi.stubEnv("LOCALAPPDATA", path.join(root, "local"));
	vi.stubEnv("APPDATA", "");
	vi.stubEnv("USERPROFILE", path.join(root, "home"));
	vi.stubEnv("SystemRoot", path.join(root, "win"));
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe("install folders", () => {
	it("lists the installs that exist, skipping a variable that is not set or unknown", async () => {
		const programFiles = place(`${path.join(root, "pf")}\\Tool`, "tool.exe");
		const scoop = place(`${path.join(root, "home")}\\scoop\\tool`, "tool.exe");

		expect(getWindowsExecutablePaths(TOOL, "[T]")).toEqual([programFiles, scoop]);
		expect(await getWindowsExecutablePathsAsync(TOOL, "[T]")).toEqual([programFiles, scoop]);
		expect(console.warn).toHaveBeenCalledWith("[T] Could not expand path pattern: %APPDATA%\\Tool");
		expect(console.warn).toHaveBeenCalledWith("[T] Could not expand path pattern: %WEIRD%\\Tool");
	});

	it("falls back to the default Program Files folders and the home folder", () => {
		vi.stubEnv("ProgramFiles", "");
		vi.stubEnv("ProgramFiles(x86)", "");
		vi.stubEnv("USERPROFILE", "");
		// Without USERPROFILE a Windows host's own os.homedir() throws: the home
		// folder the code falls back to is stood in for.
		vi.spyOn(os, "homedir").mockReturnValue(path.join(root, "home"));
		expect(getWindowsExecutablePaths({ ...TOOL, patterns: ["%PROGRAMFILES%\\Nope", "%PROGRAMFILES(X86)%\\Nope", "%USERPROFILE%\\Nope"] })).toEqual([]);
		expect(console.warn).not.toHaveBeenCalled();
	});

	it("refuses an install folder that holds shell characters", async () => {
		vi.stubEnv("ProgramFiles", path.join(root, "a;b"));
		place(`${path.join(root, "a;b")}\\Tool`, "tool.exe");
		const only = { ...TOOL, patterns: ["%PROGRAMFILES%\\Tool"] };

		expect(getWindowsExecutablePaths(only)).toEqual([]);
		expect(await getWindowsExecutablePathsAsync(only)).toEqual([]);
		expect(console.warn).toHaveBeenCalledWith(expect.stringMatching(/^\[Windows Paths\] Path failed security validation: /));
	});

	it("looks nowhere outside Windows", async () => {
		world.unix = true;
		place(`${path.join(root, "pf")}\\Tool`, "tool.exe");
		expect(getWindowsExecutablePaths(TOOL)).toEqual([]);
		expect(await getWindowsExecutablePathsAsync(TOOL)).toEqual([]);
	});
});

describe("where.exe", () => {
	it("is called by its full path under the system root, or C:\\Windows", () => {
		expect(getWhereExePath()).toBe(path.join(root, "win", "System32", "where.exe"));
		vi.stubEnv("SystemRoot", "");
		vi.stubEnv("SYSTEMROOT", "");
		expect(getWhereExePath()).toBe(path.join("C:\\Windows", "System32", "where.exe"));
	});

	it("prefers an executable extension among the paths it prints", async () => {
		const script = place(path.join(root, "bin"), "gh");
		const exe = place(path.join(root, "bin"), "gh.exe");
		world.where = `${script}\r\n${exe}\r\n`;

		expect(findWindowsExecutableViaWhere("gh")).toBe(exe);
		expect(await findWindowsExecutableViaWhereAsync("gh")).toBe(exe);
		expect(world.calls[0]).toEqual({ file: path.join(root, "win", "System32", "where.exe"), args: ["gh"] });
	});

	it("takes the first path when none has an extension", async () => {
		const first = place(path.join(root, "one"), "glab");
		world.where = `${first}\n${path.join(root, "two", "glab")}`;
		expect(findWindowsExecutableViaWhere("glab")).toBe(first);
		expect(await findWindowsExecutableViaWhereAsync("glab")).toBe(first);
	});

	it("prefers the WinGet install of the Claude CLI", async () => {
		const npm = place(path.join(root, "npm"), "claude.cmd");
		const winget = place(path.join(root, "WinGet", "Links"), "claude.exe");
		world.where = `${npm}\n${winget}`;
		expect(findWindowsExecutableViaWhere("claude")).toBe(winget);
		expect(await findWindowsExecutableViaWhereAsync("claude")).toBe(winget);
	});

	it("falls back to the first executable Claude CLI without a WinGet install", async () => {
		const bare = place(path.join(root, "x"), "claude");
		const cmd = place(path.join(root, "npm"), "claude.cmd");
		world.where = `${bare}\n${cmd}`;
		expect(findWindowsExecutableViaWhere("claude")).toBe(cmd);
		expect(await findWindowsExecutableViaWhereAsync("claude")).toBe(cmd);

		world.where = bare;
		expect(findWindowsExecutableViaWhere("claude")).toBe(bare);
		expect(await findWindowsExecutableViaWhereAsync("claude")).toBe(bare);
	});

	it("answers nothing for a path that does not exist or that holds shell characters", async () => {
		world.where = path.join(root, "gone", "git.exe");
		expect(findWindowsExecutableViaWhere("git")).toBeNull();
		expect(await findWindowsExecutableViaWhereAsync("git")).toBeNull();

		world.where = place(path.join(root, "a&b"), "git.exe");
		expect(findWindowsExecutableViaWhere("git")).toBeNull();
		expect(await findWindowsExecutableViaWhereAsync("git")).toBeNull();
	});

	it("answers nothing when it prints nothing or fails", async () => {
		world.where = "\r\n";
		expect(findWindowsExecutableViaWhere("git")).toBeNull();
		expect(await findWindowsExecutableViaWhereAsync("git")).toBeNull();

		world.where = new Error("INFO: Could not find files");
		expect(findWindowsExecutableViaWhere("git")).toBeNull();
		expect(await findWindowsExecutableViaWhereAsync("git")).toBeNull();
	});

	it("refuses a name that is not a bare executable name, without asking", async () => {
		expect(findWindowsExecutableViaWhere("git & calc", "[W]")).toBeNull();
		expect(await findWindowsExecutableViaWhereAsync("..\\git", "[W]")).toBeNull();
		expect(console.warn).toHaveBeenCalledWith("[W] Invalid executable name: git & calc");
		expect(world.calls).toEqual([]);
	});

	it("is not asked outside Windows", async () => {
		world.unix = true;
		expect(findWindowsExecutableViaWhere("git")).toBeNull();
		expect(await findWindowsExecutableViaWhereAsync("git")).toBeNull();
		expect(world.calls).toEqual([]);
	});
});
