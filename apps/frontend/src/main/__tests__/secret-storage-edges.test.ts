/**
 * @vitest-environment node
 *
 * secret-storage.ts at its edges: asked before Electron is ready, a keyring
 * probe that throws, several encryptions timing out together (one warning),
 * the caches of decrypted and encrypted values capped, a value decrypted once
 * for two files, and a status listener that unsubscribes.
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fakeEncrypted, sharedFakeSafeStorage } from "../../__tests__/helpers/fake-safe-storage";

const h = vi.hoisted(() => ({
	ready: true,
	probe: "answer" as "answer" | "throw",
	encryptHangs: false,
	linux: false,
}));

vi.mock("electron", async () => {
	const { sharedFakeSafeStorage } = await import("../../__tests__/helpers/fake-safe-storage");
	const fake = sharedFakeSafeStorage().safeStorage;
	return {
		app: { isReady: () => h.ready },
		safeStorage: {
			...fake,
			isAsyncEncryptionAvailable: async () => {
				if (h.probe === "throw") throw new Error("no Secret Service");
				return fake.isAsyncEncryptionAvailable();
			},
			encryptStringAsync: (value: string) =>
				h.encryptHangs ? new Promise<never>(() => undefined) : fake.encryptStringAsync(value),
			decryptStringAsync: (value: Buffer) => fake.decryptStringAsync(value),
			decryptString: (value: Buffer) => fake.decryptString(value),
			encryptString: (value: string) => fake.encryptString(value),
			isEncryptionAvailable: () => fake.isEncryptionAvailable(),
		},
	};
});

vi.mock("../platform", async (importOriginal) => ({
	...(await importOriginal<typeof import("../platform")>()),
	isLinux: () => h.linux,
}));

const fake = sharedFakeSafeStorage();

async function load() {
	vi.resetModules();
	return import("../secret-storage");
}

let dir: string;

beforeEach(() => {
	fake.reset();
	h.ready = true;
	h.probe = "answer";
	h.encryptHangs = false;
	h.linux = false;
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	dir = mkdtempSync(path.join(tmpdir(), "secret-storage-edges-"));
});

afterEach(() => {
	vi.useRealTimers();
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

describe("before the keyring is known", () => {
	it("says no encryption before Electron is ready, without asking safeStorage", async () => {
		h.ready = false;
		const storage = await load();
		const probe = vi.spyOn(fake.safeStorage, "isEncryptionAvailable");
		expect(storage.guardedSafeStorage.isEncryptionAvailable()).toBe(false);
		expect(probe).not.toHaveBeenCalled();
	});

	it("treats a probe that throws as no keyring", async () => {
		h.probe = "throw";
		let storage = await load();
		await expect(storage.asyncEncryptionUsable()).resolves.toBe(false);

		storage = await load();
		await storage.initSecretStorage();
		expect(storage.getSecureStorageStatus().protection).toBeNull();
		expect(storage.encryptSecret("sk-test-0000")).toBe("sk-test-0000");
	});
});

describe("with the keyring", () => {
	it("warns once when several encryptions time out together (Linux bounds each call)", async () => {
		h.linux = true;
		const storage = await load();
		await storage.initSecretStorage();
		h.encryptHangs = true;
		vi.useFakeTimers();
		const prepared = storage.prepareSecrets(["sk-test-0001", "sk-test-0002"]);
		await vi.advanceTimersByTimeAsync(storage.KEYRING_TIMEOUT_MS * 2);
		await prepared;
		const stalled = vi.mocked(console.warn).mock.calls.filter(([text]) => String(text).includes("did not answer"));
		expect(stalled).toHaveLength(1);
		await expect(storage.asyncEncryptionUsable()).resolves.toBe(false);
	});

	it("keeps its caches bounded, and still answers every value", async () => {
		const storage = await load();
		await storage.initSecretStorage();
		const values = Array.from({ length: 300 }, (_, i) => `sk-test-${String(i).padStart(4, "0")}`);

		await storage.prepareSecrets(values);
		const encrypted = values.map((value) => storage.encryptSecret(value));
		expect(encrypted.every((value) => storage.isEncryptedSecret(value))).toBe(true);
		expect(encrypted.map((value) => storage.decryptSecret(value))).toEqual(values);

		// Written synchronously, past the cap too.
		const more = Array.from({ length: 300 }, (_, i) => `sk-test-sync-${i}`);
		expect(more.map((value) => storage.decryptSecret(storage.encryptSecret(value)))).toEqual(more);
	});

	it("decrypts a value shared by two files once", async () => {
		const a = path.join(dir, "a.json");
		const b = path.join(dir, "b.json");
		writeFileSync(a, JSON.stringify({ key: fakeEncrypted("sk-test-0003") }));
		writeFileSync(b, JSON.stringify({ key: fakeEncrypted("sk-test-0003") }));
		const storage = await load();
		await storage.initSecretStorage([a, b]);
		expect(fake.calls.decrypt).toBe(1);
		expect(storage.decryptSecret(fakeEncrypted("sk-test-0003"))).toBe("sk-test-0003");
	});

	it("stops telling a listener that unsubscribed", async () => {
		const storage = await load();
		const heard: unknown[] = [];
		const unsubscribe = storage.onSecureStorageStatusChange((status) => heard.push(status));
		storage.setReadableSecrets("/p/.workpilot/.env", ["GITHUB_TOKEN"]);
		expect(heard).toHaveLength(1);
		unsubscribe();
		storage.setReadableSecrets("/p/.workpilot/.env", []);
		expect(heard).toHaveLength(1);
	});
});
