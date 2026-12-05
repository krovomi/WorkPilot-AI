/**
 * @vitest-environment jsdom
 */
/**
 * The searchable combobox: the chosen option on its trigger, a search over
 * labels and descriptions, groups, and the keyboard (arrows wrapping, Home,
 * End, Enter, Escape) moving an active option that a new search resets.
 */
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { Combobox, type ComboboxOption } from "../combobox";

const OPTIONS: ComboboxOption[] = [
	{ value: "main", label: "main", group: "Local", icon: <i>local</i>, badge: <b>default</b> },
	{ value: "develop", label: "develop", group: "Local", description: "integration branch" },
	{ value: "origin/main", label: "origin/main", group: "Remote" },
	{ value: "origin/feature", label: "origin/feature", group: "Remote" },
];

const onValueChange = vi.fn();
const scrollIntoView = vi.fn();

function Harness({ initial = "", options = OPTIONS, ...props }: { initial?: string; options?: ComboboxOption[]; disabled?: boolean; placeholder?: string; searchPlaceholder?: string; emptyMessage?: string }) {
	const [value, setValue] = useState(initial);
	return (
		<Combobox
			id="branch"
			value={value}
			options={options}
			onValueChange={(v) => {
				onValueChange(v);
				setValue(v);
			}}
			{...props}
		/>
	);
}

const trigger = () => screen.getByRole("combobox");
const search = () => screen.getByRole("searchbox");
const press = (key: string) => fireEvent.keyDown(search(), { key });
const active = () => {
	const id = search().getAttribute("aria-activedescendant");
	return id ? document.getElementById(id)?.textContent : undefined;
};

function open() {
	fireEvent.click(trigger());
	act(() => vi.runOnlyPendingTimers());
}

beforeAll(() => {
	HTMLElement.prototype.scrollIntoView = scrollIntoView;
});

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers({ shouldAdvanceTime: true });
	act(() => {
		void i18n.changeLanguage("en");
	});
});

// Unmount while the fake clock still runs, then fire what the unmount queued (Radix's
// focus scope sends its unmount event on a timer): a clock left advancing would fire
// it after this file's DOM is gone.
afterEach(() => {
	cleanup();
	act(() => vi.runOnlyPendingTimers());
	vi.useRealTimers();
});

describe("the trigger", () => {
	it("shows a translated placeholder until an option is chosen", async () => {
		render(<Harness />);
		expect(trigger().textContent).toBe(i18n.t("common:selectSearch.choose"));

		await act(() => i18n.changeLanguage("fr"));
		expect(trigger().textContent).toBe("Choisir…");
	});

	it("shows the chosen option with its icon and badge, or the placeholder given", () => {
		const { rerender } = render(<Harness initial="main" />);
		expect(trigger().textContent).toBe("localmaindefault");

		rerender(<Harness initial="nope" placeholder="Pick a branch" />);
		expect(trigger().textContent).toBe("localmaindefault");
	});

	it("uses the placeholder given and stays closed when disabled", () => {
		render(<Harness placeholder="Pick a branch" disabled />);
		expect(trigger().textContent).toBe("Pick a branch");
		expect(trigger()).toHaveProperty("disabled", true);
		fireEvent.click(trigger());
		expect(screen.queryByRole("listbox")).toBeNull();
		expect(trigger().getAttribute("aria-expanded")).toBe("false");
	});
});

