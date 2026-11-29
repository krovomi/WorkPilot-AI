/**
 * The scrollback panel: a preset, the slider rounded to the thousand and the
 * steppers, each sent to the store.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalFontSettings } from "../../../../stores/terminal-font-settings-store";
import { PerformanceConfigPanel } from "../PerformanceConfigPanel";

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
const show = (scrollback = 10000) =>
	render(<PerformanceConfigPanel settings={{ ...settings, scrollback }} onSettingChange={onSettingChange} />);

beforeEach(() => onSettingChange.mockReset());

describe("PerformanceConfigPanel", () => {
	it("marks the preset in use and applies another one", () => {
		show();
		expect(screen.getByRole("button", { name: /10K/ })).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByRole("button", { name: /50K/ })).toHaveAttribute("aria-pressed", "false");
		fireEvent.click(screen.getByRole("button", { name: /50K/ }));
		expect(onSettingChange).toHaveBeenCalledWith("scrollback", 50000);
	});

	it("rounds the slider to the thousand", () => {
		show();
		const slider = screen.getByRole("slider");
		expect(slider).toHaveAttribute("aria-valuetext", "10K lines");
		fireEvent.change(slider, { target: { value: "25000" } });
		expect(onSettingChange).toHaveBeenLastCalledWith("scrollback", 25000);
	});

	it("steps by a thousand and stops at each end", () => {
		const view = show();
		const less = () => screen.getByRole("button", { name: /Decrease/ });
		const more = () => screen.getByRole("button", { name: /Increase/ });
		fireEvent.click(less());
		expect(onSettingChange).toHaveBeenLastCalledWith("scrollback", 9000);
		fireEvent.click(more());
		expect(onSettingChange).toHaveBeenLastCalledWith("scrollback", 11000);

		view.rerender(
			<PerformanceConfigPanel settings={{ ...settings, scrollback: 1000 }} onSettingChange={onSettingChange} />,
		);
		expect(less()).toBeDisabled();
		view.rerender(
			<PerformanceConfigPanel settings={{ ...settings, scrollback: 100000 }} onSettingChange={onSettingChange} />,
		);
		expect(more()).toBeDisabled();
	});
});
