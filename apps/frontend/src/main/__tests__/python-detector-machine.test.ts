/**
 * Finding and checking the Python the backend runs with, on a simulated
 * machine: what each command answers to `--version` is scripted, the bundled
 * interpreter and the virtual environments are real files in a temp folder.
 */
import type * as fs from "node:fs";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	windows: false,
	packaged: false,
	/** What `<command> --version` prints; a missing command throws. */
	versions: {} as Record<string, string>,
	homebrew: null as string | null,
	notExecutable: new Set<string>(),
	ran: [] as string[],
}));

function versionOf(command: string): string {
	h.ran.push(command);
	const answer = h.versions[command];
	if (answer === undefined) throw new Error(`${command}: not found`);
	return answer;
}

vi.mock("node:child_process", () => ({
	execSync: (command: string) => Buffer.from(versionOf(command.replace(/ --version$/, ""))),
	execFileSync: (command: string, args: string[]) =>
		Buffer.from(versionOf([command, ...args.filter((a) => a !== "--version")].join(" "))),
}));

vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof fs>();
	const accessSync = ((p: fs.PathLike, _mode?: number) => {
		if (h.notExecutable.has(String(p))) throw Object.assign(new Error("EACCES"), { code: "EACCES" });
		// The temp files carry no execute bit: being present is enough here.
		return real.accessSync(p, real.constants.F_OK);
	}) as typeof real.accessSync;
	return { ...real, accessSync, default: { ...real, accessSync } };
});

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return h.packaged;
		},
	},
}));

vi.mock("../platform", () => ({ isWindows: () => h.windows }));

vi.mock("../utils/homebrew-python", () => ({
	findHomebrewPython: (validate: (p: string) => { valid: boolean }) =>
		h.homebrew && validate(h.homebrew).valid ? h.homebrew : null,
}));

import {
	findPythonCommand,
	getBundledPythonPath,
	getValidatedPythonPath,
	parsePythonCommand,
	validatePythonPath,
} from "../python-detector";

let dir: string;
const resourcesPath = process.resourcesPath;

function touch(file: string): string {
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(file, "");
	return file;
}

