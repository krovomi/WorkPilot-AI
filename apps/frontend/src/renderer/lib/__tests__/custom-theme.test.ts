/**
 * @vitest-environment jsdom
 */
/**
 * Custom themes: only #rrggbb colours reach the stylesheet, the text on the
 * accent stays readable, and the theme applied falls back to a built-in one.
 */
import { afterEach, describe, expect, it } from "vitest";
import type { CustomTheme } from "../../../shared/types/settings";
import {
	activeCustomTheme,
	applyColorTheme,
	customThemeCss,
	hasValidColors,
	readableOn,
} from "../custom-theme";

const colors = { bg: "#f0f4f8", accent: "#FFD700", darkBg: "#0F172A", darkAccent: "#1E3A8A" };
const theme = (id: string, over: Partial<CustomTheme["colors"]> = {}): CustomTheme => ({
	id,
	name: id,
	description: "",
	author: "User",
	colors: { ...colors, ...over },
	createdAt: "2026-11-29T00:00:00.000Z",
});
const root = document.documentElement;
const style = () => document.getElementById("wp-custom-theme");

afterEach(() => {
	delete root.dataset.theme;
	style()?.remove();
});

describe("hasValidColors", () => {
	it("takes four #rrggbb colours", () => {
		expect(hasValidColors(colors)).toBe(true);
	});

	it.each([
		["nothing", undefined],
		["a text", "red"],
		["a missing colour", { bg: "#FFFFFF", accent: "#FFFFFF", darkBg: "#000000" }],
		["a short colour", { ...colors, bg: "#FFF" }],
		["a colour with a CSS rule after it", { ...colors, accent: "#FFFFFF; } body { display: none" }],
		["a colour that is not text", { ...colors, darkAccent: 0xffffff }],
	])("refuses %s", (_name, value) => {
		expect(hasValidColors(value)).toBe(false);
	});
});

describe("readableOn", () => {
	it("writes black on a light colour and white on a dark one", () => {
		expect(readableOn("#FFD700")).toBe("#000000");
		expect(readableOn("#FFFFFF")).toBe("#000000");
		expect(readableOn("#1E3A8A")).toBe("#FFFFFF");
		expect(readableOn("#020202")).toBe("#FFFFFF");
	});
});

describe("customThemeCss", () => {
	it("gives the light and the dark mode their own background and accent", () => {
		const css = customThemeCss(colors);
		const [light, dark] = css.split("\n:root");
		expect(light).toContain(':root[data-theme="custom"]:not(.dark)');
		expect(light).toContain("--background: #f0f4f8;");
		expect(light).toContain("--primary-foreground: #000000;");
		expect(dark).toContain('[data-theme="custom"].dark');
		expect(dark).toContain("--primary: #1E3A8A;");
		expect(dark).toContain("--ring: #1E3A8A;");
		expect(dark).toContain("--primary-foreground: #FFFFFF;");
	});
});

describe("activeCustomTheme", () => {
	it("is the selected theme when its colours are valid", () => {
		expect(activeCustomTheme({ customThemeId: "b", customThemes: [theme("a"), theme("b")] })?.id).toBe("b");
		expect(activeCustomTheme({ customThemeId: "a", customThemes: [theme("a", { bg: "url(x)" })] })).toBeNull();
		expect(activeCustomTheme({ customThemeId: "gone", customThemes: [theme("a")] })).toBeNull();
		expect(activeCustomTheme({ customThemeId: "a" })).toBeNull();
	});
});

describe("applyColorTheme", () => {
	it("draws a custom theme with one style element, updated in place", () => {
		applyColorTheme(root, { customThemeId: "a", customThemes: [theme("a")] });
		expect(root.dataset.theme).toBe("custom");
		const first = style();
		expect(first?.textContent).toContain("--primary: #FFD700;");

		applyColorTheme(root, { customThemeId: "a", customThemes: [theme("a", { accent: "#123456" })] });
		expect(document.querySelectorAll("#wp-custom-theme")).toHaveLength(1);
		expect(style()).toBe(first);
		expect(style()?.textContent).toContain("--primary: #123456;");
	});

	it("falls back to the built-in theme, and to the default from an unknown one", () => {
		applyColorTheme(root, { customThemeId: "a", customThemes: [theme("a")] });
		applyColorTheme(root, { colorTheme: "forest", customThemeId: "a", customThemes: [] });
		expect(root.dataset.theme).toBe("forest");
		expect(style()).toBeNull();

		applyColorTheme(root, { colorTheme: "nope" as never });
		expect(root.dataset.theme).toBeUndefined();
		applyColorTheme(root, { colorTheme: "ocean" });
		applyColorTheme(root, {});
		expect(root.dataset.theme).toBeUndefined();
	});
});
