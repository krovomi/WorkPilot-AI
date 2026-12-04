import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	BACKEND_PATH_REFUSED,
	TOOL_PATH_REFUSED,
	UI_SCALE_DEFAULT,
} from "../../../../shared/constants";
import type { AppSettings } from "../../../../shared/types";
import {
	loadSettings as loadSettingsFromStore,
	saveSettingsResult as saveSettingsToStore,
	useSettingsStore,
} from "../../../stores/settings-store";

/**
 * Custom hook for managing application settings
 * Provides state management and save/load functionality
 *
 * Theme and UI scale changes are applied immediately for live preview. If the user
 * cancels without saving, call revertTheme() to restore the original values.
 */
export function useSettings() {
	const { t } = useTranslation("settings");
	const currentSettings = useSettingsStore((state) => state.settings);
	const updateStoreSettings = useSettingsStore((state) => state.updateSettings);
	const [settings, setSettings] = useState<AppSettings>(currentSettings);
	const [isSaving, setIsSaving] = useState(false);
	const [error, setError] = useState<string | null>(null);

	// Store the original theme settings when the hook mounts (dialog opens)
	// This allows us to revert if the user cancels
	const originalThemeRef = useRef<{
		theme: AppSettings["theme"];
		colorTheme: AppSettings["colorTheme"];
		uiScale: number;
	}>({
		theme: currentSettings.theme,
		colorTheme: currentSettings.colorTheme,
		uiScale: currentSettings.uiScale ?? UI_SCALE_DEFAULT,
	});

	// Sync with store
	useEffect(() => {
		setSettings(currentSettings);
	}, [currentSettings]);

	// Load settings on mount
	useEffect(() => {
		loadSettingsFromStore();
	}, []);

	// Capture original theme/scale when store values change (for revert on cancel)
	useEffect(() => {
		originalThemeRef.current = {
			theme: currentSettings.theme,
			colorTheme: currentSettings.colorTheme,
			uiScale: currentSettings.uiScale ?? UI_SCALE_DEFAULT,
		};
	}, [
		currentSettings.colorTheme,
		currentSettings.theme,
		currentSettings.uiScale,
	]);

	const saveSettings = async () => {
		setIsSaving(true);
		setError(null);

		try {
			const result = await saveSettingsToStore(settings);
			if (result.success) {
				// Apply theme immediately
				applyTheme(settings.theme);
				return true;
			}
			const field = (result.data as { field?: string } | undefined)?.field;
			setError(
				result.error === TOOL_PATH_REFUSED && field
					? t("general.toolPathRefused", { field: t(`general.${field}`) })
					: result.error === BACKEND_PATH_REFUSED
						? t("general.backendPathRefused")
						: t("general.saveFailed"),
			);
			return false;
		} catch (err) {
			setError(err instanceof Error ? err.message : t("general.saveUnknownError"));
			return false;
		} finally {
			setIsSaving(false);
		}
	};

	const applyTheme = (theme: "light" | "dark" | "system") => {
		if (theme === "dark") {
			document.documentElement.classList.add("dark");
		} else if (theme === "light") {
			document.documentElement.classList.remove("dark");
		} else {
			// System preference
			if (window.matchMedia("(prefers-color-scheme: dark)").matches) {
				document.documentElement.classList.add("dark");
			} else {
				document.documentElement.classList.remove("dark");
			}
		}
	};

	const updateSettings = (partial: Partial<AppSettings>) => {
		setSettings((prev) => ({ ...prev, ...partial }));
	};

	/**
	 * Revert theme to the original values (before any preview changes).
	 * Call this when the user cancels the settings dialog without saving.
	 */
	const revertTheme = useCallback(() => {
		const original = originalThemeRef.current;
		updateStoreSettings({
			theme: original.theme,
			colorTheme: original.colorTheme,
			uiScale: original.uiScale,
		});
	}, [updateStoreSettings]);

	/**
	 * Capture the current theme as the new "original" after successful save.
	 * This updates the reference point for future reverts.
	 */
	const commitTheme = useCallback(() => {
		originalThemeRef.current = {
			theme: settings.theme,
			colorTheme: settings.colorTheme,
			uiScale: settings.uiScale ?? UI_SCALE_DEFAULT,
		};
	}, [settings.theme, settings.colorTheme, settings.uiScale]);

	return {
		settings,
		setSettings,
		updateSettings,
		isSaving,
		error,
		saveSettings,
		applyTheme,
		revertTheme,
		commitTheme,
	};
}
