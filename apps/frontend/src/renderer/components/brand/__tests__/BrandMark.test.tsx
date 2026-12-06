import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { BrandMark } from "../BrandMark";

describe("BrandMark", () => {
	it("draws the four legs from faint to full --primary", () => {
		render(<BrandMark />);
		const legs = screen.getByTestId("brand-mark").querySelectorAll("path[data-leg]");
		expect(legs).toHaveLength(4);
		const strokes = Array.from(legs, (leg) => (leg as SVGPathElement).style.stroke);
		expect(strokes[0]).toContain("var(--primary) 45%");
		expect(strokes[3]).toContain("var(--primary) 100%");
	});

	it("cuts each leg under the next one, never the last", () => {
		render(<BrandMark />);
		const legs = screen.getByTestId("brand-mark").querySelectorAll("path[data-leg]");
		expect(legs[0].getAttribute("mask")).toMatch(/^url\(#.+-gap0\)$/);
		expect(legs[3].getAttribute("mask")).toBeNull();
	});

	it("keeps mask ids apart when the mark is drawn twice", () => {
		render(
			<>
				<BrandMark />
				<BrandMark />
			</>,
		);
		const ids = Array.from(document.querySelectorAll("mask"), (m) => m.id);
		expect(new Set(ids).size).toBe(ids.length);
	});

	it("switches to the thick drawing at 32 px and less, keeping the height", () => {
		const { rerender } = render(<BrandMark size={20} />);
		const svg = screen.getByTestId("brand-mark");
		expect(svg.getAttribute("height")).toBe("20");
		expect(svg.querySelector("path[data-leg]")?.getAttribute("stroke-width")).toBe("136");
		rerender(<BrandMark size={64} />);
		expect(svg.querySelector("path[data-leg]")?.getAttribute("stroke-width")).toBe("96");
		expect(svg.getAttribute("width")).toBe(String(Math.round((64 * 692) / 516)));
	});

	it("is decorative by default and named when given a label", () => {
		const { rerender } = render(<BrandMark />);
		expect(screen.getByTestId("brand-mark").getAttribute("aria-hidden")).toBe("true");
		rerender(<BrandMark label="WorkPilot AI" />);
		expect(screen.getByRole("img", { name: "WorkPilot AI" })).toBeTruthy();
	});
});
