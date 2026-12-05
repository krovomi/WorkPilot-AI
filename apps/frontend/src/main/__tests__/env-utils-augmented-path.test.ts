/**
 * The augmented PATH given to child processes, against real folders: an extra
 * folder and npm's global bin folder put first, the system folders added to an
 * empty PATH, npm asked once however many callers wait, an empty or failing
 * npm answer, and the Windows fallback to %APPDATA%\npm.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	prefix: "" as string | Error,
	asked: 0,
	syncPrefix: "",
	syncAsked: 0,
}));

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const { promisify: custom } = await import("node:util");
	const execFile = Object.assign(() => undefined, {
		[custom.custom]: async () => {
			h.asked++;
			await new Promise((resolve) => setTimeout(resolve, 5));
			if (h.prefix instanceof Error) throw h.prefix;
			return { stdout: `${h.prefix}\n`, stderr: "" };
		},
	});
	const execFileSync = () => {
		h.syncAsked++;
		return h.syncPrefix;
	};
	return { ...actual, execFile, execFileSync, default: { ...actual, execFile, execFileSync } };
});

let root: string;
const originalPlatform = process.platform;

const setPlatform = (value: NodeJS.Platform) => Object.defineProperty(process, "platform", { value, configurable: true });

async function load() {
	vi.resetModules();
	return import("../env-utils");
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "env-utils-path-"));
	h.prefix = "";
	h.asked = 0;
	h.syncPrefix = "";
	h.syncAsked = 0;
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	setPlatform(originalPlatform);
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe.runIf(process.platform !== "win32")("on macOS and Linux", () => {
	it("puts an extra folder and npm's global bin first, asks npm once, and adds the system folders to an empty PATH", async () => {
		const extra = path.join(root, "tools");
		const npmBin = path.join(root, "npm", "bin");
		mkdirSync(extra);
		mkdirSync(npmBin, { recursive: true });
		h.prefix = path.join(root, "npm");
		vi.stubEnv("PATH", "");
		const envUtils = await load();

		const [env, again] = await Promise.all([envUtils.getAugmentedEnvAsync([extra]), envUtils.getAugmentedEnvAsync()]);
		expect(h.asked).toBe(1);
		const dirs = env.PATH.split(":");
		// Found folders go before the PATH it was given (here only the system folders).
		expect(dirs.indexOf(extra)).toBeLessThan(dirs.indexOf(npmBin));
		expect(dirs.indexOf(npmBin)).toBeLessThan(dirs.indexOf("/sbin"));
		expect(dirs).toEqual(expect.arrayContaining(["/usr/bin", "/bin", "/usr/sbin", "/sbin"]));
		expect(again.PATH.split(":")).toContain(npmBin);

		// The synchronous version reads what the async one found.
		const sync = envUtils.getAugmentedEnv([extra]);
		const syncDirs = sync.PATH.split(":");
		expect(syncDirs.indexOf(extra)).toBeLessThan(syncDirs.indexOf(npmBin));
		expect(syncDirs.indexOf(npmBin)).toBeLessThan(syncDirs.indexOf("/sbin"));
	});

	it("finds no npm folder when npm answers nothing, and asks again once the cache is cleared", async () => {
		const envUtils = await load();
		await envUtils.getAugmentedEnvAsync();
		expect(h.asked).toBe(1);
		await envUtils.getAugmentedEnvAsync();
		expect(h.asked).toBe(1);

		envUtils.clearNpmPrefixCache();
		h.prefix = new Error("npm: not found");
		await envUtils.getAugmentedEnvAsync();
		expect(h.asked).toBe(2);
		expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("Failed to get npm global prefix"));
	});

	it("answers no path for a command found nowhere", async () => {
		vi.stubEnv("PATH", root);
		const envUtils = await load();
		expect(await envUtils.findExecutableAsync("no-such-tool-xyz")).toBeNull();
	});

	it("keeps no empty synchronous npm answer, so the next call asks again", async () => {
		vi.stubEnv("PATH", "/usr/bin:/bin:/usr/sbin:/sbin");
		const envUtils = await load();
		envUtils.getAugmentedEnv();
		envUtils.getAugmentedEnv();
		expect(h.syncAsked).toBe(2);
	});
});

describe("on Windows, when npm cannot be run", () => {
	it("falls back to %APPDATA%\\npm if it exists, and to nothing otherwise", async () => {
		const appData = path.join(root, "Roaming");
		mkdirSync(path.join(appData, "npm"), { recursive: true });
		vi.stubEnv("APPDATA", appData);
		h.prefix = new Error("'npm' is not recognized");
		setPlatform("win32");
		let envUtils = await load();
		const env = await envUtils.getAugmentedEnvAsync();
		// After the machine's own tool folders that exist (Chocolatey on a CI runner).
		expect(env.PATH.split(";")).toContain(path.join(appData, "npm"));
		expect(console.warn).toHaveBeenCalledWith("[env-utils] npm command not found, using default npm path:", path.join(appData, "npm"));

		vi.stubEnv("APPDATA", path.join(root, "elsewhere"));
		envUtils = await load();
		const bare = await envUtils.getAugmentedEnvAsync();
		expect(bare.PATH.split(";")).not.toContain(path.join(root, "elsewhere", "npm"));
		expect(console.warn).toHaveBeenCalledWith(expect.stringContaining("Failed to get npm global prefix"));
	});
});
