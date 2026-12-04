/**
 * The custom theme editor: create (only with a name and four #rrggbb colours),
 * pick, delete, export and import, each kept in the draft and in the store,
 * which App.tsx applies; and the built-in themes stepping in for a custom one.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings, CustomTheme } from "../../../../shared/types";
import { useSettingsStore } from "../../../stores/settings-store";
import { CustomThemeEditor } from "../CustomThemeEditor";
import { ThemeSelector } from "../ThemeSelector";

const colors = { bg: "#F0F4F8", accent: "#3B82F6", darkBg: "#0F172A", darkAccent: "#60A5FA" };
const mine: CustomTheme = {
	id: "custom-1",
	name: "Mine",
	description: "Calm blues",
	author: "User",
	colors,
	createdAt: "2026-11-29T00:00:00.000Z",
};
const base = { theme: "light", colorTheme: "default" } as AppSettings;

let latest: AppSettings;
function Harness({ initial, selector = false }: { initial: Partial<AppSettings>; selector?: boolean }) {
	const [settings, setSettings] = useState({ ...base, ...initial } as AppSettings);
	latest = settings;
	const Editor = selector ? ThemeSelector : CustomThemeEditor;
	return <Editor settings={settings} onSettingsChange={setSettings} />;
}
const show = (initial: Partial<AppSettings> = {}, selector = false) =>
	render(<Harness initial={initial} selector={selector} />);
const store = () => useSettingsStore.getState().settings;

let initialStore: ReturnType<typeof useSettingsStore.getState>;
beforeEach(() => {
	initialStore = useSettingsStore.getState();
});
afterEach(() => {
	useSettingsStore.setState(initialStore, true);
	vi.restoreAllMocks();
});

describe("CustomThemeEditor — create", () => {
	it("says there is no theme yet, and creates one from a name and valid colours", () => {
		vi.spyOn(Date, "now").mockReturnValue(42);
		show();
		expect(screen.getByText("No custom themes yet")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: /New Theme/ }));
		expect(screen.queryByText("No custom themes yet")).not.toBeInTheDocument();
		const create = screen.getByRole("button", { name: "Create Theme" });
		expect(create).toBeDisabled();

		fireEvent.change(screen.getByPlaceholderText("My Custom Theme"), { target: { value: "  Sea  " } });
		fireEvent.change(screen.getByPlaceholderText("A brief description"), { target: { value: " Blue " } });
		const accentText = screen.getByDisplayValue("#3B82F6");
		fireEvent.change(accentText, { target: { value: "#12345" } });
		expect(create).toBeDisabled();
		fireEvent.change(accentText, { target: { value: "#123456" } });
		const darkBgPicker = screen.getAllByDisplayValue("#0f172a").find((i) => i.getAttribute("type") === "color");
		fireEvent.change(darkBgPicker as HTMLElement, { target: { value: "#000000" } });
		expect(screen.getByText("Light accent")).toBeInTheDocument();
		fireEvent.click(create);

		const created = { id: "custom-42", name: "Sea", description: "Blue", author: "User" };
		expect(latest.customThemes?.[0]).toMatchObject({
			...created,
			colors: { ...colors, accent: "#123456", darkBg: "#000000" },
		});
		expect(store().customThemes?.[0]).toMatchObject(created);
		expect(screen.queryByRole("button", { name: "Create Theme" })).not.toBeInTheDocument();
		expect(screen.getByText("Sea")).toBeInTheDocument();
	});

	it("closes the creator on cancel, and the New Theme button toggles it", () => {
		show();
		fireEvent.click(screen.getByRole("button", { name: /New Theme/ }));
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByRole("button", { name: "Create Theme" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: /New Theme/ }));
		fireEvent.click(screen.getByRole("button", { name: /New Theme/ }));
		expect(screen.queryByRole("button", { name: "Create Theme" })).not.toBeInTheDocument();
	});
});

describe("CustomThemeEditor — the themes", () => {
	it("picks a theme, marks it, and shows its dark colours in dark mode", () => {
		const view = show({ theme: "dark", customThemes: [mine] });
		expect(screen.getByText("Calm blues")).toBeInTheDocument();
		const swatch = view.container.querySelector('[style*="background-color"]');
		expect(swatch).toHaveStyle({ backgroundColor: "#0F172A" });
		fireEvent.click(screen.getByText("Mine"));
		expect(latest.customThemeId).toBe("custom-1");
		expect(store().customThemeId).toBe("custom-1");
		expect(view.container.querySelector(".lucide-check")).toBeInTheDocument();
	});

	it("deleting the theme in use goes back to the built-in one; another theme leaves the choice", () => {
		const other = { ...mine, id: "custom-2", name: "Other", description: "" };
		show({ customThemes: [mine, other], customThemeId: "custom-1" });
		const card = (name: string) => screen.getByText(name).closest("div.relative") as HTMLElement;
		fireEvent.click(within(card("Other")).getByRole("button", { name: /Delete/ }));
		expect(latest.customThemeId).toBe("custom-1");
		fireEvent.click(within(card("Mine")).getByRole("button", { name: /Delete/ }));
		expect(latest.customThemes).toEqual([]);
		expect(latest.customThemeId).toBeNull();
		expect(store().customThemeId).toBeNull();
	});

	it("exports a theme as a JSON file named after it", async () => {
		const createObjectURL = vi.fn().mockReturnValue("blob:theme");
		const revokeObjectURL = vi.fn();
		Object.assign(URL, { createObjectURL, revokeObjectURL });
		let download = "";
		vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
			download = this.download;
		});
		show({ customThemes: [{ ...mine, name: "Deep  Sea" }] });
		fireEvent.click(screen.getByRole("button", { name: /Export/ }));
		expect(download).toBe("theme-deep-sea.json");
		const blob = createObjectURL.mock.calls[0][0] as Blob;
		expect(JSON.parse(await blob.text())).toMatchObject({ name: "Deep  Sea", colors, _exportVersion: "1.0" });
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:theme");
	});
});

describe("CustomThemeEditor — import", () => {
	let picker: HTMLInputElement | null = null;
	beforeEach(() => {
		picker = null;
		vi.spyOn(HTMLInputElement.prototype, "click").mockImplementation(function (this: HTMLInputElement) {
			picker = this;
		});
	});
	const choose = async (files: File[]) => {
		fireEvent.click(screen.getByRole("button", { name: /Import/ }));
		expect(picker?.accept).toBe(".json");
		Object.defineProperty(picker, "files", { value: files });
		await act(async () => {
			await picker?.onchange?.({ target: picker } as unknown as Event);
		});
	};

	it("adds a shared theme, keeping only its name, text fields and colours", async () => {
		vi.spyOn(Date, "now").mockReturnValue(7);
		show();
		const shared = { name: " Shared ", description: "From a friend", author: "Ana", colors, extra: "dropped" };
		await choose([new File([JSON.stringify(shared)], "t.json")]);
		expect(latest.customThemes?.[0]).toMatchObject({
			id: "imported-7",
			name: "Shared",
			description: "From a friend",
			author: "Ana",
			colors,
		});
		expect(latest.customThemes?.[0]).not.toHaveProperty("extra");
	});

	it("fills a missing description and author", async () => {
		show();
		await choose([new File([JSON.stringify({ name: "Bare", colors })], "t.json")]);
		expect(latest.customThemes?.[0]).toMatchObject({ description: "", author: "Imported" });
	});

	it.each([
		["no name", { colors }],
		["a blank name", { name: "  ", colors }],
		["a colour that is not #rrggbb", { name: "Bad", colors: { ...colors, bg: "red; } * { display:none" } }],
		["null", null],
	])("refuses a file with %s", async (_name, data) => {
		show();
		await choose([new File([JSON.stringify(data)], "t.json")]);
		expect(screen.getByText(/This file is not a theme/)).toBeInTheDocument();
		expect(latest.customThemes).toBeUndefined();
	});

	it("says a file is not JSON, and clears the message on the next import", async () => {
		show();
		await choose([new File(["{oops"], "t.json")]);
		expect(screen.getByText(/could not be read/)).toBeInTheDocument();
		await choose([]);
		await waitFor(() => expect(screen.queryByText(/could not be read/)).not.toBeInTheDocument());
		expect(latest.customThemes).toBeUndefined();
	});
});

describe("ThemeSelector", () => {
	it("a custom theme in use unmarks the built-in one, and a built-in pick leaves the custom one", () => {
		const view = show({ colorTheme: "ocean", customThemes: [mine], customThemeId: "custom-1" }, true);
		expect(view.container.querySelectorAll(".lucide-check")).toHaveLength(1);
		fireEvent.click(screen.getByText("Ocean"));
		expect(latest).toMatchObject({ colorTheme: "ocean", customThemeId: null });
		expect(store()).toMatchObject({ colorTheme: "ocean", customThemeId: null });
		expect(view.container.querySelectorAll(".lucide-check")).toHaveLength(1);
	});

	it("marks the default theme when none is saved", () => {
		const view = show({ colorTheme: undefined }, true);
		const marked = view.container.querySelector(".lucide-check")?.closest("button");
		expect(marked).toHaveTextContent("Default");
	});

	it.each([
		[true, "#0F172A"],
		[false, "#F0F4F8"],
	])("follows the system's dark mode (%s) in the swatches", (dark, background) => {
		vi.stubGlobal("matchMedia", (query: string) => ({ matches: dark, media: query }) as MediaQueryList);
		show({ theme: "system", customThemes: [mine] }, true);
		const card = screen.getByText("Mine").closest("button") as HTMLElement;
		expect(card.querySelector('[style*="background-color"]')).toHaveStyle({ backgroundColor: background });
		vi.unstubAllGlobals();
	});

	it("switches the light or dark mode", () => {
		show({}, true);
		fireEvent.click(screen.getByRole("button", { name: /Dark/ }));
		expect(latest.theme).toBe("dark");
		expect(store().theme).toBe("dark");
	});
});
