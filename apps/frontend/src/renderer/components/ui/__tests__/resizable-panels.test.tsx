/**
 * @vitest-environment jsdom
 */
/**
 * The split layout: the width it starts from (a stored one only when it is
 * valid), a drag with the mouse or a finger kept between the bounds, the
 * keyboard on the separator, and the width it keeps once the drag ends.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ResizablePanels } from "../resizable-panels";

const KEY = "panels-width";

function renderPanels(props: Partial<Parameters<typeof ResizablePanels>[0]> = {}) {
	const view = render(<ResizablePanels leftPanel={<p>left</p>} rightPanel={<p>right</p>} storageKey={KEY} {...props} />);
	const container = view.container.firstElementChild as HTMLElement;
	const rect = { left: 100, width: 1000 };
	vi.spyOn(container, "getBoundingClientRect").mockImplementation(() => ({ ...rect }) as DOMRect);
	return { ...view, rect, separator: screen.getByRole("separator") };
}

const width = () => Number(screen.getByRole("separator").getAttribute("aria-valuenow"));

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe("the width it starts from", () => {
	it.each([
		["40", 40],
		["not a number", 50],
		["90", 50],
		["10", 50],
	])("starts from a stored %s at %i", (stored, expected) => {
		localStorage.setItem(KEY, stored);
		renderPanels();
		expect(width()).toBe(expected);
	});

	it("uses the default without storage, and when the storage cannot be read or written", () => {
		const plain = render(<ResizablePanels leftPanel={null} rightPanel={null} defaultLeftWidth={45} />);
		expect(width()).toBe(45);
		plain.unmount();
		vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
			throw new Error("private");
		});
		vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
			throw new Error("quota");
		});
		const { separator } = renderPanels({ defaultLeftWidth: 60 });
		expect(separator).toHaveAttribute("aria-valuenow", "60");
	});
});

describe("a drag", () => {
	it("follows the mouse between the bounds and keeps the width once released", () => {
		const { separator, getByText } = renderPanels();
		fireEvent.mouseDown(separator);
		expect(document.body.style.cursor).toBe("col-resize");
		expect(separator).toHaveAttribute("data-dragging", "true");
		fireEvent.mouseMove(document, { clientX: 450 });
		expect(width()).toBe(35);
		expect(getByText("left").parentElement).toHaveStyle({ width: "35%" });
		expect(getByText("right").parentElement).toHaveStyle({ width: "65%" });
		// Not saved while dragging.
		expect(localStorage.getItem(KEY)).toBe("50");
		fireEvent.mouseMove(document, { clientX: 1100 });
		expect(width()).toBe(70);
		fireEvent.mouseMove(document, { clientX: 0 });
		expect(width()).toBe(30);
		fireEvent.mouseUp(document);
		expect(localStorage.getItem(KEY)).toBe("30");
		expect(document.body.style.cursor).toBe("");
		expect(document.body.style.userSelect).toBe("");
		fireEvent.mouseMove(document, { clientX: 600 });
		expect(width()).toBe(30);
	});

	it("ignores a container with no width", () => {
		const { separator, rect } = renderPanels();
		rect.width = 0;
		fireEvent.mouseDown(separator);
		fireEvent.mouseMove(document, { clientX: 450 });
		fireEvent.touchMove(document, { touches: [{ clientX: 450 }] });
		expect(width()).toBe(50);
	});

	it("follows a finger, and ignores a move with no touch", () => {
		const { separator } = renderPanels();
		fireEvent.touchStart(separator, { touches: [{ clientX: 500 }] });
		fireEvent.touchMove(document, { touches: [{ clientX: 700 }] });
		expect(width()).toBe(60);
		fireEvent.touchMove(document, { touches: [] });
		expect(width()).toBe(60);
		fireEvent.touchEnd(document);
		expect(localStorage.getItem(KEY)).toBe("60");
		expect(separator).toHaveAttribute("data-dragging", "false");
	});
});

describe("the keyboard", () => {
	it("moves the separator with the arrows, Home and End, inside the bounds", () => {
		const { separator } = renderPanels({ minLeftWidth: 20, maxLeftWidth: 80 });
		expect(separator).toHaveAccessibleName("Resize the panels");
		fireEvent.keyDown(separator, { key: "ArrowRight" });
		expect(width()).toBe(52);
		fireEvent.keyDown(separator, { key: "ArrowLeft" });
		fireEvent.keyDown(separator, { key: "ArrowLeft" });
		expect(width()).toBe(48);
		fireEvent.keyDown(separator, { key: "End" });
		expect(width()).toBe(80);
		fireEvent.keyDown(separator, { key: "ArrowRight" });
		expect(width()).toBe(80);
		fireEvent.keyDown(separator, { key: "Home" });
		expect(width()).toBe(20);
		fireEvent.keyDown(separator, { key: "Enter" });
		expect(width()).toBe(20);
		expect(localStorage.getItem(KEY)).toBe("20");
	});
});
