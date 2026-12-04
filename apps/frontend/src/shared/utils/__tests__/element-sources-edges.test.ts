/**
 * Finding the source of a pointed element, on its edges: the gap of a flex
 * box, the aria label, a long paragraph cut to its first words, a placeholder,
 * and two files that score the same.
 */
import { describe, expect, it } from "vitest";
import { markersOf, type PointedNode, pickStyles, rankCandidates } from "../element-sources";

const node = (attributes: Record<string, string>, outerHtml = "<div></div>"): PointedNode => ({
	tag: "div",
	attributes,
	path: [],
	outerHtml,
	styles: {},
	url: "http://localhost:3000/",
});

describe("element sources", () => {
	it("keeps a row gap as the gap, but not a normal one", () => {
		expect(pickStyles({ "row-gap": "12px" }).gap).toBe("12px");
		expect(pickStyles({ "row-gap": "normal" }).gap).toBeUndefined();
	});

	it("marks the aria label, a placeholder and the first words of a long paragraph", () => {
		const long = "Every invoice you send is kept for ten years and can be exported at any time from this page.";
		const kinds = markersOf(node({ "aria-label": "Close dialog", placeholder: "Search invoices" }, `<p>${long}</p>`));
		expect(kinds).toEqual(
			expect.arrayContaining([
				{ kind: "aria", value: "Close dialog", weight: 6 },
				{ kind: "placeholder", value: "Search invoices", weight: 4 },
				{ kind: "text", value: "Every invoice you send is kept for ten", weight: 4 },
			]),
		);
	});

	it("orders files with the same score by path", () => {
		const files = [
			{ path: "src/b.tsx", text: '<button aria-label="Close dialog" />' },
			{ path: "src/a.tsx", text: '<button aria-label="Close dialog" />' },
		];
		expect(rankCandidates(files, [{ kind: "aria", value: "Close dialog", weight: 6 }]).map((c) => c.path)).toEqual([
			"src/a.tsx",
			"src/b.tsx",
		]);
	});
});
