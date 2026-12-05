/** The jsdom stand-in for Radix Select behaves as the tests that use it expect. */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import {
	pick,
	Select,
	SelectContent,
	SelectGroup,
	SelectItem,
	SelectLabel,
	SelectSeparator,
	SelectTrigger,
	SelectValue,
	selects,
} from "./select-stub";

describe("select-stub", () => {
	it("renders every part, carries the value and picks an option", () => {
		const change = vi.fn();
		const view = render(
			<Select value="a" onValueChange={change}>
				<SelectTrigger id="pick">
					<SelectValue placeholder="choose" />
				</SelectTrigger>
				<SelectContent>
					<SelectGroup>
						<SelectLabel>group</SelectLabel>
						<SelectItem value="a">first</SelectItem>
						<SelectSeparator />
						<SelectItem value="b">second</SelectItem>
					</SelectGroup>
				</SelectContent>
			</Select>,
		);
		const [select] = selects(view.container);
		expect(select.dataset.value).toBe("a");
		expect(screen.getByText("choose")).toBeInTheDocument();
		expect(screen.getByText("group")).toBeInTheDocument();
		pick(select, "b");
		expect(change).toHaveBeenCalledWith("b");
		expect(() => pick(select, "zzz")).toThrow("no option zzz");
	});

	it("does nothing without a change handler or outside a Select", () => {
		const view = render(
			<>
				<Select>
					<SelectTrigger />
					<SelectItem value="x">inside</SelectItem>
				</Select>
				<Select disabled>
					<SelectItem value="z">off</SelectItem>
				</Select>
				<SelectItem value="y">outside</SelectItem>
			</>,
		);
		const [free, off] = selects(view.container);
		expect(free.dataset.value).toBe("");
		expect(off).toBeDisabled();
		fireEvent.click(screen.getByText("outside"));
		pick(free, "x");
		expect(screen.getByText("inside")).toBeInTheDocument();
	});

	it("gives the focus back to the trigger after a pick, unless prevented", () => {
		const keep = vi.fn((event: Event) => event.preventDefault());
		const view = render(
			<>
				<Select>
					<SelectTrigger id="free" />
					<SelectContent>
						<SelectItem value="a">plain</SelectItem>
					</SelectContent>
				</Select>
				<Select>
					<SelectTrigger id="kept" />
					<SelectContent onCloseAutoFocus={keep}>
						<SelectItem value="b">kept</SelectItem>
					</SelectContent>
				</Select>
			</>,
		);
		const [free, kept] = selects(view.container);
		act(() => pick(free, "a"));
		expect(document.activeElement).toBe(free.querySelector("[data-trigger]"));
		act(() => pick(kept, "b"));
		expect(keep).toHaveBeenCalledTimes(1);
		expect(document.activeElement).toBe(free.querySelector("[data-trigger]"));
	});

	it("finds an option whose value a CSS selector cannot hold", () => {
		const change = vi.fn();
		const view = render(
			<Select onValueChange={change}>
				<SelectItem value={"acme\u0000a1"}>nul</SelectItem>
			</Select>,
		);
		pick(selects(view.container)[0], "acme\u0000a1");
		expect(change).toHaveBeenCalledWith("acme\u0000a1");
	});
});
