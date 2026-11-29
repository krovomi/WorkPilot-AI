/** The jsdom stand-in for Radix Select behaves as the tests that use it expect. */
import { fireEvent, render, screen } from "@testing-library/react";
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
});