describe("choosing an option", () => {
	it("opens on the search, focused, with every option under its group", () => {
		render(<Harness initial="develop" />);
		open();

		expect(trigger().getAttribute("aria-expanded")).toBe("true");
		expect(trigger().getAttribute("aria-controls")).toBe(screen.getByRole("listbox").id);
		expect(document.activeElement).toBe(search());
		expect(search().getAttribute("placeholder")).toBe(i18n.t("common:selectSearch.placeholder"));
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
			"localmaindefault",
			"develop",
			"origin/main",
			"origin/feature",
		]);
		expect(screen.getByText("Local")).toBeTruthy();
		expect(screen.getByText("Remote").className).toContain("border-t");
		expect(screen.getByRole("option", { name: "develop" }).getAttribute("aria-selected")).toBe("true");
	});

	it("chooses an option with a click and closes", () => {
		render(<Harness />);
		open();
		fireEvent.click(screen.getByRole("option", { name: "origin/main" }));

		expect(onValueChange).toHaveBeenCalledWith("origin/main");
		expect(screen.queryByRole("listbox")).toBeNull();
		expect(trigger().textContent).toBe("origin/main");
	});

	it("filters on the label or the description, and says when nothing matches", () => {
		render(<Harness emptyMessage="No branch" searchPlaceholder="Find a branch" />);
		open();
		expect(screen.getByRole("listbox").getAttribute("aria-label")).toBe("Find a branch");

		fireEvent.change(search(), { target: { value: "ORIGIN" } });
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["origin/main", "origin/feature"]);
		fireEvent.change(search(), { target: { value: "integration" } });
		expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual(["develop"]);
		fireEvent.change(search(), { target: { value: "release" } });
		expect(screen.queryAllByRole("option")).toHaveLength(0);
		expect(screen.getByText("No branch")).toBeTruthy();
		fireEvent.change(search(), { target: { value: "  " } });
		expect(screen.getAllByRole("option")).toHaveLength(4);
	});

	it("names the list after the trigger's placeholder when the search has none", () => {
		render(<Harness placeholder="Pick a branch" searchPlaceholder="" />);
		open();
		expect(screen.getByRole("listbox").getAttribute("aria-label")).toBe("Pick a branch");
	});

	it("says nothing matches in the app's language by default", () => {
		render(<Harness options={[]} />);
		open();
		expect(screen.getByText(i18n.t("common:selectSearch.empty"))).toBeTruthy();
	});

	it("clears the search when it closes", () => {
		render(<Harness />);
		open();
		fireEvent.change(search(), { target: { value: "feature" } });
		press("Escape");
		expect(screen.queryByRole("listbox")).toBeNull();

		open();
		expect((search() as HTMLInputElement).value).toBe("");
		expect(screen.getAllByRole("option")).toHaveLength(4);
	});
});

describe("the keyboard", () => {
	it("moves down and up, wrapping at both ends, and scrolls to the active option", () => {
		render(<Harness />);
		open();
		expect(active()).toBeUndefined();

		press("ArrowDown");
		expect(active()).toBe("localmaindefault");
		expect(scrollIntoView).toHaveBeenCalledWith({ block: "nearest" });
		press("ArrowUp");
		expect(active()).toBe("origin/feature");
		press("ArrowDown");
		expect(active()).toBe("localmaindefault");
		press("ArrowDown");
		expect(active()).toBe("develop");
		press("ArrowUp");
		expect(active()).toBe("localmaindefault");
	});

	it("jumps to the first or last option, and follows the mouse", () => {
		render(<Harness />);
		open();
		press("End");
		expect(active()).toBe("origin/feature");
		press("Home");
		expect(active()).toBe("localmaindefault");
		fireEvent.mouseEnter(screen.getByRole("option", { name: "origin/main" }));
		expect(active()).toBe("origin/main");
		press("Tab");
		expect(active()).toBe("origin/main");
	});

	it("chooses the active option with Enter, and ignores Enter with none", () => {
		render(<Harness />);
		open();
		press("Enter");
		expect(onValueChange).not.toHaveBeenCalled();

		press("End");
		press("Enter");
		expect(onValueChange).toHaveBeenCalledWith("origin/feature");
		expect(screen.queryByRole("listbox")).toBeNull();
	});

	it("does not choose an option of the previous list after a new search", () => {
		render(<Harness />);
		open();
		press("ArrowDown");
		press("ArrowDown");
		expect(active()).toBe("develop");

		fireEvent.change(search(), { target: { value: "origin" } });
		expect(active()).toBeUndefined();
		press("Enter");
		expect(onValueChange).not.toHaveBeenCalled();
	});

	it("leaves Home and End alone on an empty list", () => {
		render(<Harness options={[]} />);
		open();
		press("Home");
		press("End");
		expect(active()).toBeUndefined();
	});
});
