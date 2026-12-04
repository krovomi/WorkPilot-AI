// @vitest-environment node
/**
 * The backend source of the packaged app: the one shipped in its resources,
 * unless an update put a complete source in the user's data folder. Real
 * folders; Electron is a stand-in.
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ userData: "" }));
vi.mock("electron", () => ({
	app: { isPackaged: true, getPath: () => world.userData, getAppPath: () => "/app" },
}));

import { getEffectiveSourcePath } from "../updater/path-resolver";

const resources = path.join(path.sep, "opt", "WorkPilot", "resources");

beforeEach(() => {
	world.userData = mkdtempSync(path.join(tmpdir(), "path-resolver-"));
	Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });
});

afterEach(() => {
	rmSync(world.userData, { recursive: true, force: true });
});

describe("getEffectiveSourcePath, packaged", () => {
	it("uses the backend shipped in the app's resources", () => {
		expect(getEffectiveSourcePath()).toBe(path.join(resources, "backend"));
	});

	it("uses an updated source in the user's data folder only when it is complete", () => {
		const override = path.join(world.userData, "backend-source");
		mkdirSync(path.join(override, "runners"), { recursive: true });
		expect(getEffectiveSourcePath()).toBe(path.join(resources, "backend"));
		writeFileSync(path.join(override, "runners", "spec_runner.py"), "");
		expect(getEffectiveSourcePath()).toBe(override);
	});
});
