import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	BACKEND_PATH_REFUSED,
	TOOL_PATH_REFUSED,
	UI_SCALE_DEFAULT,
} from "../../../../../shared/constants";
import type { AppSettings } from "../../../../../shared/types";
import { useSettingsStore } from "../../../../stores/settings-store";
import { useSettings } from "../useSettings";

const realMatchMedia = window.matchMedia;
const saveSettings = vi.fn();
const getSettings = vi.fn();

function seed(settings: Partial<AppSettings>) {
	useSettingsStore.setState({ settings: settings as AppSettings });
}

function matchDark(dark: boolean) {
	window.matchMedia = vi.fn().mockReturnValue({ matches: dark }) as never;
}

beforeEach(() => {
	vi.clearAllMocks();
	saveSettings.mockResolvedValue({ success: true });
	getSettings.mockResolvedValue({ success: false });
	Object.assign(window.electronAPI, { saveSettings, getSettings });
	seed({ theme: "light", colorTheme: "default", uiScale: 110 } as Partial<AppSettings>);
	document.documentElement.classList.remove("dark");
});

afterEach(() => {
	window.matchMedia = realMatchMedia;
	document.documentElement.classList.remove("dark");
});

describe("useSettings", () => {
	it("loads the settings on mount and follows the store", async () => {
		const { result } = renderHook(() => useSettings());
		await waitFor(() => expect(getSettings).toHaveBeenCalled());
		expect(result.current.settings.uiScale).toBe(110);
		act(() => useSettingsStore.getState().updateSettings({ uiScale: 120 }));
		expect(result.current.settings.uiScale).toBe(120);
		act(() => result.current.updateSettings({ language: "fr" } as Partial<AppSettings>));
		expect(result.current.settings.language).toBe("fr");
	});

	it("saves and applies each theme", async () => {
		const { result } = renderHook(() => useSettings());
		act(() => result.current.setSettings({ ...result.current.settings, theme: "dark" }));
		let ok = false;
		await act(async () => {
			ok = await result.current.saveSettings();
		});
		expect(ok).toBe(true);
		expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ theme: "dark" }));
		expect(document.documentElement.classList.contains("dark")).toBe(true);
		expect(result.current.isSaving).toBe(false);

		act(() => result.current.applyTheme("light"));
		expect(document.documentElement.classList.contains("dark")).toBe(false);
		matchDark(true);
		act(() => result.current.applyTheme("system"));
		expect(document.documentElement.classList.contains("dark")).toBe(true);
		matchDark(false);
		act(() => result.current.applyTheme("system"));
		expect(document.documentElement.classList.contains("dark")).toBe(false);
	});

	it("names the refused tool path, the refused backend folder, or a plain failure", async () => {
		const { result } = renderHook(() => useSettings());
		saveSettings.mockResolvedValueOnce({
			success: false,
			error: TOOL_PATH_REFUSED,
			data: { field: "pythonPath" },
		});
		await act(async () => {
			expect(await result.current.saveSettings()).toBe(false);
		});
		expect(result.current.error).toMatch(/^Python Path: enter the tool's name/);

		saveSettings.mockResolvedValueOnce({ success: false, error: TOOL_PATH_REFUSED });
		await act(async () => {
			await result.current.saveSettings();
		});
		expect(result.current.error).toBe("Failed to save settings");

		saveSettings.mockResolvedValueOnce({ success: false, error: BACKEND_PATH_REFUSED });
		await act(async () => {
			await result.current.saveSettings();
		});
		expect(result.current.error).toMatch(/^WorkPilot AI backend folder/);

		saveSettings.mockRejectedValueOnce(new Error("disk full"));
		await act(async () => {
			await result.current.saveSettings();
		});
		expect(result.current.error).toBe("Failed to save settings");
	});

	it("reports a theme that could not be applied after saving", async () => {
		const { result } = renderHook(() => useSettings());
		act(() => result.current.setSettings({ ...result.current.settings, theme: "system" }));
		window.matchMedia = vi.fn(() => {
			throw new Error("no media queries");
		}) as never;
		await act(async () => {
			expect(await result.current.saveSettings()).toBe(false);
		});
		expect(result.current.error).toBe("no media queries");
		window.matchMedia = vi.fn(() => {
			throw "odd";
		}) as never;
		await act(async () => {
			await result.current.saveSettings();
		});
		expect(result.current.error).toBe("Unknown error");
	});

	it("reverts the previewed theme to the last committed one", () => {
		seed({ theme: "light", colorTheme: "default" } as Partial<AppSettings>);
		const { result } = renderHook(() => useSettings());
		act(() => useSettingsStore.getState().updateSettings({ theme: "dark", uiScale: 90 }));
		// The store change becomes the new reference point.
		act(() => result.current.revertTheme());
		expect(useSettingsStore.getState().settings.theme).toBe("dark");

		act(() => result.current.setSettings({ ...result.current.settings, theme: "light", colorTheme: "ocean" } as AppSettings));
		act(() => result.current.commitTheme());
		act(() => result.current.revertTheme());
		expect(useSettingsStore.getState().settings).toEqual(
			expect.objectContaining({ theme: "light", colorTheme: "ocean", uiScale: 90 }),
		);

		act(() => result.current.setSettings({ ...result.current.settings, uiScale: undefined } as unknown as AppSettings));
		act(() => result.current.commitTheme());
		act(() => result.current.revertTheme());
		expect(useSettingsStore.getState().settings.uiScale).toBe(UI_SCALE_DEFAULT);
	});

	it("starts from the default scale when none is stored", () => {
		seed({ theme: "dark" } as Partial<AppSettings>);
		const { result } = renderHook(() => useSettings());
		act(() => result.current.revertTheme());
		expect(useSettingsStore.getState().settings.uiScale).toBe(UI_SCALE_DEFAULT);
	});
});
