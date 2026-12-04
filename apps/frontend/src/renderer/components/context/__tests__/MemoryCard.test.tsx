/** @vitest-environment jsdom */
/**
 * A memory card shows what was learned: a note the brain recorded (a gotcha,
 * a pattern) is plain text and reads as it is; a session insight is JSON and
 * opens on its sections.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import "../../../../shared/i18n";
import type { MemoryEpisode } from "../../../../shared/types";
import { MemoryCard } from "../MemoryCard";

const memory = (overrides: Partial<MemoryEpisode>): MemoryEpisode => ({
	id: "m1",
	type: "gotcha",
	timestamp: "2026-11-29T10:00:00+00:00",
	content: "",
	...overrides,
});

afterEach(cleanup);

describe("MemoryCard", () => {
	it("shows a plain-text note as it is, with nothing to expand", () => {
		render(
			<MemoryCard
				memory={memory({
					content: "  The cart total is rounded twice\nRound once, at checkout.\n",
				})}
			/>,
		);

		expect(screen.getByText(/The cart total is rounded twice/)).toHaveTextContent(
			"The cart total is rounded twice Round once, at checkout.",
		);
		expect(screen.queryByRole("button")).not.toBeInTheDocument();
	});

	it("shows no body for a blank note", () => {
		const { container } = render(<MemoryCard memory={memory({ content: "   " })} />);

		expect(container.querySelector("p")).toBeNull();
	});

	it("reads a note that happens to be a JSON number as text", () => {
		render(<MemoryCard memory={memory({ content: "42" })} />);

		expect(screen.getByText("42")).toBeInTheDocument();
	});

	it("opens a session insight on what worked", () => {
		render(
			<MemoryCard
				memory={memory({
					type: "session_insight",
					content: JSON.stringify({ spec_id: "001-cart", what_worked: ["Rounded once"] }),
				})}
			/>,
		);

		expect(screen.queryByText("Rounded once")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button"));
		expect(screen.getByText("Rounded once")).toBeInTheDocument();
		expect(screen.getByText("001-cart")).toBeInTheDocument();
	});
});
