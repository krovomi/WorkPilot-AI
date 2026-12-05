/**
 * @vitest-environment jsdom
 *
 * Settings store fallbacks: a saved profile kept locally when the list cannot
 * be read back, profile calls that throw, and the onboarding flag migrated
 * from Claude Code's own status or from signs of an existing user.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../hooks/use-toast", () => ({ toast: vi.fn() }));
vi.mock("../../lib/sentry", () => ({ markSettingsLoaded: vi.fn() }));

const api = {
	getSettings: vi.fn(),
	saveSettings: vi.fn().mockResolvedValue({ success: true }),
	getAPIProfiles: vi.fn(),
	saveAPIProfile: vi.fn(),
	updateAPIProfile: vi.fn(),
	deleteAPIProfile: vi.fn(),
	setActiveAPIProfile: vi.fn(),
	getClaudeCodeOnboardingStatus: vi.fn(),
};
vi.stubGlobal("electronAPI", api);

const profile = { id: "p1", name: "Local", baseUrl: "http://localhost:11434", model: "m" };

async function load() {
	vi.resetModules();
	return import("../settings-store");
}

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	api.saveSettings.mockResolvedValue({ success: true });
});

describe("saving a profile", () => {
	it("keeps the saved profile locally when the list answers without data", async () => {
		const { useSettingsStore } = await load();
		api.saveAPIProfile.mockResolvedValue({ success: true, data: profile });
		api.getAPIProfiles.mockResolvedValue({ success: false });
		await expect(useSettingsStore.getState().saveProfile(profile as never)).resolves.toBe(true);
		expect(useSettingsStore.getState()).toMatchObject({ profiles: [profile], activeProfileId: null, profilesLoading: false });
	});

	it("keeps the saved profile locally when the list cannot be read", async () => {
		const { useSettingsStore } = await load();
		api.saveAPIProfile.mockResolvedValue({ success: true, data: profile });
		api.getAPIProfiles.mockRejectedValue(new Error("gone"));
		await expect(useSettingsStore.getState().saveProfile(profile as never)).resolves.toBe(true);
		expect(useSettingsStore.getState().profiles).toEqual([profile]);
	});

	it("says a profile was not saved, with a generic message when the answer has none", async () => {
		const { useSettingsStore } = await load();
		api.saveAPIProfile.mockResolvedValueOnce({ success: false });
		await useSettingsStore.getState().saveProfile(profile as never);
		expect(useSettingsStore.getState().profilesError).toBe("Failed to save profile");
	});
});

describe("profile calls that throw", () => {
	it.each([
		["saveProfile", "saveAPIProfile", "Failed to save profile"],
		["updateProfile", "updateAPIProfile", "Failed to update profile"],
		["deleteProfile", "deleteAPIProfile", "Failed to delete profile"],
		["setActiveProfile", "setActiveAPIProfile", "Failed to set active profile"],
	] as const)("%s shows the thrown message, or a generic one", async (action, call, generic) => {
		const { useSettingsStore } = await load();
		const run = useSettingsStore.getState()[action] as (arg: unknown) => Promise<boolean>;
		api[call].mockRejectedValueOnce(new Error("bridge down"));
		await expect(run(action === "deleteProfile" || action === "setActiveProfile" ? "p1" : profile)).resolves.toBe(false);
		expect(useSettingsStore.getState()).toMatchObject({ profilesError: "bridge down", profilesLoading: false });
		api[call].mockRejectedValueOnce("plain");
		await run("p1");
		expect(useSettingsStore.getState().profilesError).toBe(generic);
	});
});

describe("onboarding migration", () => {
	it("follows Claude Code when it says onboarding is done, and saves the flag", async () => {
		const { loadSettings, useSettingsStore } = await load();
		api.getSettings.mockResolvedValue({ success: true, data: {} });
		api.getClaudeCodeOnboardingStatus.mockResolvedValue({ success: true, data: { hasCompletedOnboarding: true } });
		await loadSettings();
		expect(useSettingsStore.getState().settings.onboardingCompleted).toBe(true);
		expect(api.saveSettings).toHaveBeenCalledWith({ onboardingCompleted: true });
	});

	it("marks an existing user as onboarded when Claude Code cannot tell", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const { loadSettings, useSettingsStore } = await load();
		api.getSettings.mockResolvedValue({ success: true, data: { autoBuildPath: "/backend" } });
		api.getClaudeCodeOnboardingStatus.mockRejectedValue(new Error("no ~/.claude.json"));
		await loadSettings();
		expect(useSettingsStore.getState().settings.onboardingCompleted).toBe(true);
		expect(warn).toHaveBeenCalled();
		warn.mockRestore();
	});

	it("sends a new user to the onboarding", async () => {
		const { loadSettings, useSettingsStore } = await load();
		api.getSettings.mockResolvedValue({ success: true, data: {} });
		api.getClaudeCodeOnboardingStatus.mockResolvedValue({ success: true, data: { hasCompletedOnboarding: false } });
		await loadSettings();
		expect(useSettingsStore.getState().settings.onboardingCompleted).toBe(false);
		expect(api.saveSettings).toHaveBeenCalledWith({ onboardingCompleted: false });
	});

	it("leaves an explicit choice alone", async () => {
		const { loadSettings } = await load();
		api.getSettings.mockResolvedValue({ success: true, data: { onboardingCompleted: false } });
		await loadSettings();
		expect(api.getClaudeCodeOnboardingStatus).not.toHaveBeenCalled();
		expect(api.saveSettings).not.toHaveBeenCalled();
	});
});