beforeEach(() => {
	// The native realpath spells out a Windows short name (C:\Users\RUNNER~1):
	// a "~" would be refused as a shell metacharacter before the rules tested here.
	dir = realpathSync.native(mkdtempSync(path.join(tmpdir(), "python-machine-")));
	h.windows = false;
	h.packaged = false;
	h.versions = {};
	h.homebrew = null;
	h.notExecutable.clear();
	h.ran = [];
	Object.defineProperty(process, "resourcesPath", { value: path.join(dir, "resources"), configurable: true });
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	Object.defineProperty(process, "resourcesPath", { value: resourcesPath, configurable: true });
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

describe("the bundled Python", () => {
	it("exists only in a packaged app that ships it", () => {
		touch(path.join(dir, "resources", "python", "python.exe"));
		expect(getBundledPythonPath()).toBeNull();
		h.packaged = true;
		expect(getBundledPythonPath()).toBeNull();
		h.windows = true;
		expect(getBundledPythonPath()).toBe(path.join(dir, "resources", "python", "python.exe"));
	});

	it("is used first when recent enough, else the system one is looked for", () => {
		h.packaged = true;
		const bundled = touch(path.join(dir, "resources", "python", "bin", "python3"));
		h.versions[bundled] = "Python 3.12.4";
		expect(findPythonCommand()).toBe(bundled);

		h.versions[bundled] = "Python 3.11.9";
		h.versions.python3 = "Python 3.13.0";
		expect(findPythonCommand()).toBe("python3");
		expect(console.warn).toHaveBeenCalledWith(
			"[Python] Bundled Python version issue: Python 3.11.9 is too old. Requires Python 3.12.0+ (claude-agent-sdk requirement)",
		);

		h.versions[bundled] = "something else";
		expect(findPythonCommand()).toBe("python3");
		expect(console.warn).toHaveBeenCalledWith("[Python] Bundled Python version issue: Unable to detect Python version");
	});
});

describe("the system Python", () => {
	it("prefers Homebrew's, then python3 and python, else names python3", () => {
		h.homebrew = "/opt/homebrew/bin/python3";
		h.versions["/opt/homebrew/bin/python3"] = "Python 3.12.1";
		expect(findPythonCommand()).toBe("/opt/homebrew/bin/python3");

		h.homebrew = null;
		h.versions.python3 = "Python 3.10.2";
		h.versions.python = "Python 4.0.0";
		expect(findPythonCommand()).toBe("python");
		expect(console.warn).toHaveBeenCalledWith(
			"[Python] python3 version too old: Python 3.10.2 is too old. Requires Python 3.12.0+ (claude-agent-sdk requirement)",
		);

		h.versions = {};
		expect(findPythonCommand()).toBe("python3");
	});

	it("tries the py launcher first on Windows, else names python", () => {
		h.windows = true;
		h.versions.python = "Python 2.7.18";
		h.versions.py = "Python 3.12.0";
		expect(findPythonCommand()).toBe("py");
		expect(h.ran).toEqual(["py -3", "python", "python3", "py"]);

		h.versions = {};
		expect(findPythonCommand()).toBe("python");
	});
});

describe("a Python command", () => {
	it("is split on spaces unless it is a path, quotes removed", () => {
		const spaced = touch(path.join(dir, "with space", "python3"));
		expect(parsePythonCommand(` "${spaced}" `)).toEqual([spaced, []]);
		expect(parsePythonCommand("'py -3'")).toEqual(["py", ["-3"]]);
		expect(parsePythonCommand("/opt/my python/bin/python3")).toEqual(["/opt/my python/bin/python3", []]);
		expect(parsePythonCommand("-m venv/x")).toEqual(["-m", ["venv/x"]]);
		expect(() => parsePythonCommand("   ")).toThrow("Python command cannot be empty");
		expect(() => parsePythonCommand('""')).toThrow("Python command cannot be empty");
	});
});

describe("a Python path from the settings", () => {
	it("is refused when empty, with shell characters, or in an unknown form", () => {
		expect(validatePythonPath("")).toEqual({ valid: false, reason: "Python path is empty or invalid" });
		expect(validatePythonPath("python3; rm -rf ~")).toEqual({ valid: false, reason: "Path contains dangerous shell metacharacters" });
		expect(validatePythonPath("pythonista")).toEqual({ valid: false, reason: "Unrecognized Python path format" });
	});

	it("is a known command only when it answers like Python", () => {
		h.versions["py -3"] = "Python 3.12.0";
		h.versions.python3 = "Python is not installed";
		expect(validatePythonPath("'python3'")).toEqual({ valid: false, reason: "Command 'python3' does not appear to be Python" });
		expect(validatePythonPath("python")).toEqual({ valid: false, reason: "Command 'python' does not appear to be Python" });
		expect(validatePythonPath('"py -3"')).toEqual({ valid: true, sanitizedPath: "py -3" });
	});

	it("is a file only in a known Python location, present, executable and answering like Python", () => {
		expect(validatePythonPath("../venv/bin/python3").reason).toBe("Path contains directory traversal sequences");
		expect(validatePythonPath(path.join(dir, "tools", "python3")).reason).toMatch(/^Path does not match allowed Python locations/);

		const venv = path.join(dir, "project", ".venv", "bin", "python3");
		expect(validatePythonPath(venv).reason).toBe("Python executable does not exist at specified path");
		touch(venv);
		h.notExecutable.add(path.normalize(venv));
		expect(validatePythonPath(venv).reason).toBe("File exists but is not executable");
		h.notExecutable.clear();
		expect(validatePythonPath(venv).reason).toBe("File exists but does not appear to be a Python interpreter");
		h.versions[path.normalize(venv)] = "Python 3.12.3";
		expect(validatePythonPath(venv)).toEqual({ valid: true, sanitizedPath: path.normalize(venv) });

		h.windows = true;
		h.notExecutable.add(path.normalize(venv));
		expect(validatePythonPath(venv).valid).toBe(true);
	});

	it("falls back on the detected Python when missing or refused", () => {
		h.versions.python3 = "Python 3.12.0";
		expect(getValidatedPythonPath(undefined, "Insights")).toBe("python3");
		expect(getValidatedPythonPath("python3", "Insights")).toBe("python3");
		expect(getValidatedPythonPath("/tmp/evil", "Insights")).toBe("python3");
		expect(console.error).toHaveBeenCalledWith(expect.stringMatching(/^\[Insights\] Invalid Python path rejected: Path does not match/));
	});
});
