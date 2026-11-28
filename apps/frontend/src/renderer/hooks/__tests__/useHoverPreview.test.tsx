/**
 * Hover intent of a card preview: opens after a rest, closes on leave with a
 * grace, re-opens at once just after another preview closed, ignores touch,
 * a pointer on the card's own controls and a focus that is not the keyboard's.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	CARD_PREVIEW_CLOSE_DELAY_MS,
	CARD_PREVIEW_OPEN_DELAY_MS,
	CARD_PREVIEW_WARM_MS,
	resetHoverPreviewWarmthForTests,
	useHoverPreview,
} from "../useHoverPreview";

function Card({ enabled = true, id = "card" }: { readonly enabled?: boolean; readonly id?: string }) {
	const { open, onOpenChange, triggerProps } = useHoverPreview(enabled);
	return (
		<div>
			<div data-testid={id} role="option" aria-selected={false} tabIndex={0} {...triggerProps}>
				<span data-testid={`${id}-text`}>Title</span>
				<button type="button">Menu</button>
				{createPortal(<span data-testid={`${id}-portal`}>Menu item</span>, document.body)}
			</div>
			<output data-testid={`${id}-state`}>{open ? "open" : "closed"}</output>
			<button type="button" onClick={() => onOpenChange(false)}>{`close ${id}`}</button>
			<button type="button" onClick={() => onOpenChange(true)}>{`ask ${id}`}</button>
		</div>
	);
}

const state = (id = "card") => screen.getByTestId(`${id}-state`).textContent;
const move = (target: Element, pointerType = "mouse") => fireEvent.pointerMove(target, { pointerType });
const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

beforeEach(() => {
	vi.useFakeTimers();
	resetHoverPreviewWarmthForTests();
});
afterEach(() => vi.useRealTimers());

describe("useHoverPreview", () => {
	it("opens after the rest, once however much the pointer moves", () => {
		render(<Card />);
		const card = screen.getByTestId("card");
		move(screen.getByTestId("card-text"));
		wait(CARD_PREVIEW_OPEN_DELAY_MS - 100);
		move(card);
		wait(100);
		expect(state()).toBe("open");
		move(card);
		expect(state()).toBe("open");
	});

	it("does not open when the pointer leaves before the rest, nor for touch", () => {
		render(<Card />);
		const card = screen.getByTestId("card");
		move(card, "touch");
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		expect(state()).toBe("closed");
		move(card);
		fireEvent.pointerLeave(card);
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		expect(state()).toBe("closed");
	});

	it("stays open when the pointer comes back within the grace, closes after it", () => {
		render(<Card />);
		const card = screen.getByTestId("card");
		move(card);
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		fireEvent.pointerLeave(card);
		fireEvent.pointerLeave(card);
		wait(CARD_PREVIEW_CLOSE_DELAY_MS - 50);
		move(card);
		fireEvent.pointerLeave(card);
		wait(CARD_PREVIEW_CLOSE_DELAY_MS - 50);
		expect(state()).toBe("open");
		wait(50);
		expect(state()).toBe("closed");
	});

	it("opens the next card at once just after one closed, and waits again later", () => {
		render(
			<>
				<Card id="a" />
				<Card id="b" />
			</>,
		);
		move(screen.getByTestId("a"));
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		fireEvent.pointerDown(screen.getByTestId("a"));
		expect(state("a")).toBe("closed");
		move(screen.getByTestId("b"));
		expect(state("b")).toBe("open");

		fireEvent.click(screen.getByRole("button", { name: "close b" }));
		wait(CARD_PREVIEW_WARM_MS);
		fireEvent.pointerLeave(screen.getByTestId("a"));
		move(screen.getByTestId("a"));
		expect(state("a")).toBe("closed");
	});

	it("does not open again while it is waiting, and comes back within the grace before it opened", () => {
		render(<Card />);
		const card = screen.getByTestId("card");
		move(card);
		fireEvent.pointerLeave(card);
		move(card);
		move(card);
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		expect(state()).toBe("open");
	});

	it("closes on the card's own controls and on a portalled child, and never opens on a press", () => {
		render(<Card />);
		const card = screen.getByTestId("card");
		move(card);
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		move(screen.getByRole("button", { name: "Menu" }));
		expect(state()).toBe("closed");

		move(card);
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		move(screen.getByTestId("card-portal"));
		expect(state()).toBe("closed");

		fireEvent.pointerDown(card);
		move(card);
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		expect(state()).toBe("closed");
	});

	it("only opens on a keyboard focus of the card itself, and closes on blur", () => {
		render(<Card />);
		const card = screen.getByTestId("card");
		const matches = vi.spyOn(card, "matches");
		matches.mockReturnValue(false);
		fireEvent.focus(card);
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		expect(state()).toBe("closed");

		fireEvent.focus(screen.getByRole("button", { name: "Menu" }));
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		expect(state()).toBe("closed");

		matches.mockImplementation(() => {
			throw new SyntaxError("unknown pseudo-class");
		});
		fireEvent.focus(card);
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		expect(state()).toBe("open");
		fireEvent.blur(card);
		expect(state()).toBe("closed");
	});

	it("honours a close asked by Radix, never an open, and closes when disabled", () => {
		const { rerender } = render(<Card />);
		fireEvent.click(screen.getByRole("button", { name: "ask card" }));
		expect(state()).toBe("closed");
		move(screen.getByTestId("card"));
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		rerender(<Card enabled={false} />);
		expect(state()).toBe("closed");
		move(screen.getByTestId("card"));
		wait(CARD_PREVIEW_OPEN_DELAY_MS);
		expect(state()).toBe("closed");
	});

	it("clears a pending open when unmounted", () => {
		const { unmount } = render(<Card />);
		move(screen.getByTestId("card"));
		unmount();
		expect(() => wait(CARD_PREVIEW_OPEN_DELAY_MS)).not.toThrow();
	});
});
