/**
 * API profiles, the channels `profile-handlers.test.ts` leaves out: loading,
 * saving, updating and deleting answer the service's failure, a connection
 * test or a model discovery stops on its timeout or on a cancel, and a masked
 * key stands only for the stored key of a profile that has one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	listeners: new Map<string, Handler>(),
	file: { profiles: [] as Record<string, unknown>[], activeProfileId: null as string | null },
	service: {
		loadProfilesFile: vi.fn(),
		createProfile: vi.fn(),
		updateProfile: vi.fn(),
		deleteProfile: vi.fn(),
		testConnection: vi.fn(),
		discoverModels: vi.fn(),
		validateFilePermissions: vi.fn(),
		getProfilesFilePath: () => "/home/u/profiles.json",
		atomicModifyProfiles: vi.fn(),
	},
}));
vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn),
		on: (channel: string, fn: Handler) => h.listeners.set(channel, fn),
	},
}));
vi.mock("../../services/profile", () => h.service);

import { IPC_CHANNELS, MASKED_SECRET } from "../../../shared/constants";
import { registerProfileHandlers } from "../profile-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args) as Promise<unknown>;
const emit = (channel: string, ...args: unknown[]) => h.listeners.get(channel)?.({}, ...args);
const stored = { id: "p1", name: "Work", baseUrl: "https://api.example.com", apiKey: "sk-test-0000", models: {} }; // pragma: allowlist secret

/** A service call that waits for the abort signal it was given. */
function untilAborted() {
	return (_url: string, _key: string, signal: AbortSignal) =>
		new Promise((_resolve, reject) => {
			signal.addEventListener("abort", () => reject(Object.assign(new Error("aborted"), { name: "AbortError" })));
		});
}

beforeEach(() => {
	h.handlers.clear();
	h.listeners.clear();
	for (const fn of Object.values(h.service)) if (vi.isMockFunction(fn)) fn.mockReset();
	h.file = { profiles: [stored], activeProfileId: null };
	h.service.loadProfilesFile.mockImplementation(async () => h.file);
	h.service.validateFilePermissions.mockResolvedValue(undefined);
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	registerProfileHandlers();
});
afterEach(() => vi.useRealTimers());

describe("profiles:get", () => {
	it("answers the failure to load the profiles", async () => {
		h.service.loadProfilesFile.mockRejectedValueOnce(new Error("EACCES"));
		await expect(call(C.PROFILES_GET)).resolves.toEqual({ success: false, error: "EACCES" });
		h.service.loadProfilesFile.mockRejectedValueOnce("x");
		await expect(call(C.PROFILES_GET)).resolves.toEqual({ success: false, error: "Failed to load profiles" });
	});
});

describe("profiles:save", () => {
	it("creates the profile, keeps its file private and answers it with its key masked", async () => {
		h.service.createProfile.mockResolvedValue({ ...stored, id: "p2" });
		await expect(call(C.PROFILES_SAVE, { name: "Work" })).resolves.toEqual({
			success: true,
			data: { ...stored, id: "p2", apiKey: MASKED_SECRET },
		});
		expect(h.service.validateFilePermissions).toHaveBeenCalledWith("/home/u/profiles.json");
	});

	it("still saves when the file's permissions cannot be set, and answers a refused profile", async () => {
		h.service.createProfile.mockResolvedValue({ ...stored, apiKey: "" });
		h.service.validateFilePermissions.mockRejectedValueOnce(new Error("EPERM"));
		await expect(call(C.PROFILES_SAVE, {})).resolves.toMatchObject({ success: true, data: { apiKey: "" } });
		expect(console.warn).toHaveBeenCalled();
		h.service.createProfile.mockRejectedValueOnce(new Error("Name already used"));
		await expect(call(C.PROFILES_SAVE, {})).resolves.toEqual({ success: false, error: "Name already used" });
		h.service.createProfile.mockRejectedValueOnce(42);
		await expect(call(C.PROFILES_SAVE, {})).resolves.toEqual({ success: false, error: "Failed to save profile" });
	});
});

describe("profiles:update", () => {
	it("refuses a masked key for a profile with no stored key, or that is not one", async () => {
		h.file.profiles = [{ ...stored, apiKey: "" }];
		await expect(call(C.PROFILES_UPDATE, { ...stored, apiKey: MASKED_SECRET })).resolves.toEqual({
			success: false,
			error: "API key is required",
		});
		await expect(call(C.PROFILES_UPDATE, { ...stored, id: 7, apiKey: MASKED_SECRET })).resolves.toEqual({
			success: false,
			error: "API key is required",
		});
		expect(h.service.updateProfile).not.toHaveBeenCalled();
	});

	it("still updates when the file's permissions cannot be set, and answers a refused update", async () => {
		h.service.updateProfile.mockResolvedValue(stored);
		h.service.validateFilePermissions.mockRejectedValueOnce(new Error("EPERM"));
		await expect(call(C.PROFILES_UPDATE, { ...stored, apiKey: "sk-new" })).resolves.toMatchObject({ success: true });
		expect(console.warn).toHaveBeenCalled();
		h.service.updateProfile.mockRejectedValueOnce(new Error("Profile not found"));
		await expect(call(C.PROFILES_UPDATE, { ...stored, apiKey: "sk-new" })).resolves.toEqual({
			success: false,
			error: "Profile not found",
		});
		h.service.updateProfile.mockRejectedValueOnce(null);
		await expect(call(C.PROFILES_UPDATE, { ...stored, apiKey: "sk-new" })).resolves.toEqual({
			success: false,
			error: "Failed to update profile",
		});
		await expect(call(C.PROFILES_UPDATE, undefined)).resolves.toEqual({ success: false, error: "API key is required" });
	});
});

