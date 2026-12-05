/**
 * Custom presets: read back from localStorage without the broken entries, saved
 * (never twice under one name), applied through the store, deleted; and the
 * reset button named after the OS.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getOS } from "../../../../lib/os-detection";
import {
	type TerminalFontSettings,
	useTerminalFontSettingsStore,
} from "../../../../stores/terminal-font-settings-store";
import { PresetsPanel } from "../PresetsPanel";

const toast = vi.fn();
vi.mock("../../../../hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("../../../../lib/os-detection", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../../lib/os-detection")>()),
	getOS: vi.fn(() => "linux"),
}));

const KEY = "terminal-font-custom-presets";
const settings: TerminalFontSettings = {
	fontFamily: ["Fira Code", "monospace"],
	fontSize: 15,
	fontWeight: 400,
	lineHeight: 1.2,
	letterSpacing: 0,
	cursorStyle: "bar",
	cursorBlink: true,
	cursorAccentColor: "#000000",
	scrollback: 10000,
};
const preset = (id: string, name: string, over: Record<string, unknown> = {}) => ({
	id,
	name,
	settings: { ...settings, ...over },
	createdAt: 1,
});
const show = () => render(<PresetsPanel currentSettings={settings} onPresetApply={vi.fn()} onReset={vi.fn()} />);
const stored = () => JSON.parse(localStorage.getItem(KEY) ?? "null");
const nameField = () => screen.getByRole("textbox", { name: "Preset name" });

let initial: ReturnType<typeof useTerminalFontSettingsStore.getState>;
beforeEach(() => {
	toast.mockReset();
	localStorage.clear();
	initial = useTerminalFontSettingsStore.getState();
});
afterEach(() => {
	useTerminalFontSettingsStore.setState(initial, true);
	vi.restoreAllMocks();
});

describe("PresetsPanel — custom presets", () => {
	it("keeps only the valid saved presets", () => {
		localStorage.setItem(
			KEY,
			JSON.stringify([
				preset("a", "Kept"),
				null,
				"text",
				{ id: "", name: "No id", settings, createdAt: 1 },
				preset("b", "Size as text", { fontSize: "14" }),
				preset("c", "Weight as text", { fontWeight: "bold" }),
				preset("d", "No line height", { lineHeight: undefined }),
				preset("e", "Spacing as text", { letterSpacing: "1" }),
				preset("f", "Scrollback as text", { scrollback: "lots" }),
				preset("g", "Bad cursor", { cursorStyle: "beam" }),
			]),
		);
		show();
		expect(screen.getByText("Kept")).toBeInTheDocument();
		expect(screen.queryByText("Size as text")).not.toBeInTheDocument();
		expect(stored().map((p: { id: string }) => p.id)).toEqual(["a"]);
	});

	it.each([
		["an object instead of a list", JSON.stringify({ id: "a" })],
		["broken JSON", "{not json"],
	])("starts empty from %s", (_name, raw) => {
		localStorage.setItem(KEY, raw);
		show();
		expect(screen.getByText(/No custom presets yet/)).toBeInTheDocument();
		expect(localStorage.getItem(KEY)).toBeNull();
	});

	it("saves the current settings under a trimmed name, and refuses the same name twice", () => {
		show();
		fireEvent.keyDown(nameField(), { key: "Enter" });
		fireEvent.change(nameField(), { target: { value: "x" } });
		fireEvent.keyDown(nameField(), { key: "Tab" });
		expect(toast).not.toHaveBeenCalled();

		fireEvent.change(nameField(), { target: { value: "  Mine  " } });
		fireEvent.click(screen.getByRole("button", { name: /Save/ }));
		expect(toast).toHaveBeenLastCalledWith({ title: 'Preset "Mine" saved' });
		expect(nameField()).toHaveValue("");
		expect(stored()[0]).toMatchObject({ name: "Mine", settings });
		expect(screen.getByText("Fira Code, 15px, bar cursor")).toBeInTheDocument();

		fireEvent.change(nameField(), { target: { value: "Mine" } });
		fireEvent.keyDown(nameField(), { key: "Enter" });
		expect(toast).toHaveBeenLastCalledWith({
			variant: "destructive",
			title: "A preset with this name already exists",
		});
		expect(stored()).toHaveLength(1);
	});

	it("applies a preset through the store, and says when the store refuses it", () => {
		localStorage.setItem(KEY, JSON.stringify([preset("a", "Big", { fontSize: 20 })]));
		show();
		fireEvent.click(screen.getByRole("button", { name: /Apply/ }));
		expect(useTerminalFontSettingsStore.getState().fontSize).toBe(20);
		expect(toast).not.toHaveBeenCalled();

		useTerminalFontSettingsStore.setState({ applySettings: () => false });
		show();
		fireEvent.click(screen.getAllByRole("button", { name: /Apply/ })[1]);
		expect(toast).toHaveBeenCalledWith({ variant: "destructive", title: 'Failed to apply preset "Big"' });
	});

	it("deletes a preset and forgets the list once it is empty", () => {
		localStorage.setItem(KEY, JSON.stringify([preset("a", "Old")]));
		show();
		fireEvent.click(screen.getByRole("button", { name: /Delete/ }));
		expect(toast).toHaveBeenCalledWith({ title: 'Preset "Old" deleted' });
		expect(screen.queryByText("Old")).not.toBeInTheDocument();
		expect(localStorage.getItem(KEY)).toBeNull();
	});

	it("keeps working when localStorage refuses the write", () => {
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("quota");
		});
		show();
		fireEvent.change(nameField(), { target: { value: "Mine" } });
		fireEvent.click(screen.getByRole("button", { name: /Save/ }));
		expect(screen.getByText("Mine")).toBeInTheDocument();
	});
});

describe("PresetsPanel — reset button", () => {
	it.each([
		["windows", "Windows"],
		["macos", "macOS"],
		["linux", "Linux"],
		["unknown", "your OS"],
	])("names %s", (os, label) => {
		vi.mocked(getOS).mockReturnValue(os as ReturnType<typeof getOS>);
		show();
		expect(screen.getByTitle(`Reset to ${label} defaults`)).toBeInTheDocument();
	});
});
