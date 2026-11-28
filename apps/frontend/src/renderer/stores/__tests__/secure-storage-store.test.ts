/**
 * @vitest-environment jsdom
 */
/** The keyring fix and refresh keep the last known status when the main fails. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { SecureStorageStatus } from "../../../shared/types";
import { useSecureStorageStore } from "../secure-storage-store";

const status = { keyringAvailable: false, secretsAtRisk: true } as unknown as SecureStorageStatus;

beforeEach(() => {
	useSecureStorageStore.setState({ status, dismissed: false });
});

describe("secure storage store", () => {
	it("answers no fix and keeps the status when the fix or the refresh throws", async () => {
		(window as unknown as { electronAPI: unknown }).electronAPI = {
			fixSecureStorage: vi.fn().mockRejectedValue(new Error("dbus")),
			getSecureStorageStatus: vi.fn().mockRejectedValue(new Error("dbus")),
		};
		expect(await useSecureStorageStore.getState().fix()).toBe(false);
		await useSecureStorageStore.getState().refresh();
		expect(useSecureStorageStore.getState().status).toBe(status);
	});

	it("takes the fixed status and says whether the keyring is there now", async () => {
		const fixed = { keyringAvailable: true, secretsAtRisk: false } as unknown as SecureStorageStatus;
		(window as unknown as { electronAPI: unknown }).electronAPI = {
			fixSecureStorage: vi.fn().mockResolvedValue({ success: true, data: fixed }),
			getSecureStorageStatus: vi.fn().mockResolvedValue({ success: false }),
		};
		expect(await useSecureStorageStore.getState().fix()).toBe(true);
		await useSecureStorageStore.getState().refresh();
		expect(useSecureStorageStore.getState().status).toBe(fixed);
	});
});
