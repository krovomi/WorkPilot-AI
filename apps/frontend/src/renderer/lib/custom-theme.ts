/**
 * Custom colour themes: four colours (background and accent, light and dark)
 * laid over the default theme.
 *
 * The active one is drawn by a `<style>` element of its own, under
 * `data-theme="custom"`, so that the light/dark switch keeps working with no
 * inline style to undo. A theme can come from an imported file: only
 * `#rrggbb` colours ever reach the stylesheet.
 */
import { COLOR_THEMES } from "../../shared/constants/themes";
import type { AppSettings, ColorTheme, CustomTheme } from "../../shared/types/settings";

const HEX = /^#[0-9a-f]{6}$/i;
const STYLE_ID = "wp-custom-theme";
const BUILT_IN: ReadonlySet<string> = new Set(COLOR_THEMES.map((theme) => theme.id));

/** Whether each of the four colours is a `#rrggbb` colour. */
export function hasValidColors(colors: unknown): colors is CustomTheme["colors"] {
	if (!colors || typeof colors !== "object") return false;
	const { bg, accent, darkBg, darkAccent } = colors as Record<string, unknown>;
	return [bg, accent, darkBg, darkAccent].every((c) => typeof c === "string" && HEX.test(c));
}

/** Black or white, whichever reads better on the colour (WCAG relative luminance). */
export function readableOn(hex: string): "#000000" | "#FFFFFF" {
	const channel = (offset: number) => {
		const value = Number.parseInt(hex.slice(offset, offset + 2), 16) / 255;
		return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
	};
	const luminance = 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
	return luminance > 0.179 ? "#000000" : "#FFFFFF";
}

function block(selector: string, background: string, accent: string): string {
	return `${selector} {
  --background: ${background};
  --primary: ${accent};
  --primary-foreground: ${readableOn(accent)};
  --ring: ${accent};
}`;
}

/** The stylesheet of a theme whose colours are valid. */
export function customThemeCss(colors: CustomTheme["colors"]): string {
	return [
		block(':root[data-theme="custom"]:not(.dark)', colors.bg, colors.accent),
		block(':root[data-theme="custom"].dark', colors.darkBg, colors.darkAccent),
	].join("\n");
}

/** The custom theme the settings select, when it exists and its colours are valid. */
export function activeCustomTheme(settings: Pick<AppSettings, "customThemeId" | "customThemes">) {
	const theme = settings.customThemes?.find((t) => t.id === settings.customThemeId);
	return theme && hasValidColors(theme.colors) ? theme : null;
}

/**
 * Apply the colour theme the settings select: a custom one when it is valid,
 * otherwise the built-in one (an unknown id falls back to the default).
 */
export function applyColorTheme(
	root: HTMLElement,
	settings: Pick<AppSettings, "colorTheme" | "customThemeId" | "customThemes">,
): void {
	const custom = activeCustomTheme(settings);
	let style = root.ownerDocument.getElementById(STYLE_ID);
	if (custom) {
		if (!style) {
			style = root.ownerDocument.createElement("style");
			style.id = STYLE_ID;
			root.ownerDocument.head.append(style);
		}
		style.textContent = customThemeCss(custom.colors);
		root.dataset.theme = "custom";
		return;
	}
	style?.remove();
	const raw = settings.colorTheme ?? "default";
	const builtIn: ColorTheme = BUILT_IN.has(raw) ? raw : "default";
	if (builtIn === "default") delete root.dataset.theme;
	else root.dataset.theme = builtIn;
}
