/**
 * The Python setup on a simulated machine: real folders in a temporary
 * directory, and a scripted Python whose steps (venv, presence check, a
 * no-op run, ensurepip, pip install) change that disk as the real one would.
 */

import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** What one Python step does: exit code, output, or no end at all. */
interface Step {
	code?: number;
	stdout?: string;
	stderr?: string;
	/** Fail to start, with this message. */
	error?: string;
	/** Never end on its own. */
	hang?: boolean;
	/** The kill of a hung step throws. */
	killThrows?: boolean;
	/** Run on start (writes the disk). */
	effect?: () => void;
}

const h = vi.hoisted(() => ({
	os: "linux" as "linux" | "win",
	packaged: false,
	userData: "",
	command: "python3" as string | null,
	bundled: null as string | null,
	executable: "" as string | (() => string),
	steps: {} as Record<string, Array<Record<string, unknown>> | undefined>,
	spawns: [] as Array<{ command: string; args: string[]; stdin: string }>,
	spawnThrows: false,
	quitHandlers: [] as Array<() => void>,
}));

vi.mock("../platform", () => ({
	isWindows: () => h.os === "win",
	isLinux: () => h.os === "linux",
	getPathDelimiter: () => (h.os === "win" ? ";" : ":"),
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return h.packaged;
		},
		getPath: () => h.userData,
		on: (event: string, handler: () => void) => {
			if (event === "will-quit") h.quitHandlers.push(handler);
		},
	},
}));

vi.mock("../python-detector", () => ({
	findPythonCommand: () => h.command,
	getBundledPythonPath: () => h.bundled,
}));

/** Which step a spawn is, by its arguments. */
function stepOf(args: string[]): string {
	if (args[0] === "-") return "check";
	if (args[0] === "-c") return "runs";
	if (args[1] === "venv") return "venv";
	if (args[1] === "ensurepip") return "ensurepip";
	return "pip";
}

vi.mock("node:child_process", async (orig) => {
	const real = await orig<typeof import("node:child_process")>();
	const spawn = (command: string, args: string[]) => {
		if (h.spawnThrows) throw new Error("spawn EMFILE");
		const record = { command, args, stdin: "" };
		h.spawns.push(record);
		const queue = h.steps[stepOf(args)];
		const step = (queue && queue.length > 1 ? queue.shift() : queue?.[0]) ?? { code: 0 };
		const proc = new EventEmitter() as EventEmitter & Record<string, unknown>;
		proc.stdout = new EventEmitter();
		proc.stderr = new EventEmitter();
		proc.stdin = { write: (text: string) => (record.stdin += text), end: () => undefined };
		proc.kill = () => {
			if (step.killThrows) throw new Error("already dead");
			setImmediate(() => proc.emit("close", null));
			return true;
		};
		setImmediate(() => {
			if (step.error) return void proc.emit("error", new Error(step.error as string));
			(step.effect as (() => void) | undefined)?.();
			if (step.stdout) (proc.stdout as EventEmitter).emit("data", Buffer.from(step.stdout as string));
			if (step.stderr) (proc.stderr as EventEmitter).emit("data", Buffer.from(step.stderr as string));
			if (!step.hang) proc.emit("close", step.code ?? 0);
		});
		return proc;
	};
	const execSync = (command: string) => {
		h.spawns.push({ command, args: [], stdin: "" });
		return typeof h.executable === "function" ? h.executable() : `${h.executable}\n`;
	};
	const mod = { ...real, spawn, execSync };
	return { ...mod, default: mod };
});

const { PythonEnvManager, pythonEnvManager, getConfiguredPythonPath } = await import("../python-env-manager");

type Manager = InstanceType<typeof PythonEnvManager>;

let root: string;
let source: string;
let systemPython: string;

const venv = () => (h.packaged ? path.join(h.userData, "python-venv") : path.join(source, ".venv"));
const venvPython = () =>
	h.os === "win" ? path.join(venv(), "Scripts", "python.exe") : path.join(venv(), "bin", "python");

/** What `python -m venv` leaves: the folder, and its interpreter unless told otherwise. */
function makeVenv(withInterpreter = true): void {
	mkdirSync(path.dirname(venvPython()), { recursive: true });
	if (withInterpreter) writeFileSync(venvPython(), "");
}

