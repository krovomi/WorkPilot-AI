/**
 * A sub-menu opens when the pointer hovers its item, whatever type the
 * browser gives that pointer: some setups report the mouse as a pen or a
 * touch, and Radix only follows a "mouse". A finger, which never hovers,
 * still opens it with a tap.
 */

import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeAll, describe, expect, it } from "vitest";
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from "../dropdown-menu";
import { hoverLeave, hoverMove } from "../menu-hover";

beforeAll(() => {
	Element.prototype.hasPointerCapture ??= () => false;
	Element.prototype.releasePointerCapture ??= () => undefined;
	Element.prototype.scrollIntoView ??= () => undefined;
});

function renderMenu() {
	render(
		<DropdownMenu open>
			<DropdownMenuTrigger>menu</DropdownMenuTrigger>
			<DropdownMenuContent>
				<DropdownMenuItem>Edit</DropdownMenuItem>
				<DropdownMenuSub>
					<DropdownMenuSubTrigger>Type</DropdownMenuSubTrigger>
					<DropdownMenuSubContent>
						<DropdownMenuItem>Bug</DropdownMenuItem>
					</DropdownMenuSubContent>
				</DropdownMenuSub>
			</DropdownMenuContent>
		</DropdownMenu>,
	);
	return screen.getByRole("menuitem", { name: "Type" });
}

const hover = (target: Element, pointerType: string, buttons = 0) =>
	fireEvent.pointerMove(target, { pointerType, pointerId: 3, buttons });

describe("dropdown sub-menus open on hover", () => {
	it.each(["mouse", "pen", "touch"])("with a pointer reported as %s", async (pointerType) => {
		const trigger = renderMenu();
		expect(trigger).toHaveAttribute("aria-expanded", "false");
		hover(trigger, pointerType);
		await waitFor(() => expect(trigger).toHaveAttribute("aria-expanded", "true"));
		expect(await screen.findByRole("menuitem", { name: "Bug" })).toBeInTheDocument();
	});

	it("lights the item under a hovering pen, like under a mouse", () => {
		renderMenu();
		const edit = screen.getByRole("menuitem", { name: "Edit" });
		hover(edit, "pen");
		expect(edit).toHaveFocus();
	});

	it("leaves a finger's drag alone: it is not a hover", async () => {
		const trigger = renderMenu();
		hover(trigger, "touch", 1);
		await new Promise((resolve) => setTimeout(resolve, 150));
		expect(trigger).toHaveAttribute("aria-expanded", "false");
	});
});

describe("menu-hover", () => {
	const event = (pointerType: string, buttons: number, pointerId = 9) =>
		({ pointerType, buttons, pointerId }) as unknown as Parameters<ReturnType<typeof hoverMove>>[0];

	it("reports a hover as a mouse's, and the leave that ends it", () => {
		const seen: string[] = [];
		const record = (e: { pointerType: string }) => seen.push(e.pointerType);
		hoverMove(record)(event("pen", 0));
		hoverLeave(record)(event("pen", 0));
		expect(seen).toEqual(["mouse", "mouse"]);
	});

	it("keeps a press and a leave it never saw hovering as they are", () => {
		const seen: string[] = [];
		const record = (e: { pointerType: string }) => seen.push(e.pointerType);
		hoverMove(record)(event("touch", 1, 4));
		hoverLeave(record)(event("touch", 0, 4));
		expect(seen).toEqual(["touch", "touch"]);
	});

	it("stops treating a pointer as hovering once it presses", () => {
		const seen: string[] = [];
		const record = (e: { pointerType: string }) => seen.push(e.pointerType);
		hoverMove(record)(event("pen", 0, 5));
		hoverMove(record)(event("pen", 1, 5));
		hoverLeave(record)(event("pen", 1, 5));
		expect(seen).toEqual(["mouse", "pen", "pen"]);
	});

	it("works without a handler of its own", () => {
		expect(() => hoverMove()(event("pen", 0))).not.toThrow();
		expect(() => hoverLeave()(event("pen", 0))).not.toThrow();
	});
});
