/**
 * @vitest-environment jsdom
 */
/** Pointed elements: each with its image, source and instruction; sent only once all are filled. */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { PointedElementSummary } from "../../../../shared/types/preview-point";
import { type PointedDraft, PointedElementsPanel } from "../PointedElementsPanel";

afterEach(cleanup);

const withSource: PointedElementSummary = {
	id: "e1",
	selector: "button#buy",
	text: "Buy",
	candidates: [
		{ path: "src/Cart.tsx", line: 12 },
		{ path: "src/Buy.tsx", line: 3 },
		{ path: "src/Other.tsx", line: 1 },
	],
	image: "data:image/png;base64,AA==",
};
const bare: PointedElementSummary = { id: "e2", selector: "div.x", text: "", candidates: [], image: null };

function panel(drafts: PointedDraft[], busy = false, handlers = { onChange: vi.fn(), onRemove: vi.fn(), onSend: vi.fn() }) {
	render(<PointedElementsPanel drafts={drafts} busy={busy} error={null} sentNote={null} {...handlers} />);
	return handlers;
}

describe("PointedElementsPanel", () => {
	it("shows each element with what renders it, and edits or removes it", () => {
		const h = panel([
			{ element: withSource, text: "disable it" },
			{ element: bare, text: "" },
		]);
		expect(screen.getByAltText("Image of button#buy")).toBeInTheDocument();
		expect(screen.queryByAltText("Image of div.x")).toBeNull();
		expect(screen.getByText("src/Cart.tsx:12, src/Buy.tsx:3")).toBeInTheDocument();
		expect(screen.getByText(/No file of the task contains this element/)).toBeInTheDocument();
		// One element still says nothing: nothing is sent yet.
		expect(screen.getByRole("button", { name: "Send the 2 elements to the agent" })).toBeDisabled();
		fireEvent.change(screen.getByRole("textbox", { name: "What to change about div.x" }), {
			target: { value: "hide" },
		});
		expect(h.onChange).toHaveBeenCalledWith("e2", "hide");
		fireEvent.click(screen.getByRole("button", { name: "Remove div.x" }));
		expect(h.onRemove).toHaveBeenCalledWith("e2");
	});

	it("waits while a send is in flight", () => {
		panel([{ element: withSource, text: "disable it" }], true);
		expect(screen.getByRole("button", { name: "Send to the agent" })).toBeDisabled();
	});
});