const steps = (name: string, ...list: Step[]) => {
	h.steps[name] = list as Array<Record<string, unknown>>;
};
const ran = (name: string) => h.spawns.filter((s) => s.args.length && stepOf(s.args) === name);

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "wp-pyenv-"));
	source = path.join(root, "backend");
	mkdirSync(source);
	writeFileSync(path.join(source, "requirements.txt"), "claude-agent-sdk\n");
	systemPython = path.join(root, "python3");
	writeFileSync(systemPython, "");
	h.os = "linux";
	h.packaged = false;
	h.userData = path.join(root, "userData");
	h.command = "python3";
	h.bundled = null;
	h.executable = systemPython;
	h.spawns = [];
	h.spawnThrows = false;
	h.steps = { venv: [{ effect: () => makeVenv() }] };
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe("setting up a development venv", () => {
	it("creates the venv with the system Python, installs the requirements, and reports ready", async () => {
		steps("check", { code: 1 }, { code: 0 });
		steps("pip", {
			stdout: "Collecting dotenv\nInstalling collected packages: dotenv\nSuccessfully installed dotenv\n",
		});
		steps("venv", {
			effect: () => {
				makeVenv();
				mkdirSync(path.join(source, ".venv", "lib", "python3.13"), { recursive: true });
			},
		});
		const m = new PythonEnvManager();
		const statuses: string[] = [];
		m.on("status", (s: string) => statuses.push(s));
		const ready = vi.fn();
		m.on("ready", ready);
		const status = await m.initialize(source);
		expect(status).toEqual({
			ready: true,
			pythonPath: venvPython(),
			sitePackagesPath: path.join(source, ".venv", "lib", "python3.13", "site-packages"),
			venvExists: true,
			depsInstalled: true,
			usingBundledPackages: false,
		});
		expect(ready).toHaveBeenCalledWith(venvPython());
		expect(statuses).toEqual([
			"Creating Python virtual environment...",
			"Installing Python dependencies (this may take a minute)...",
			"Installing collected packages: dotenv",
			"Successfully installed dotenv",
			"Dependencies installed successfully",
		]);
		const venvRun = ran("venv")[0];
		expect(venvRun).toMatchObject({ command: systemPython, args: ["-m", "venv", path.join(source, ".venv")] });
		expect(ran("check")[0].stdin).toContain('mods = ["claude_agent_sdk","dotenv","faster_whisper"]');
		expect(ran("pip")[0].args).toEqual(["-m", "pip", "install", "-r", path.join(source, "requirements.txt")]);
		expect(ran("ensurepip")).toHaveLength(1);

		expect(m.isEnvReady()).toBe(true);
		expect(m.getPythonPath()).toBe(venvPython());
		expect(m.getSitePackagesPath()).toBe(status.sitePackagesPath);
		expect(m.isUsingBundledPackages()).toBe(false);
		expect(m.getPythonEnv().PYTHONPATH).toBe(status.sitePackagesPath);

		h.spawns = [];
		expect(await m.initialize(source)).toMatchObject({ ready: true, depsInstalled: true });
		expect(h.spawns).toEqual([]);
	});

	it("uses a venv that already has its packages as is", async () => {
		makeVenv();
		steps("check", { code: 0 });
		const m = new PythonEnvManager();
		const status = await m.initialize(source);
		expect(status.ready).toBe(true);
		expect(status.sitePackagesPath).toBe(path.join(source, ".venv", "lib", "python3.12", "site-packages"));
		expect(ran("venv")).toEqual([]);
		expect(ran("pip")).toEqual([]);
	});

	it("falls back on python3.12 when the venv's lib folder cannot be listed", async () => {
		makeVenv();
		writeFileSync(path.join(source, ".venv", "lib"), "not a folder");
		steps("check", { code: 0 });
		const status = await new PythonEnvManager().initialize(source);
		expect(status.sitePackagesPath).toBe(path.join(source, ".venv", "lib", "python3.12", "site-packages"));
	});

	it("lays the venv out as Windows does", async () => {
		h.os = "win";
		steps("check", { code: 0 });
		const m = new PythonEnvManager();
		const status = await m.initialize(source);
		expect(status.pythonPath).toBe(path.join(source, ".venv", "Scripts", "python.exe"));
		expect(status.sitePackagesPath).toBe(path.join(source, ".venv", "Lib", "site-packages"));
	});

	it("puts the venv of a packaged app without bundled packages in the user data folder", async () => {
		h.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: path.join(root, "resources"), configurable: true });
		steps("check", { code: 0 });
		const status = await new PythonEnvManager().initialize(source);
		expect(status.pythonPath).toBe(path.join(h.userData, "python-venv", "bin", "python"));
	});

	it("resolves the command the detector found to its interpreter", async () => {
		h.command = "py -3";
		steps("check", { code: 0 });
		await new PythonEnvManager().initialize(source);
		expect(h.spawns[0].command).toBe('py -3 -c "import sys; print(sys.executable)"');
		expect(ran("venv")[0].command).toBe(systemPython);
	});

	it("uses the bundled interpreter directly", async () => {
		h.command = systemPython;
		h.bundled = systemPython;
		steps("check", { code: 0 });
		await new PythonEnvManager().initialize(source);
		expect(h.spawns[0]).toMatchObject({ command: systemPython, args: ["-m", "venv", path.join(source, ".venv")] });
	});

	it("waits for the setup already running instead of starting a second one", async () => {
		steps("check", { code: 0 });
		const m = new PythonEnvManager();
		const [first, second] = await Promise.all([m.initialize(source), m.initialize(source)]);
		expect(second).toEqual(first);
		expect(ran("venv")).toHaveLength(1);
	});
});