describe("profiles:delete", () => {
	it("deletes the profile, or answers why it could not", async () => {
		await expect(call(C.PROFILES_DELETE, "p1")).resolves.toEqual({ success: true });
		expect(h.service.deleteProfile).toHaveBeenCalledWith("p1");
		h.service.deleteProfile.mockRejectedValueOnce(new Error("Cannot delete the active profile"));
		await expect(call(C.PROFILES_DELETE, "p1")).resolves.toEqual({
			success: false,
			error: "Cannot delete the active profile",
		});
		h.service.deleteProfile.mockRejectedValueOnce({});
		await expect(call(C.PROFILES_DELETE, "p1")).resolves.toEqual({ success: false, error: "Failed to delete profile" });
	});
});

describe("profiles:setActive", () => {
	it("answers a failure that is not an error", async () => {
		h.service.atomicModifyProfiles.mockRejectedValueOnce("locked");
		await expect(call(C.PROFILES_SET_ACTIVE, "p1")).resolves.toEqual({
			success: false,
			error: "Failed to set active profile",
		});
	});
});

describe("connection test and model discovery", () => {
	const channels = [
		[C.PROFILES_TEST_CONNECTION, C.PROFILES_TEST_CONNECTION_CANCEL, "testConnection"],
		[C.PROFILES_DISCOVER_MODELS, C.PROFILES_DISCOVER_MODELS_CANCEL, "discoverModels"],
	] as const;

	it("refuse a request without a base URL or a key, or a masked key for another URL", async () => {
		for (const [channel] of channels) {
			await expect(call(channel, " ", "sk", 1)).resolves.toEqual({ success: false, error: "Base URL is required" });
			await expect(call(channel, "https://x", "", 1)).resolves.toEqual({ success: false, error: "API key is required" });
			await expect(call(channel, "https://evil.example", MASKED_SECRET, 1, "p1")).resolves.toEqual({
				success: false,
				error: "Enter the API key again to use it with another base URL",
			});
		}
	});

	it("use the stored key for the profile's own URL and answer the service's result", async () => {
		h.service.testConnection.mockResolvedValue({ ok: true });
		h.service.discoverModels.mockResolvedValue({ models: ["m"] });
		await expect(call(C.PROFILES_TEST_CONNECTION, "https://api.example.com/", MASKED_SECRET, 1, "p1")).resolves.toEqual({
			success: true,
			data: { ok: true },
		});
		await expect(call(C.PROFILES_DISCOVER_MODELS, "https://API.example.com", MASKED_SECRET, 2, "p1")).resolves.toEqual({
			success: true,
			data: { models: ["m"] },
		});
		expect(h.service.discoverModels).toHaveBeenCalledWith("https://API.example.com", stored.apiKey, expect.any(AbortSignal));
	});

	it("stop after 15 seconds", async () => {
		vi.useFakeTimers();
		for (const [channel, , method] of channels) {
			h.service[method].mockImplementationOnce(untilAborted());
			const pending = call(channel, "https://x", "sk-typed", 3);
			await vi.advanceTimersByTimeAsync(15_000);
			await expect(pending).resolves.toEqual({
				success: false,
				error: "Connection timeout. The request took too long to complete.",
			});
		}
	});

	it("stop on a cancel of their request, and a cancel of no request does nothing", async () => {
		for (const [channel, cancel, method] of channels) {
			h.service[method].mockImplementationOnce(untilAborted());
			const pending = call(channel, "https://x", "sk-typed", 9);
			await vi.waitFor(() => expect(h.service[method]).toHaveBeenCalled());
			emit(cancel, 8);
			emit(cancel, 9);
			await expect(pending).resolves.toMatchObject({ success: false, error: expect.stringContaining("timeout") });
			emit(cancel, 9);
		}
	});

	it("answer the service's failure", async () => {
		h.service.discoverModels.mockRejectedValueOnce(Object.assign(new Error("401 Unauthorized"), { errorType: "auth" }));
		await expect(call(C.PROFILES_DISCOVER_MODELS, "https://x", "sk", 1)).resolves.toEqual({
			success: false,
			error: "401 Unauthorized",
		});
		h.service.discoverModels.mockRejectedValueOnce("down");
		await expect(call(C.PROFILES_DISCOVER_MODELS, "https://x", "sk", 1)).resolves.toEqual({
			success: false,
			error: "Failed to discover models",
		});
	});
});
