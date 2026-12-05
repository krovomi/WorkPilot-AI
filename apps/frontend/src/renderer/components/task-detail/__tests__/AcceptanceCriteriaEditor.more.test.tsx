/** @vitest-environment jsdom */
/**
 * The bullet editor of acceptance criteria, beyond the gestures covered next
 * to it: crossing bullets with the arrows only at their edges, moving a bullet
 * with Alt, Backspace on the last empty bullet, and the pastes that do not
 * open new bullets.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import { AcceptanceCriteriaEditor } from "../AcceptanceCriteriaEditor";
import {
	type CriterionDraft,
	toCriteria,
	toDrafts,
} from "../acceptance-criteria-draft";

afterEach(cleanup);

function Harness({ initial }: { readonly initial: string[] }) {
	const [drafts, setDrafts] = useState<CriterionDraft[]>(() => toDrafts(initial));
	return (
		<>
			<AcceptanceCriteriaEditor drafts={drafts} onChange={setDrafts} />
			<output data-testid="saved">{toCriteria(drafts).join(" | ")}</output>
		</>
	);
}

const bullets = () => screen.getAllByRole("textbox") as HTMLTextAreaElement[];
const values = () => bullets().map((b) => b.value);

/** Presses `key` with the caret at `caret` in `bullet`; true when the browser keeps the key. */
function press(bullet: HTMLTextAreaElement, key: string, caret: number, altKey = false) {
	bullet.focus();
	bullet.setSelectionRange(caret, caret);
	return fireEvent.keyDown(bullet, { key, altKey });
}

function paste(bullet: HTMLTextAreaElement, text: string, from: number, to = from) {
	bullet.focus();
	bullet.setSelectionRange(from, to);
	return fireEvent.paste(bullet, { clipboardData: { getData: () => text } });
}

describe("AcceptanceCriteriaEditor: arrows", () => {
	it("saves what is typed in a bullet, keeping the focus where it is", () => {
		render(<Harness initial={["first", "second"]} />);
		const [first, second] = bullets();
		second.focus();
		fireEvent.change(first, { target: { value: "first, edited" } });
		expect(screen.getByTestId("saved")).toHaveTextContent("first, edited | second");
		expect(document.activeElement).toBe(second);
	});

	it("goes up to the end of the bullet above only from the start of a bullet", () => {
		render(<Harness initial={["first", "second"]} />);
		const [first, second] = bullets();
		expect(press(second, "ArrowUp", 3)).toBe(true);
		expect(document.activeElement).toBe(second);

		expect(press(second, "ArrowUp", 0)).toBe(false);
		expect(document.activeElement).toBe(first);
		expect(first.selectionStart).toBe("first".length);
	});

	it("leaves ArrowUp to the browser on the first bullet", () => {
		render(<Harness initial={["first", "second"]} />);
		const [first] = bullets();
		expect(press(first, "ArrowUp", 0)).toBe(true);
		expect(document.activeElement).toBe(first);
	});

	it("goes down to the start of the bullet below only from the end of a bullet", () => {
		render(<Harness initial={["first", "second"]} />);
		const [first, second] = bullets();
		expect(press(first, "ArrowDown", 2)).toBe(true);
		expect(document.activeElement).toBe(first);

		expect(press(first, "ArrowDown", "first".length)).toBe(false);
		expect(document.activeElement).toBe(second);
		expect(second.selectionStart).toBe(0);
	});

	it("leaves ArrowDown to the browser on the last bullet", () => {
		render(<Harness initial={["first", "second"]} />);
		const [, second] = bullets();
		expect(press(second, "ArrowDown", "second".length)).toBe(true);
		expect(document.activeElement).toBe(second);
	});
});

describe("AcceptanceCriteriaEditor: moving with Alt", () => {
	it("moves a bullet up and down, keeping the focus on it", () => {
		render(<Harness initial={["a", "b", "c"]} />);
		expect(press(bullets()[1], "ArrowUp", 0, true)).toBe(false);
		expect(values()).toEqual(["b", "a", "c"]);
		expect(document.activeElement).toBe(bullets()[0]);

		press(bullets()[0], "ArrowDown", 0, true);
		press(bullets()[1], "ArrowDown", 0, true);
		expect(values()).toEqual(["a", "c", "b"]);
		expect(document.activeElement).toBe(bullets()[2]);
		expect(screen.getByTestId("saved")).toHaveTextContent("a | c | b");
	});

	it("does not move a bullet past either end", () => {
		render(<Harness initial={["a", "b"]} />);
		expect(press(bullets()[0], "ArrowUp", 0, true)).toBe(false);
		expect(press(bullets()[1], "ArrowDown", 1, true)).toBe(false);
		expect(values()).toEqual(["a", "b"]);
	});

	it("leaves other Alt keys to the browser", () => {
		render(<Harness initial={["a", "b"]} />);
		expect(press(bullets()[1], "Home", 0, true)).toBe(true);
		expect(values()).toEqual(["a", "b"]);
	});
});

describe("AcceptanceCriteriaEditor: removing", () => {
	it("keeps the last empty bullet on Backspace", () => {
		render(<Harness initial={[""]} />);
		expect(bullets()).toHaveLength(1);
		expect(press(bullets()[0], "Backspace", 0)).toBe(true);
		expect(bullets()).toHaveLength(1);
	});

	it("leaves a fresh empty bullet, focused, when the only one is removed", () => {
		render(<Harness initial={["only"]} />);
		fireEvent.click(screen.getByRole("button", { name: /1/ }));
		expect(values()).toEqual([""]);
		expect(document.activeElement).toBe(bullets()[0]);
		expect(screen.getByTestId("saved")).toHaveTextContent("");
	});

	it("focuses the bullet that took the place of the first one removed", () => {
		render(<Harness initial={["a", "b"]} />);
		fireEvent.click(screen.getByRole("button", { name: /1/ }));
		expect(values()).toEqual(["b"]);
		expect(document.activeElement).toBe(bullets()[0]);
	});
});

describe("AcceptanceCriteriaEditor: pasting", () => {
	it("pastes nothing from a block of blank lines", () => {
		render(<Harness initial={["kept"]} />);
		expect(paste(bullets()[0], "\n  \n\n", 2)).toBe(false);
		expect(values()).toEqual(["kept"]);
	});

	it("keeps a block with a single criterion in the bullet, around the selection", () => {
		render(<Harness initial={["Given X then Y"]} />);
		expect(paste(bullets()[0], "a user\n", 6, 7)).toBe(false);
		expect(values()).toEqual(["Given a user then Y"]);
		expect(bullets()).toHaveLength(1);
	});

	it("splits several lines into bullets, the text after the caret ending the last one", () => {
		render(<Harness initial={["start|end", "other"]} />);
		paste(bullets()[0], "one\ntwo\nthree", 6);
		expect(values()).toEqual(["start|one", "two", "threeend", "other"]);
		expect(document.activeElement).toBe(bullets()[2]);
	});
});

describe("AcceptanceCriteriaEditor: a parent that does not take the change", () => {
	it("forgets the focus it meant for a bullet that never came", () => {
		const onChange = vi.fn();
		const drafts = toDrafts(["a"]);
		const { rerender } = render(<AcceptanceCriteriaEditor drafts={drafts} onChange={onChange} />);
		press(bullets()[0], "Enter", 1);
		expect(onChange).toHaveBeenCalledTimes(1);

		const other = toDrafts(["b"]);
		rerender(<AcceptanceCriteriaEditor drafts={other} onChange={onChange} />);
		expect(values()).toEqual(["b"]);
		expect(document.activeElement).not.toBe(bullets()[0]);
	});
});