describe("reporting a setup that cannot finish", () => {
	it("says that Python is missing, in development and in a packaged app", async () => {
		h.command = null;
		const m = new PythonEnvManager();
		const errors: string[] = [];
		m.on("error", (e: string) => errors.push(e));
		let status = await m.initialize(source);
		expect(status).toMatchObject({ ready: false, venvExists: false });
		expect(status.error).toMatch(/^Python 3\.12\+ not found/);
		expect(errors).toEqual([status.error]);

		h.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: path.join(root, "resources"), configurable: true });
		status = await new PythonEnvManager().initialize(source);
		expect(status.error).toMatch(/^Python not found\. The bundled Python may be corrupted/);
	});

	it("says so when the detected interpreter cannot be resolved, or does not exist", async () => {
		h.executable = () => {
			throw new Error("not found");
		};
		expect((await new PythonEnvManager().initialize(source)).error).toMatch(/^Python 3\.12\+ not found/);

		h.executable = path.join(root, "gone-python");
		expect((await new PythonEnvManager().initialize(source)).error).toBe(
			`Le binaire Python détecté n'existe pas : ${path.join(root, "gone-python")}\nCorrigez votre installation Python ou votre PATH système.`,
		);
	});

	it("passes on why the venv could not be created, or could not start", async () => {
		steps("venv", { code: 1, stderr: "Error: ensurepip is not available" });
		expect((await new PythonEnvManager().initialize(source)).error).toBe(
			"Failed to create virtual environment: Error: ensurepip is not available",
		);

		steps("venv", { error: "spawn EACCES" });
		expect((await new PythonEnvManager().initialize(source)).error).toBe(
			"Failed to create virtual environment: spawn EACCES",
		);
	});

	it("gives up on a venv creation that hangs", async () => {
		steps("venv", { hang: true, killThrows: true });
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const m = new PythonEnvManager();
		const status = m.initialize(source);
		while (ran("venv").length === 0) await new Promise((r) => setImmediate(r));
		await new Promise((r) => setImmediate(r));
		vi.advanceTimersByTime(120_000);
		expect((await status).error).toBe(
			"Virtual environment creation timed out. This may indicate a system issue.",
		);
	});

	it("retries a fresh venv without interpreter once from a clean folder, then names the missing file", async () => {
		steps("venv", { effect: () => makeVenv(false) }, { effect: () => makeVenv() });
		steps("check", { code: 0 });
		expect((await new PythonEnvManager().initialize(source)).ready).toBe(true);
		expect(ran("venv").map((s) => s.args[2])).toEqual([path.join(source, ".venv"), "--clear"]);

		rmSync(path.join(source, ".venv"), { recursive: true, force: true });
		h.spawns = [];
		steps("venv", { effect: () => makeVenv(false) });
		const status = await new PythonEnvManager().initialize(source);
		expect(status.error).toBe(
			`Python not found in virtual environment: ${venvPython()} is missing after creating ${path.join(source, ".venv")}.`,
		);
		expect(ran("venv")).toHaveLength(2);
	});

	it("points a Windows user at the Store Python redirect when the interpreter never appears", async () => {
		h.os = "win";
		makeVenv(false);
		steps("venv", { effect: () => makeVenv(false) });
		const status = await new PythonEnvManager().initialize(source);
		expect(status.error).toContain("If Python comes from the Microsoft Store");
		expect(ran("venv")).toHaveLength(1);
	});

	it("rebuilds a venv whose interpreter no longer starts, and reports a rebuild that fails", async () => {
		makeVenv();
		steps("check", { code: 1 }, { code: 0 });
		steps("runs", { code: 1 });
		expect((await new PythonEnvManager().initialize(source)).ready).toBe(true);
		expect(ran("venv")[0].args).toEqual(["-m", "venv", "--clear", path.join(source, ".venv")]);

		h.spawns = [];
		steps("check", { code: 1 });
		steps("runs", { error: "ENOENT" });
		steps("venv", { code: 1, stderr: "no space left" });
		const status = await new PythonEnvManager().initialize(source);
		expect(status).toMatchObject({ ready: false, venvExists: false, error: "Failed to create virtual environment: no space left" });
	});

	it("reports a failed pip install with its output, and a missing requirements file", async () => {
		makeVenv();
		steps("check", { code: 1 });
		steps("ensurepip", { code: 1, stderr: "ensurepip disabled" });
		steps("pip", { code: 1, stdout: "ERROR: No matching distribution" });
		let status = await new PythonEnvManager().initialize(source);
		expect(status).toEqual({
			ready: false,
			pythonPath: venvPython(),
			sitePackagesPath: null,
			venvExists: true,
			depsInstalled: false,
			usingBundledPackages: false,
			error: "Failed to install dependencies: ERROR: No matching distribution",
		});

		steps("ensurepip", { error: "EPERM" });
		steps("pip", { code: 1, stderr: "Permission denied" });
		status = await new PythonEnvManager().initialize(source);
		expect(status.error).toBe("Failed to install dependencies: Permission denied");

		steps("pip", { error: "EPERM" });
		status = await new PythonEnvManager().initialize(source);
		expect(status.error).toBe("Failed to install dependencies: EPERM");

		rmSync(path.join(source, "requirements.txt"));
		status = await new PythonEnvManager().initialize(source);
		expect(status.error).toBe("requirements.txt not found");
	});

	it("reads a presence check that fails to start, or hangs, as missing packages", async () => {
		makeVenv();
		steps("check", { error: "EACCES" }, { hang: true, killThrows: true }, { code: 0 });
		steps("runs", { code: 0 });
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const m = new PythonEnvManager();
		const status = m.initialize(source);
		while (ran("pip").length === 0) {
			await new Promise((r) => setImmediate(r));
			vi.advanceTimersByTime(15_000);
		}
		expect((await status).ready).toBe(true);
		expect(ran("check")).toHaveLength(1);

		h.spawns = [];
		const second = new PythonEnvManager().initialize(source);
		while (ran("pip").length === 0) {
			await new Promise((r) => setImmediate(r));
			vi.advanceTimersByTime(15_000);
		}
		expect((await second).ready).toBe(true);
	});

	it("reads a slow no-op run as a working interpreter", async () => {
		makeVenv();
		steps("check", { code: 1 });
		steps("runs", { hang: true, killThrows: true });
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const status = new PythonEnvManager().initialize(source);
		while (ran("runs").length === 0) await new Promise((r) => setImmediate(r));
		await new Promise((r) => setImmediate(r));
		vi.advanceTimersByTime(30_000);
		expect((await status).ready).toBe(true);
		expect(ran("venv")).toEqual([]);
	});

	it("turns an unexpected failure into a status, and a presence check that cannot spawn into missing packages", async () => {
		makeVenv();
		h.spawnThrows = true;
		const status = await new PythonEnvManager().initialize(source);
		expect(status).toMatchObject({ ready: false, venvExists: true, error: "spawn EMFILE" });

		h.spawnThrows = false;
		const m = new PythonEnvManager();
		await m.initialize(source);
		h.spawnThrows = true;
		expect(await m.getStatus()).toMatchObject({ venvExists: true, depsInstalled: false });
		h.spawnThrows = false;
		const raw = new PythonEnvManager();
		const thrown = vi.spyOn(raw as unknown as { venvExists: () => boolean }, "venvExists").mockImplementationOnce(() => {
			throw "disk gone";
		});
		expect((await raw.initialize(source)).error).toBe("disk gone");
		thrown.mockRestore();
	});
});

