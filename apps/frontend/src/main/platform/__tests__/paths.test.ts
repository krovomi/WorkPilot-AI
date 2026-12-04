/**
 * Where each OS keeps the shells and Ollama, the Ollama install command and
 * the command that finds an executable in PATH.
 */
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { getOllamaExecutablePaths, getOllamaInstallCommand, getWhichCommand, getWindowsShellPaths } from "../paths";

const originalPlatform = process.platform;

function mockPlatform(platform: NodeJS.Platform): void {
	Object.defineProperty(process, "platform", { value: platform, writable: true, configurable: true });
}

const home = os.homedir();

afterEach(() => {
	mockPlatform(originalPlatform);
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("getWindowsShellPaths", () => {
	it("has no shell to list outside Windows", () => {
		mockPlatform("linux");
		expect(getWindowsShellPaths()).toEqual({});
	});

	it("lists every shell, under the system root", () => {
		mockPlatform("win32");
		vi.stubEnv("SystemRoot", "D:\\Win");
		const shells = getWindowsShellPaths();
		expect(Object.keys(shells)).toEqual(["powershell", "windowsterminal", "cmd", "gitbash", "cygwin", "msys2", "wsl"]);
		expect(shells.cmd).toEqual([path.join("D:\\Win", "System32", "cmd.exe")]);
		expect(shells.wsl).toEqual([path.join("D:\\Win", "System32", "wsl.exe")]);
		expect(shells.powershell[1]).toBe(path.join("D:\\Win", "System32", "WindowsPowerShell", "v1.0", "powershell.exe"));
	});

	it("falls back to C:\\Windows without a system root", () => {
		mockPlatform("win32");
		vi.stubEnv("SystemRoot", "");
		vi.stubEnv("SYSTEMROOT", "");
		expect(getWindowsShellPaths().cmd).toEqual([path.join("C:\\Windows", "System32", "cmd.exe")]);
		vi.stubEnv("SYSTEMROOT", "E:\\W");
		expect(getWindowsShellPaths().cmd).toEqual([path.join("E:\\W", "System32", "cmd.exe")]);
	});
});

describe("getOllamaExecutablePaths", () => {
	it("looks in the local app data and Program Files on Windows", () => {
		mockPlatform("win32");
		vi.stubEnv("LOCALAPPDATA", "L:\\Local");
		expect(getOllamaExecutablePaths()).toEqual([
			path.join("L:\\Local", "Programs", "Ollama", "ollama.exe"),
			path.join("L:\\Local", "Ollama", "ollama.exe"),
			path.join("C:\\Program Files", "Ollama", "ollama.exe"),
			path.join("C:\\Program Files (x86)", "Ollama", "ollama.exe"),
		]);
	});

	it("builds the local app data folder from the home folder when it is not set", () => {
		mockPlatform("win32");
		vi.stubEnv("LOCALAPPDATA", "");
		expect(getOllamaExecutablePaths()[0]).toBe(path.join(home, "AppData", "Local", "Programs", "Ollama", "ollama.exe"));
	});

	it("looks in Homebrew's folders on macOS", () => {
		mockPlatform("darwin");
		expect(getOllamaExecutablePaths()).toEqual([
			"/usr/local/bin/ollama",
			"/opt/homebrew/bin/ollama",
			path.join(home, ".local", "bin", "ollama"),
		]);
	});

	it("looks in the system and user bin folders on Linux", () => {
		mockPlatform("linux");
		expect(getOllamaExecutablePaths()).toEqual([
			"/usr/local/bin/ollama",
			"/usr/bin/ollama",
			path.join(home, ".local", "bin", "ollama"),
		]);
	});
});

describe("getOllamaInstallCommand", () => {
	it.each([
		["win32", "winget install --id Ollama.Ollama --accept-source-agreements"],
		["darwin", "brew install ollama"],
		["linux", "curl -fsSL https://ollama.com/install.sh | sh"],
	] as const)("names the %s installer", (platform, command) => {
		mockPlatform(platform);
		expect(getOllamaInstallCommand()).toBe(command);
	});
});

describe("getWhichCommand", () => {
	it("is where.exe by its full path on Windows, which elsewhere", () => {
		mockPlatform("win32");
		vi.stubEnv("SystemRoot", "D:\\Win");
		expect(getWhichCommand()).toBe(path.join("D:\\Win", "System32", "where.exe"));
		mockPlatform("darwin");
		expect(getWhichCommand()).toBe("which");
	});
});
