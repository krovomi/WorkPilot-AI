/**
 * The terminal font page's own actions: each panel's change reaches the store,
 * presets and reset, and the JSON export, import and copy with their outcomes.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useTerminalFontSettingsStore } from "../../../../stores/terminal-font-settings-store";
import { SettingsPageContext } from "../../SettingsSection";
import { TerminalFontSettings } from "../TerminalFontSettings";

const toast = vi.fn();
vi.mock("../../../../hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

type Change = { onSettingChange: (key: string, value: unknown) => void };
vi.mock("../FontConfigPanel", () => ({
	FontConfigPanel: ({ onSettingChange }: Change) => (
		<button type="button" onClick={() => onSettingChange("fontSize", 17)}>
			bigger font
		</button>
	),
}));
vi.mock("../CursorConfigPanel", () => ({
	CursorConfigPanel: ({ onSettingChange }: Change) => (
		<button type="button" onClick={() => onSettingChange("cursorStyle", "bar")}>
			bar cursor
		</button>
	),
}));
vi.mock("../PerformanceConfigPanel", () => ({
	PerformanceConfigPanel: ({ onSettingChange }: Change) => (
		<button type="button" onClick={() => onSettingChange("scrollback", 5000)}>
			short scrollback
		</button>
	),
}));
vi.mock("../PresetsPanel", () => ({
	PresetsPanel: (props: { onPresetApply: (name: string) => void; onReset: () => void }) => (
		<>
			<button type="button" onClick={() => props.onPresetApply("vscode")}>
				vscode preset
			</button>
			<button type="button" onClick={props.onReset}>
				reset fonts
			</button>
		</>
	),
}));
vi.mock("../LivePreviewTerminal", () => ({ LivePreviewTerminal: () => null }));

const store = () => useTerminalFontSettingsStore.getState();
const lastToast = () => toast.mock.lastCall?.[0];
const importInput = (container: HTMLElement) =>
	container.querySelector('input[type="file"]') as HTMLInputElement;
const pickFile = (input: HTMLInputElement, file: File) =>
	act(async () => {
		Object.defineProperty(input, "files", { value: [file], configurable: true });
		fireEvent.change(input);
	});

let initial: ReturnType<typeof store>;
beforeEach(() => {
	toast.mockClear();
	initial = store();
});
afterEach(() => {
	useTerminalFontSettingsStore.setState(initial, true);
	vi.restoreAllMocks();
});

describe("TerminalFontSettings — panels", () => {
	it("applies each panel's change, a preset and the reset", () => {
		render(<TerminalFontSettings />);
		fireEvent.click(screen.getByText("bigger font"));
		expect(store().fontSize).toBe(17);
		fireEvent.click(screen.getByText("bar cursor"));
		expect(store().cursorStyle).toBe("bar");
		fireEvent.click(screen.getByText("short scrollback"));
		expect(store().scrollback).toBe(5000);

		const resetSpy = vi.spyOn(useTerminalFontSettingsStore.getState(), "resetToDefaults");
		const presetSpy = vi.spyOn(useTerminalFontSettingsStore.getState(), "applyPreset");
		// The component read the actions at render: render again so it sees the spies.
		render(<TerminalFontSettings />);
		fireEvent.click(screen.getAllByText("vscode preset")[1]);
		expect(presetSpy).toHaveBeenCalledWith("vscode");
		fireEvent.click(screen.getAllByText("reset fonts")[1]);
		expect(resetSpy).toHaveBeenCalled();
	});
});

describe("TerminalFontSettings — page head", () => {
	it("shows the dialog's kicker above the title", () => {
		render(
			<SettingsPageContext.Provider value={{ kicker: "Settings" }}>
				<TerminalFontSettings />
			</SettingsPageContext.Provider>,
		);
		expect(screen.getByText("Settings")).toHaveClass("wp-kicker");
	});
});

describe("TerminalFontSettings — export, import, copy", () => {
	it("exports the settings as a JSON file", () => {
		const createObjectURL = vi.fn().mockReturnValue("blob:fonts");
		const revokeObjectURL = vi.fn();
		Object.assign(URL, { createObjectURL, revokeObjectURL });
		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
		render(<TerminalFontSettings />);
		fireEvent.click(screen.getByRole("button", { name: /Export JSON/ }));
		expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
		expect(click).toHaveBeenCalled();
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:fonts");
		expect(lastToast()).toEqual({ title: "Settings exported successfully" });
	});

	it("says when the export failed", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		Object.assign(URL, {
			createObjectURL: () => {
				throw new Error("no blob");
			},
		});
		render(<TerminalFontSettings />);
		fireEvent.click(screen.getByRole("button", { name: /Export JSON/ }));
		expect(lastToast()).toEqual({ variant: "destructive", title: "Failed to export settings" });
	});

	it("opens the file picker from the import button", () => {
		const view = render(<TerminalFontSettings />);
		const click = vi.spyOn(importInput(view.container), "click").mockImplementation(() => undefined);
		fireEvent.click(screen.getByRole("button", { name: /Import JSON/ }));
		expect(click).toHaveBeenCalled();
	});

	it("imports a settings file and lets the same file be picked again", async () => {
		const view = render(<TerminalFontSettings />);
		const json = JSON.stringify({ ...JSON.parse(store().exportSettings()), fontSize: 19 });
		const input = importInput(view.container);
		await pickFile(input, new File([json], "fonts.json", { type: "application/json" }));
		await waitFor(() => expect(lastToast()).toEqual({ title: "Settings imported successfully" }));
		expect(store().fontSize).toBe(19);
		expect(input.value).toBe("");
	});

	it("refuses a file whose values are out of range", async () => {
		const view = render(<TerminalFontSettings />);
		await pickFile(importInput(view.container), new File(['{"fontSize": 900}'], "fonts.json"));
		await waitFor(() =>
			expect(lastToast()).toEqual({
				variant: "destructive",
				title: "Failed to import settings: Invalid JSON format",
				description: "Failed to import settings: Values out of valid range",
			}),
		);
	});

	it("refuses a file over the size limit without reading it", async () => {
		const view = render(<TerminalFontSettings />);
		await pickFile(importInput(view.container), new File(["x".repeat(11 * 1024)], "big.json"));
		expect(lastToast()).toEqual({ variant: "destructive", title: "Import file too large (max 10KB)" });
	});

	it("does nothing when the picker closes without a file", async () => {
		const view = render(<TerminalFontSettings />);
		await act(async () => {
			Object.defineProperty(importInput(view.container), "files", { value: [], configurable: true });
			fireEvent.change(importInput(view.container));
		});
		expect(toast).not.toHaveBeenCalled();
	});

	it("says the file could not be read, when reading or importing fails", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const view = render(<TerminalFontSettings />);
		vi.spyOn(FileReader.prototype, "readAsText").mockImplementation(function (this: FileReader) {
			this.onerror?.(new ProgressEvent("error") as ProgressEvent<FileReader>);
		});
		await pickFile(importInput(view.container), new File(["{}"], "fonts.json"));
		expect(lastToast()).toEqual({ variant: "destructive", title: "Failed to read file" });
		vi.mocked(FileReader.prototype.readAsText).mockRestore();

		toast.mockClear();
		useTerminalFontSettingsStore.setState({
			importSettings: () => {
				throw new Error("broken");
			},
		});
		const again = render(<TerminalFontSettings />);
		await pickFile(importInput(again.container), new File(["{}"], "fonts.json"));
		await waitFor(() => expect(lastToast()).toEqual({ variant: "destructive", title: "Failed to read file" }));
		view.unmount();
	});

	it("copies the settings, or says why it could not", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		render(<TerminalFontSettings />);
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Copy to Clipboard/ })));
		expect(writeText).toHaveBeenCalledWith(store().exportSettings());
		expect(lastToast()).toEqual({ title: "Settings copied to clipboard" });

		vi.spyOn(console, "error").mockImplementation(() => undefined);
		writeText.mockRejectedValueOnce(new Error("denied"));
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Copy to Clipboard/ })));
		expect(lastToast()).toEqual({ variant: "destructive", title: "Failed to copy to clipboard" });
	});
});