describe("packaged app with bundled packages", () => {
	function bundle(...modules: string[]): string {
		const resources = path.join(root, "resources");
		const site = path.join(resources, "python-site-packages");
		for (const mod of modules) {
			if (mod.endsWith(".py")) {
				mkdirSync(site, { recursive: true });
				writeFileSync(path.join(site, mod), "");
			} else {
				mkdirSync(path.join(site, mod), { recursive: true });
				writeFileSync(path.join(site, mod, "__init__.py"), "");
			}
		}
		Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });
		return site;
	}

	beforeEach(() => {
		h.packaged = true;
		h.bundled = path.join(root, "resources", "python", "bin", "python3");
	});

	it("runs on the bundled Python and site-packages without any install", async () => {
		const site = bundle("claude_agent_sdk", "dotenv", "pydantic_core", "faster_whisper", "secretstorage");
		writeFileSync(path.join(site, ".bundled"), "");
		const m = new PythonEnvManager();
		const status = await m.initialize(source);
		expect(status).toEqual({
			ready: true,
			pythonPath: h.bundled,
			sitePackagesPath: site,
			venvExists: false,
			depsInstalled: true,
			usingBundledPackages: true,
		});
		expect(h.spawns).toEqual([]);
		expect(m.isUsingBundledPackages()).toBe(true);
		expect(await m.getStatus()).toEqual(status);
		expect(console.warn).not.toHaveBeenCalledWith(expect.stringContaining("Optional package missing"));
	});

	it("warns about a missing optional package on Linux, and asks Windows for pywintypes", async () => {
		const site = bundle("claude_agent_sdk", "dotenv", "pydantic_core", "faster_whisper");
		expect((await new PythonEnvManager().initialize(source)).usingBundledPackages).toBe(true);
		expect(console.warn).toHaveBeenCalledWith(
			`[PythonEnvManager] Optional package missing: secretstorage at ${path.join(site, "secretstorage")}`,
		);

		h.os = "win";
		steps("check", { code: 0 });
		expect((await new PythonEnvManager().initialize(source)).usingBundledPackages).toBe(false);
		bundle("pywintypes.py");
		expect((await new PythonEnvManager().initialize(source)).usingBundledPackages).toBe(true);
	});

	it("falls back on a venv when a package or the bundled interpreter is missing", async () => {
		steps("check", { code: 0 });
		bundle("claude_agent_sdk", "dotenv", "pydantic_core");
		expect((await new PythonEnvManager().initialize(source)).usingBundledPackages).toBe(false);

		bundle("faster_whisper");
		h.bundled = null;
		expect((await new PythonEnvManager().initialize(source)).usingBundledPackages).toBe(false);
	});
});

