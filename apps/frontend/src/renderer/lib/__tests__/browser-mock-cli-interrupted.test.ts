// @vitest-environment jsdom
/**
 * The browser preview has no CLI to update, no REA to install and no build
 * that was interrupted and no microVM: each answers « absent » or « nothing », never a
 * success it could not have.
 */

import { describe, expect, it } from "vitest";
import type { ElectronAPI } from "../../../shared/types";

describe("browser mock: CLI updates, REA, interrupted builds and microVMs", () => {
	it("answers absent or nothing", async () => {
		// Outside Electron there is no bridge: the mock installs itself.
		Reflect.deleteProperty(window, "electronAPI");
		await import("../browser-mock");
		const api = window.electronAPI as ElectronAPI;
		await expect(api.updateCli("opencode")).resolves.toEqual({
			tool: "opencode",
			success: false,
			error: "not_installed",
		});
		await expect(api.checkRea()).resolves.toMatchObject({ state: "absent" });
		await expect(api.installRea()).resolves.toEqual({ success: false, error: "node_required" });
		await expect(api.getInterruptedTasks()).resolves.toBeNull();
		await expect(api.listInterruptedTasks("p1")).resolves.toEqual([]);
		await expect(api.resolveInterruptedTasks(["t1"])).resolves.toEqual({
			resumed: [],
			waiting: [],
			failed: [],
		});
		const off = api.onInterruptedTasksOffer(() => undefined);
		expect(off()).toBeUndefined();
		await expect(api.getMicrovmStatus()).resolves.toEqual({
			installed: false,
			ready: false,
			version: null,
			vms: 0,
			reason: null,
		});
	});
});
