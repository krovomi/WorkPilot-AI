/**
 * The cursor panel: the style list, the blink switch, the accent colour and its
 * reset, each sent to the store, and the sample drawn for each style.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalFontSettings } from "../../../../stores/terminal-font-settings-store";
import { pick, selects } from "../../__tests__/select-stub";
import { CursorConfigPanel } from "../CursorConfigPanel";

vi.mock("../../../ui/select", () => import("../../__tests__/select-stub"));

const settings: TerminalFontSettings = {
	fontFamily: ["Consolas", "monospace"],
	fontSize: 13,
	fontWeight: 400,
	lineHeight: 1.2,
	letterSpacing: 0,
	cursorStyle: "block",
	cursorBlink: true,
	cursorAccentColor: "#00ff88",
	scrollback: 10000,
};
const onSettingChange = vi.fn();
const show = (over: Partial<TerminalFontSettings> = {}) =>
	render(<CursorConfigPanel settings={{ ...settings, ...over }} onSettingChange={onSettingChange} />);

beforeEach(() => onSettingChange.mockReset());

describe("CursorConfigPanel", () => {
	it("sends the style picked in the list", () => {
		const view = show();
		pick(selects(view.container)[0], "underline");
		expect(onSettingChange).toHaveBeenCalledWith("cursorStyle", "underline");
	});

	it("turns blinking off and says so", () => {
		const view = show();
		expect(screen.getByText("Enabled")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("switch"));
		expect(onSettingChange).toHaveBeenCalledWith("cursorBlink", false);
		view.rerender(
			<CursorConfigPanel settings={{ ...settings, cursorBlink: false }} onSettingChange={onSettingChange} />,
		);
		expect(screen.getByText("Disabled")).toBeInTheDocument();
	});

	it("sends a picked colour, shows it in capitals, and resets it to black", () => {
		show();
		expect(screen.getByText("#00FF88")).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("Cursor Accent Color"), { target: { value: "#123456" } });
		expect(onSettingChange).toHaveBeenCalledWith("cursorAccentColor", "#123456");
		fireEvent.click(screen.getByRole("button", { name: "Reset" }));
		expect(onSettingChange).toHaveBeenLastCalledWith("cursorAccentColor", "#000000");
	});

	it.each([
		["block", "h-5 w-2.5", "Block"],
		["underline", "h-1 w-2.5", "Underline"],
		["bar", "h-5 w-0.5", "Bar"],
	] as const)("draws a %s cursor sample and names it", (style, size, label) => {
		const view = show({ cursorStyle: style });
		const sample = view.container.querySelector(`[style*="background-color"]`);
		expect(sample).toHaveClass(...size.split(" "));
		expect(screen.getAllByText(label).length).toBeGreaterThan(0);
	});
});