describe("status, quitting and the shared manager", () => {
	it("reports the venv and its packages before any setup", async () => {
		const m = new PythonEnvManager();
		expect(await m.getStatus()).toEqual({
			ready: false,
			pythonPath: null,
			sitePackagesPath: null,
			venvExists: false,
			depsInstalled: false,
			usingBundledPackages: false,
		});
		(m as unknown as { autoBuildSourcePath: string }).autoBuildSourcePath = source;
		expect(await m.getStatus()).toMatchObject({ venvExists: false });
		makeVenv();
		steps("check", { code: 0 });
		expect(await m.getStatus()).toMatchObject({ venvExists: true, depsInstalled: true, ready: false });
	});

	it("starts nothing once the app quits, and still answers", async () => {
		makeVenv();
		const m: Manager = new PythonEnvManager();
		m.cleanup();
		const status = await m.initialize(source);
		expect(h.spawns).toEqual([]);
		expect(status).toMatchObject({ ready: false, error: "Failed to install dependencies" });

		rmSync(path.join(source, ".venv"), { recursive: true, force: true });
		expect((await m.initialize(source)).error).toBe("Failed to create virtual environment");
	});

	it("cleans up the shared manager on quit, and prefers its venv over the system Python", async () => {
		expect(h.quitHandlers).toHaveLength(1);
		h.command = null;
		expect(getConfiguredPythonPath()).toBe("python");
		h.command = "python3.13";
		expect(getConfiguredPythonPath()).toBe("python3.13");

		steps("check", { code: 0 });
		await pythonEnvManager.initialize(source);
		expect(getConfiguredPythonPath()).toBe(venvPython());
		(pythonEnvManager as unknown as { pythonPath: null }).pythonPath = null;
		expect(getConfiguredPythonPath()).toBe("python3.13");
		h.quitHandlers[0]();
		h.spawns = [];
		(pythonEnvManager as unknown as { isReady: boolean }).isReady = false;
		await pythonEnvManager.initialize(source);
		expect(h.spawns).toEqual([]);
	});
});
