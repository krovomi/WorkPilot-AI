// @vitest-environment node
/**
 * The JEV key store of the app: one store, in the app's data folder, guarded
 * by the app's secret storage.
 */
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({ getPath: vi.fn(() => "/user-data") }));
vi.mock("electron", () => ({ app: { getPath: world.getPath } }));
vi.mock("../secret-storage", () => ({
	guardedSafeStorage: { isEncryptionAvailable: () => false, encryptString: vi.fn(), decryptString: vi.fn() },
}));

import { JevSecretStore } from "./secret-store";
import { getJevService } from "./service";

describe("getJevService", () => {
	it("keeps one store in the app's data folder", () => {
		const service = getJevService();
		expect(service).toBeInstanceOf(JevSecretStore);
		expect(getJevService()).toBe(service);
		expect(world.getPath).toHaveBeenCalledTimes(1);
		expect(world.getPath).toHaveBeenCalledWith("userData");
		expect((service as unknown as { path: string }).path).toBe(join("/user-data", "jev-secret.json"));
		expect(service.getStatus()).toEqual({ configured: false, secureStorageAvailable: false });
	});
});
