/**
 * A memory card: its type and session in the app's language, and, unfolded,
 * what the session learned. A PR review goes to its own card; a memory
 * written as plain text is shown as it is.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { MemoryEpisode } from "../../../../shared/types";
import { MemoryCard } from "../MemoryCard";
import { formatDate } from "../utils";

vi.mock("../PRReviewCard", () => ({
	PRReviewCard: ({ memory }: { memory: MemoryEpisode }) => <p>{`pr review card ${memory.id}`}</p>,
}));
vi.mock("../lifecycle/MemoryActions", () => ({
	MemoryActions: (props: { projectId: string; memoryId: string; pinned: boolean; unverified: boolean }) => (
		<p>{`actions ${props.projectId} ${props.memoryId} pinned=${props.pinned} unverified=${props.unverified}`}</p>
	),
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`context:${key}`, options);

const episode = (content: unknown, extra: Partial<MemoryEpisode> = {}): MemoryEpisode => ({
	id: "m1",
	type: "session_insight",
	timestamp: "2026-11-14T10:00:00+00:00",
	content: typeof content === "string" ? content : JSON.stringify(content),
	...extra,
});

const INSIGHT = {
	spec_id: "042-checkout",
	session_number: 3,
	subtasks_completed: ["subtask-1", "subtask-2"],
	what_worked: ["Small commits"],
	what_failed: ["Mocking the database"],
	recommendations_for_next_session: ["Run the e2e first"],
	discoveries: {
		file_insights: [
			{ path: "src/cart.ts", purpose: "Holds the basket", changes_made: "Added a total" },
			{ purpose: "A note without a file" },
		],
		patterns_discovered: ["Repository per aggregate", { pattern: "CQRS" }, { applies_to: "src/api" }, { other: 1 }, ""],
		gotchas_discovered: ["Dates are UTC", { gotcha: "Prices are cents" }, { trigger: "x" }, ""],
		approach_outcome: { success: true, approach_used: "TDD", why_it_worked: "Fast feedback", why_it_failed: "" },
		recommendations: ["Keep the fixtures small"],
		changed_files: ["src/cart.ts", "src/total.ts"],
	},
};

const expand = () => fireEvent.click(screen.getByRole("button", { name: tr("memoryCard.expand") }));

beforeEach(async () => {
	await i18n.changeLanguage("en");
});

describe("MemoryCard", () => {
	it("names the type, the session and the spec, in the app's language", async () => {
		await i18n.changeLanguage("fr");
		render(<MemoryCard memory={episode(INSIGHT)} />);
		expect(screen.getByText(tr("memoryTypes.session_insight"))).toBeInTheDocument();
		expect(tr("memoryTypes.session_insight")).not.toBe(i18n.t("context:memoryTypes.session_insight", { lng: "en" }));
		// The session number of the insight itself, when the memory has none.
		expect(screen.getByText(tr("memoryCard.session", { number: 3 }))).toBeInTheDocument();
		expect(screen.getByTitle("042-checkout")).toBeInTheDocument();
		expect(screen.getByText(formatDate("2026-11-14T10:00:00+00:00"))).toBeInTheDocument();
	});

	it("prefers the memory's own session number, and names an unknown type by its words", () => {
		render(<MemoryCard memory={episode({ what_worked: ["x"] }, { type: "brand_new_kind" as MemoryEpisode["type"], session_number: 9 })} />);
		expect(screen.getByText(tr("memoryCard.session", { number: 9 }))).toBeInTheDocument();
		expect(screen.getByText("brand new kind")).toBeInTheDocument();
	});

	it("unfolds everything the session learned, then folds it again", () => {
		render(<MemoryCard memory={episode(INSIGHT)} />);
		expect(screen.queryByText("Small commits")).toBeNull();
		expand();

		expect(screen.getByText("Small commits")).toHaveClass("text-success");
		expect(screen.getByText("Mocking the database")).toHaveClass("text-destructive");
		expect(screen.getByText(tr("memoryCard.approach"))).toBeInTheDocument();
		expect(screen.getByText("TDD")).toBeInTheDocument();
		expect(screen.getByText("Fast feedback")).toBeInTheDocument();
		// Both kinds of recommendation, counted together.
		const recommendations = screen.getByText(tr("memoryCard.recommendations")).parentElement as HTMLElement;
		expect(recommendations).toHaveTextContent("2");
		expect(screen.getByText("Run the e2e first")).toHaveClass("text-muted-foreground");
		expect(screen.getByText("Keep the fixtures small")).toBeInTheDocument();
		// A pattern or a gotcha written as an object shows its text, else the object itself.
		for (const text of ["Repository per aggregate", "CQRS", "src/api", '{"other":1}', "Dates are UTC", "Prices are cents", '{"trigger":"x"}']) {
			expect(screen.getByText(text)).toBeInTheDocument();
		}
		expect(screen.getAllByText("src/cart.ts")).toHaveLength(2);
		expect(screen.getByText("src/total.ts")).toBeInTheDocument();
		expect(screen.getByText("Holds the basket")).toBeInTheDocument();
		expect(screen.getByText("Added a total")).toBeInTheDocument();
		expect(screen.getByText("A note without a file")).toBeInTheDocument();
		expect(screen.getByText("subtask-2")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: tr("memoryCard.collapse") }));
		expect(screen.queryByText("Small commits")).toBeNull();
	});

	it("shows an approach that failed, and only the sections the session wrote", () => {
		render(
			<MemoryCard
				memory={episode({
					discoveries: {
						approach_outcome: { success: false, approach_used: "Big bang", why_it_failed: "Too many conflicts" },
						recommendations: ["Split the work"],
					},
				})}
			/>,
		);
		expand();
		expect(screen.getByText("Too many conflicts")).toHaveClass("text-destructive");
		expect(screen.getByText("Split the work")).toBeInTheDocument();
		expect(screen.queryByText(tr("memoryCard.whatWorked"))).toBeNull();
		expect(screen.queryByText(tr("memoryCard.whatFailed"))).toBeNull();
		expect(screen.queryByText(tr("memoryCard.patterns"))).toBeNull();
		expect(screen.queryByText(tr("memoryCard.gotchas"))).toBeNull();
		expect(screen.queryByText(tr("memoryCard.changedFiles"))).toBeNull();
		expect(screen.queryByText(tr("memoryCard.fileInsights"))).toBeNull();
		expect(screen.queryByText(tr("memoryCard.subtasksCompleted"))).toBeNull();
	});

	it("counts each section that has a single entry or none on its own", () => {
		render(<MemoryCard memory={episode({ what_worked: [], discoveries: { changed_files: ["a.ts"] } })} />);
		expand();
		expect(screen.getByText(tr("memoryCard.changedFiles"))).toBeInTheDocument();
		expect(screen.queryByText(tr("memoryCard.whatWorked"))).toBeNull();
	});

	it("counts the next-session advice alone when the discoveries have none", () => {
		render(<MemoryCard memory={episode({ recommendations_for_next_session: ["Read the ADRs"] })} />);
		expand();
		expect(screen.getByText(tr("memoryCard.recommendations")).parentElement).toHaveTextContent("1");
		expect(screen.getByText("Read the ADRs")).toBeInTheDocument();
	});

	it("offers nothing to unfold when the insight says nothing", () => {
		const { rerender } = render(<MemoryCard memory={episode({ spec_id: "042" })} />);
		expect(screen.queryByRole("button")).toBeNull();
		rerender(<MemoryCard memory={episode("   ", { type: "gotcha" })} />);
		expect(screen.queryByRole("button")).toBeNull();
	});

	it("shows a memory written as plain text, or as a bare JSON value, as it is", () => {
		const { rerender } = render(<MemoryCard memory={episode("Never push on Friday.", { type: "gotcha" })} />);
		// The note is the memory itself: shown at once, with nothing to unfold.
		expect(screen.getByText("Never push on Friday.").tagName).toBe("P");
		expect(screen.queryByRole("button")).toBeNull();
		rerender(<MemoryCard memory={episode("[1, 2]", { id: "m2", type: "gotcha" })} />);
		expect(screen.getByText("[1, 2]").tagName).toBe("P");
		rerender(<MemoryCard memory={episode("42", { id: "m3", type: "gotcha" })} />);
		expect(screen.getByText("42").tagName).toBe("P");
	});

	it("hands a PR review to its own card, by type or by content", () => {
		const { rerender } = render(<MemoryCard memory={episode("{}", { type: "pr_finding" })} />);
		expect(screen.getByText("pr review card m1")).toBeInTheDocument();
		rerender(<MemoryCard memory={episode({ prNumber: 12, verdict: "approve" }, { id: "m2" })} />);
		expect(screen.getByText("pr review card m2")).toBeInTheDocument();
		rerender(<MemoryCard memory={episode({ prNumber: 12 }, { id: "m3" })} />);
		expect(screen.queryByText(/pr review card/)).toBeNull();
	});

	it("carries the lifecycle actions of a local memory that has a vault path", () => {
		const onChanged = vi.fn();
		const { rerender } = render(
			<MemoryCard memory={episode("x", { path: "memory/x.md", pinned: true, verified: false })} actions={{ projectId: "p1", onChanged }} />,
		);
		expect(screen.getByText("actions p1 memory/x.md pinned=true unverified=true")).toBeInTheDocument();
		rerender(<MemoryCard memory={episode("x", { path: "memory/x.md" })} actions={{ projectId: "p1", onChanged }} />);
		expect(screen.getByText("actions p1 memory/x.md pinned=false unverified=false")).toBeInTheDocument();
		rerender(<MemoryCard memory={episode("x")} actions={{ projectId: "p1", onChanged }} />);
		expect(screen.queryByText(/^actions/)).toBeNull();
	});
});
