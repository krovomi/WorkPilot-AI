/**
 * @vitest-environment jsdom
 */
/** The Overview's tabs follow the WAI-ARIA keys: arrows wrap, Home and End jump, others do nothing. */

import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import { PanelTabList } from "../PanelTabList";

afterEach(cleanup);

describe("PanelTabList", () => {
	it("moves the selection with the keyboard", () => {
		const onSelect = vi.fn();
		render(<PanelTabList taskId="t1" active="quality" onSelect={onSelect} badges={{ costs: 2 }} />);
		const tab = screen.getByRole("tab", { selected: true });
		for (const key of ["ArrowRight", "ArrowLeft", "Home", "End"]) fireEvent.keyDown(tab, { key });
		expect(onSelect.mock.calls.map(([id]) => id)).toEqual(["costs", "progress", "progress", "costs"]);
		fireEvent.keyDown(tab, { key: "a" });
		expect(onSelect).toHaveBeenCalledTimes(4);
		expect(screen.getAllByRole("tab")[2]).toHaveTextContent("2");
		fireEvent.click(screen.getAllByRole("tab")[0]);
		expect(onSelect).toHaveBeenLastCalledWith("progress");
	});
});
