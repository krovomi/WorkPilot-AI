// @vitest-environment node
/**
 * The platform answers that depend on what the disk holds and on the
 * environment: the shell found on Windows, Homebrew's default folder, an
 * executable looked up in PATH, Windows' case-insensitive variables. The
 * disk is a set of paths that exist; nothing else does.
 */
import { EventEmitter } from "node:events";
import os from "node:os";
import path from "node:path";
import type { ChildProcess } from "node:child_process";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const disk = vi.hoisted(() => ({ paths: new Set<string>(), wslConf: null as string | null }));

vi.mock("node:fs", async () => {
	const actual = await vi.importActual<typeof import("node:fs")>("node:fs");
	return {
		...actual,
		existsSync: (p: string) => disk.paths.has(p),
		readFileSync: (p: string, ...rest: unknown[]) => {
			if (p !== "/etc/wsl.conf") return (actual.readFileSync as (...a: unknown[]) => unknown)(p, ...rest);
			if (disk.wslConf === null) throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
			return disk.wslConf;
		},
	};
});

import {
	findExecutable,
	getCurrentOS,
	getEnvVar,
	getHomebrewPath,
	getShellConfig,
	killProcessGracefully,
	withExecutableExtension,
} from "../index";
import { OS, ShellType } from "../types";
import { readAutomountRoot } from "../wsl";

const originalPlatform = process.platform;

function mockPlatform(platform: string): void {
	Object.defineProperty(process, "platform", { value: platform, writable: true, configurable: true });
}

beforeEach(() => {
	disk.paths = new Set();
	disk.wslConf = null;
});

afterEach(() => {
	mockPlatform(originalPlatform);
	vi.unstubAllEnvs();
	vi.useRealTimers();
});

describe("the operating system", () => {
	it("reads another Unix as Linux", () => {
		mockPlatform("freebsd");
		expect(getCurrentOS()).toBe(OS.Linux);
	});

	it("leaves an empty executable name as it is", () => {
		mockPlatform("win32");
		expect(withExecutableExtension("")).toBe("");
	});
});

describe("getHomebrewPath", () => {
	it("answers the Apple Silicon folder when neither Homebrew folder exists", () => {
		mockPlatform("darwin");
		expect(getHomebrewPath()).toBe("/opt/homebrew/bin");
		disk.paths.add("/usr/local/bin");
		expect(getHomebrewPath()).toBe("/usr/local/bin");
	});
});

describe("the Windows shell", () => {
	it("starts the preferred shell it finds, Git Bash as a login shell", () => {
		mockPlatform("win32");
		const bash = path.join("C:\\Program Files (x86)", "Git", "bin", "bash.exe");
		disk.paths.add(bash);
		expect(getShellConfig(ShellType.Bash)).toEqual({ executable: bash, args: ["--login"], env: {} });

		const pwsh = path.join(os.homedir(), "AppData", "Local", "Microsoft", "WindowsApps", "pwsh.exe");
		disk.paths.add(pwsh);
		expect(getShellConfig()).toEqual({ executable: pwsh, args: [], env: {} });
	});
});

describe("getEnvVar", () => {
	it("reads a Windows variable whatever its case, and answers nothing for a missing one", () => {
		mockPlatform("win32");
		vi.stubEnv("WpTestVariable", "yes");
		expect(getEnvVar("WPTESTVARIABLE")).toBe("yes");
		expect(getEnvVar("WP_TEST_NEVER_SET")).toBeUndefined();
	});

	it("reads it by its exact name elsewhere", () => {
		mockPlatform("linux");
		// A Windows host's own process.env ignores case: a plain object stands in,
		// so the exact-name lookup is what is checked, on every host.
		const hostEnv = process.env;
		process.env = { WpTestVariable: "yes" };
		try {
			expect(getEnvVar("WpTestVariable")).toBe("yes");
			expect(getEnvVar("WPTESTVARIABLE")).toBeUndefined();
		} finally {
			process.env = hostEnv;
		}
	});
});

describe("findExecutable", () => {
	it("looks in PATH, then the extra folders, with each Windows extension", () => {
		mockPlatform("win32");
		vi.stubEnv("PATH", ["C:\\tools", "", "C:\\bin"].join(";"));
		const inPath = path.join("C:\\bin", "uv.cmd");
		disk.paths.add(inPath);
		expect(findExecutable("uv")).toBe(inPath);

		const extra = path.join("D:\\extra", "rg.exe");
		disk.paths.add(extra);
		expect(findExecutable("rg", ["D:\\extra"])).toBe(extra);
		expect(findExecutable("nothing")).toBeNull();
	});
});

describe("killProcessGracefully", () => {
	it("skips the force kill of a process that exited while it was asked to stop", async () => {
		mockPlatform("linux");
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const child = Object.assign(new EventEmitter(), {
			pid: 4242,
			killed: false,
			kill: vi.fn(() => {
				child.emit("exit", 0);
				return true;
			}),
		});
		killProcessGracefully(child as unknown as ChildProcess, { timeoutMs: 100, debug: true, debugPrefix: "[test]" });
		await vi.advanceTimersByTimeAsync(100);
		expect(child.kill).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledWith("[test]", "Process already exited, skipping force kill");
		warn.mockRestore();
	});
});

describe("readAutomountRoot", () => {
	it("reads /etc/wsl.conf from the disk by default", () => {
		expect(readAutomountRoot()).toBe("/mnt/");
		disk.wslConf = "[automount]\nroot = /win\n";
		expect(readAutomountRoot()).toBe("/win/");
	});
});
