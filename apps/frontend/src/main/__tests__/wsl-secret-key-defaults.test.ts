/**
 * @vitest-environment node
 *
 * The WSL secrets key with its real wiring (wsl-secret-key.ts): Windows
 * PowerShell found under the automount root, DPAPI called through it, and
 * the key file in the app's profile, created owner-only and once. Outside
 * WSL nothing is read. DPAPI is a stand-in here: PowerShell's stdin is read
 * and answered as DPAPI would, wrapped by a marker.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ wsl: true, root: "", userData: "", calls: [] as string[] }));

vi.mock("electron", () => ({ app: { getPath: () => world.userData } }));
vi.mock("../platform/wsl", () => ({
	detectWsl: () => world.wsl,
	readAutomountRoot: () => world.root,
}));
vi.mock("node:child_process", async () => {
	const { EventEmitter } = await import("node:events");
	return {
		execFile: (
			file: string,
			_args: string[],
			_options: unknown,
			callback: (error: Error | null, stdout: string) => void,
		) => {
			world.calls.push(file);
			if (file.endsWith("throws.exe")) throw new Error("ENOEXEC");
			const stdin = Object.assign(new EventEmitter(), {
				end: (input: string) => {
					if (file.endsWith("closed.exe")) {
						stdin.emit("error", new Error("EPIPE"));
						return;
					}
					const [mode, data] = input.trim().split("\n");
					const bytes = Buffer.from(data, "base64");
					const out = mode === "protect" ? Buffer.concat([Buffer.from("dpapi:"), bytes]) : bytes.subarray(6);
					setImmediate(() => callback(null, out.toString("base64")));
				},
			});
			return { stdin };
		},
	};
});

type Module = typeof import("../wsl-secret-key");
// The test setup stubs loadWslSecretKey for every other suite.
const { loadWslSecretKey, runDpapi, WSL_KEY_FILE } = await vi.importActual<Module>("../wsl-secret-key");

let dir: string;

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "wsl-key-defaults-"));
	world.wsl = true;
	world.root = path.join(dir, "mnt");
	world.userData = path.join(dir, "profile");
	world.calls = [];
	const powershell = path.join(world.root, "c", "Windows", "System32", "WindowsPowerShell", "v1.0");
	mkdirSync(powershell, { recursive: true });
	writeFileSync(path.join(powershell, "powershell.exe"), "", "utf-8");
	mkdirSync(world.userData);
});

afterEach(() => {
	rmSync(dir, { recursive: true, force: true });
});

describe("the key with its real wiring", () => {
	it("is created once in the profile, then read back through DPAPI", async () => {
		const created = await loadWslSecretKey({ create: true });
		expect(created).toHaveLength(32);
		const file = path.join(world.userData, WSL_KEY_FILE);
		// What is on disk is DPAPI's blob, not the key.
		expect(Buffer.from(readFileSync(file, "utf8"), "base64").subarray(0, 6).toString()).toBe("dpapi:");
		// A WSL path: "/" whatever the OS running the test.
		expect(world.calls[0]).toBe(`${world.root}/c/Windows/System32/WindowsPowerShell/v1.0/powershell.exe`);
		const again = await loadWslSecretKey({ create: true });
		expect(again?.equals(created as Buffer)).toBe(true);
	});

	it("is nothing when the profile folder cannot hold the file", async () => {
		rmSync(world.userData, { recursive: true });
		expect(await loadWslSecretKey({ create: true })).toBeNull();
		expect(existsSync(world.userData)).toBe(false);
	});

	it("is never looked for outside WSL", async () => {
		world.wsl = false;
		expect(await loadWslSecretKey({ create: true })).toBeNull();
		expect(world.calls).toEqual([]);
	});
});

describe("runDpapi", () => {
	it("is null when PowerShell cannot even be started", async () => {
		expect(await runDpapi(path.join(dir, "throws.exe"), "protect", Buffer.from("x"))).toBeNull();
	});

	it("is null when PowerShell closes its input before reading it", async () => {
		expect(await runDpapi(path.join(dir, "closed.exe"), "protect", Buffer.from("x"))).toBeNull();
	});
});
