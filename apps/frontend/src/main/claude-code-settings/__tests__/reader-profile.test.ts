// @vitest-environment node
/**
 * The user's Claude Code settings are read from the active Claude profile's
 * folder (a leading `~` is the home folder), and a settings file that holds
 * something other than an object is no settings. Real files; the profile
 * manager, loaded lazily by `require`, is a stand-in put in Node's module
 * cache.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ home: "" }));

vi.mock("node:os", async () => {
	const actual = await vi.importActual<typeof import("node:os")>("node:os");
	const mod = { ...actual, homedir: () => world.home };
	return { ...mod, default: mod };
});

import { readUserGlobalSettings } from "../reader";

const nodeRequire = createRequire(import.meta.url);
const Module = nodeRequire("node:module") as { _extensions: Record<string, unknown> };
const managerFile = path.resolve(__dirname, "..", "..", "claude-profile-manager.ts");

let active: { configDir?: string } | null;
let initialized: boolean;

function settingsIn(dir: string, content: string): void {
	mkdirSync(dir, { recursive: true });
	writeFileSync(path.join(dir, "settings.json"), content);
}

beforeEach(() => {
	world.home = mkdtempSync(path.join(tmpdir(), "claude-settings-"));
	active = null;
	initialized = true;
	vi.stubEnv("CLAUDE_CONFIG_DIR", "");
	// Let `require` find the TypeScript file, then answer it from the cache.
	Module._extensions[".ts"] = Module._extensions[".js"];
	nodeRequire.cache[managerFile] = {
		id: managerFile,
		filename: managerFile,
		loaded: true,
		exports: {
			getClaudeProfileManager: () => ({
				isInitialized: () => initialized,
				getActiveProfile: () => active,
			}),
		},
	} as never;
});

afterEach(() => {
	delete nodeRequire.cache[managerFile];
	delete Module._extensions[".ts"];
	vi.unstubAllEnvs();
	rmSync(world.home, { recursive: true, force: true });
});

describe("readUserGlobalSettings with a Claude profile", () => {
	it("reads the active profile's folder, a leading ~ being the home folder", () => {
		settingsIn(path.join(world.home, "profiles", "work"), JSON.stringify({ model: "from-profile" }));
		active = { configDir: "~/profiles/work" };
		expect(readUserGlobalSettings()).toEqual({ model: "from-profile" });

		const absolute = path.join(world.home, "absolute");
		settingsIn(absolute, JSON.stringify({ model: "absolute" }));
		active = { configDir: absolute };
		expect(readUserGlobalSettings()).toEqual({ model: "absolute" });
	});

	it("falls back on ~/.claude without an initialized manager or a profile folder", () => {
		settingsIn(path.join(world.home, ".claude"), JSON.stringify({ model: "default" }));
		active = { configDir: "~/profiles/work" };
		initialized = false;
		expect(readUserGlobalSettings()).toEqual({ model: "default" });

		initialized = true;
		active = {};
		expect(readUserGlobalSettings()).toEqual({ model: "default" });
	});

	it("reads a settings file that is not an object as no settings", () => {
		for (const content of ["[1, 2]", "42", "null"]) {
			settingsIn(path.join(world.home, ".claude"), content);
			expect(readUserGlobalSettings()).toBeUndefined();
		}
	});
});
