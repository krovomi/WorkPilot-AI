/**
 * What each font control sends to the store: the font picked in the list, the
 * sliders (clamped and rounded) and a weight typed by hand.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalFontSettings } from "../../../../stores/terminal-font-settings-store";
import { FontConfigPanel } from "../FontConfigPanel";

vi.mock("../../../../lib/font-discovery", () => ({
	COMMON_MONOSPACE_FONTS: {
		windows: ["Consolas", "monospace"],
		macos: ["Menlo"],
		linux: ["Consolas"],
		popular: ["Fira Code"],
	},
}));

const settings: TerminalFontSettings = {
	fontFamily: ["Consolas", "monospace"],
	fontSize: 13,
	fontWeight: 400,
	lineHeight: 1.2,
	letterSpacing: 0,
	cursorStyle: "block",
	cursorBlink: true,
	cursorAccentColor: "#000000",
	scrollback: 10000,
};
const onSettingChange = vi.fn();
const show = (over: Partial<TerminalFontSettings> = {}) =>
	render(<FontConfigPanel settings={{ ...settings, ...over }} onSettingChange={onSettingChange} />);

beforeEach(() => onSettingChange.mockReset());

describe("FontConfigPanel — changes", () => {
	it("lists each known font once, without the generic family, and keeps monospace behind the pick", () => {
		show();
		fireEvent.click(screen.getByRole("combobox"));
		const names = screen.getAllByRole("option").map((o) => o.textContent);
		expect(names).toEqual(["Consolas", "Menlo", "Fira Code"]);
		fireEvent.click(screen.getByRole("option", { name: /Fira Code/ }));
		expect(onSettingChange).toHaveBeenCalledWith("fontFamily", ["Fira Code", "monospace"]);
	});

	it("shows the placeholder when no font is set", () => {
		show({ fontFamily: [] });
		expect(screen.getByRole("combobox")).toHaveTextContent("Select a font...");
	});

	it("sends the size, the line height and the letter spacing from their sliders", () => {
		show();
		fireEvent.change(screen.getByRole("slider", { name: "Font Size" }), { target: { value: "18" } });
		expect(onSettingChange).toHaveBeenLastCalledWith("fontSize", 18);
		fireEvent.change(screen.getByRole("slider", { name: "Line Height" }), { target: { value: "1.5" } });
		expect(onSettingChange).toHaveBeenLastCalledWith("lineHeight", 1.5);
		fireEvent.change(screen.getByRole("slider", { name: "Letter Spacing" }), { target: { value: "-1.5" } });
		expect(onSettingChange).toHaveBeenLastCalledWith("letterSpacing", -1.5);
	});

	it("rounds a typed weight to the hundred and ignores a cleared field", () => {
		show();
		const weight = screen.getByRole("spinbutton", { name: "Font Weight" });
		fireEvent.change(weight, { target: { value: "649" } });
		expect(onSettingChange).toHaveBeenLastCalledWith("fontWeight", 600);
		fireEvent.change(weight, { target: { value: "2000" } });
		expect(onSettingChange).toHaveBeenLastCalledWith("fontWeight", 900);
		onSettingChange.mockReset();
		fireEvent.change(weight, { target: { value: "" } });
		expect(onSettingChange).not.toHaveBeenCalled();
	});
});
