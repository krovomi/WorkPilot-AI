/**
 * The memories tab: where the shared brain lives and what it holds by kind,
 * a search with its hits, and the browser whose filters narrow the memories,
 * every figure and label in the app's language.
 */
import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { MemoryEpisode, MemoryStatus } from "../../../../shared/types";
import { MemoriesTab } from "../MemoriesTab";

vi.mock("../MemoryCard", () => ({
	MemoryCard: ({ memory, actions }: { memory: MemoryEpisode; actions?: { projectId: string } }) => (
		<p data-testid="memory">{`${memory.id} ${actions ? actions.projectId : "read-only"}`}</p>
	),
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`context:${key}`, options);
const onSearch = vi.fn();

const memory = (id: string, type: string, content = "x"): MemoryEpisode => ({
	id,
	type: type as MemoryEpisode["type"],
	timestamp: "2026-11-14T10:00:00Z",
	content,
});

const MEMORIES = [
	memory("pr", "pr_review"),
	memory("pr-by-content", "session_insight", JSON.stringify({ prNumber: 3, verdict: "comment" })),
	memory("session", "session_insight"),
	memory("outcome", "task_outcome"),
	memory("map", "codebase_map"),
	memory("pattern", "pattern"),
	memory("gotcha", "gotcha"),
	memory("qa", "qa_result"),
];

const AVAILABLE: MemoryStatus = { enabled: true, available: true, database: "brain", dbPath: "/vault" };

function show(props: Partial<Parameters<typeof MemoriesTab>[0]> = {}) {
	return render(
		<MemoriesTab
			memoryStatus={AVAILABLE}
			recentMemories={MEMORIES}
			memoriesLoading={false}
			searchResults={[]}
			searchLoading={false}
			onSearch={onSearch}
			{...props}
		/>,
	);
}

const filter = (key: string) => screen.getByRole("button", { name: new RegExp(`^${tr(`memories.${key}`)}`) });
const shownIds = () => screen.queryAllByTestId("memory").map((m) => m.textContent?.split(" ")[0]);

beforeEach(async () => {
	await i18n.changeLanguage("en");
	onSearch.mockReset();
});

describe("MemoriesTab", () => {
	it("says where the brain is and counts what it holds by kind, in the app's language", async () => {
		await i18n.changeLanguage("fr");
		show();
		expect(screen.getByText(tr("memories.connected"))).toBeInTheDocument();
		expect(screen.getByText("brain")).toBeInTheDocument();
		expect(screen.getByText("/vault")).toBeInTheDocument();
		const stat = (key: string) => screen.getByText(tr(`memories.${key}`), { selector: ".text-xs" }).previousElementSibling;
		expect(stat("total")).toHaveTextContent("8");
		expect(stat("prReviews")).toHaveTextContent("2");
		// Unknown kinds count as sessions.
		expect(stat("sessions")).toHaveTextContent("3");
		expect(stat("codebase")).toHaveTextContent("1");
		expect(stat("patterns")).toHaveTextContent("1");
		expect(stat("gotchas")).toHaveTextContent("1");
		expect(screen.getByText(tr("memories.shownOf", { shown: 8, count: 8 }))).toBeInTheDocument();
		expect(tr("memories.shownOf", { shown: 8, count: 8 })).toBe("8 sur 8 mémoires");
	});

	it("falls back on the default store and vault, or says the brain is the server's", () => {
		const { rerender } = show({ memoryStatus: { enabled: true, available: true } });
		expect(screen.getByText("WorkPilot Brain")).toBeInTheDocument();
		expect(screen.getByText("~/.workpilot/brain")).toBeInTheDocument();
		rerender(
			<MemoriesTab
				memoryStatus={{ enabled: true, available: true, onServer: true }}
				recentMemories={[]}
				memoriesLoading={false}
				searchResults={[]}
				searchLoading={false}
				onSearch={onSearch}
			/>,
		);
		expect(screen.getByText(tr("memories.onServer"))).toBeInTheDocument();
		// No memory yet: no counts.
		expect(screen.queryByText(tr("memories.total"))).toBeNull();
		expect(screen.getByText(tr("memories.noMemoriesYet"))).toBeInTheDocument();
	});

	it("says why the brain cannot be read, locally or on the server", () => {
		const { rerender } = show({ memoryStatus: null, recentMemories: [] });
		expect(screen.getByText(tr("memories.notAvailable"))).toBeInTheDocument();
		expect(screen.getByText(tr("memories.notConfigured"))).toBeInTheDocument();
		expect(screen.getByText(tr("memories.brainHint"))).toBeInTheDocument();
		const props = { recentMemories: [], memoriesLoading: false, searchResults: [], searchLoading: false, onSearch };
		rerender(<MemoriesTab memoryStatus={{ enabled: true, available: false, reason: "reasons.serverBrainNotCreated", onServer: true }} {...props} />);
		expect(screen.getByText(tr("memories.reasons.serverBrainNotCreated"))).toBeInTheDocument();
		expect(screen.getByText(tr("memories.serverBrainHint"))).toBeInTheDocument();
		rerender(<MemoriesTab memoryStatus={{ enabled: true, available: false, reason: "a reason main gave" }} {...props} />);
		expect(screen.getByText("a reason main gave")).toBeInTheDocument();
	});

	it("searches what is typed, from the button or Enter, never blank", () => {
		show();
		const field = screen.getByPlaceholderText(tr("memories.searchPlaceholder"));
		const button = screen.getByRole("button", { name: tr("memories.search") });
		fireEvent.click(button);
		fireEvent.change(field, { target: { value: "   " } });
		fireEvent.keyDown(field, { key: "Enter" });
		expect(onSearch).not.toHaveBeenCalled();
		fireEvent.change(field, { target: { value: "dates" } });
		fireEvent.keyDown(field, { key: "a" });
		expect(onSearch).not.toHaveBeenCalled();
		fireEvent.keyDown(field, { key: "Enter" });
		fireEvent.click(button);
		expect(onSearch).toHaveBeenCalledTimes(2);
		expect(onSearch).toHaveBeenCalledWith("dates");
	});

	it("lists the hits with their kind and score, and blocks a second search meanwhile", async () => {
		await i18n.changeLanguage("fr");
		const { rerender } = show({
			searchResults: [
				{ type: "pr_gotcha", content: "Prices are cents", score: 0.912, verified: false },
				{ type: "odd_kind_here", content: "Something", score: 0.5 },
			],
			searchLoading: true,
		});
		expect(screen.getByText(tr("memories.resultsFound", { count: 2 }))).toBeInTheDocument();
		expect(screen.getByText(tr("memoryTypes.pr_gotcha"))).toBeInTheDocument();
		expect(screen.getByText("odd kind here")).toBeInTheDocument();
		expect(screen.getByText(tr("memories.score", { score: "0.91" }))).toBeInTheDocument();
		expect(screen.getAllByTestId("memory-unverified")).toHaveLength(1);
		expect(screen.getByRole("button", { name: tr("memories.search") })).toBeDisabled();

		rerender(
			<MemoriesTab
				memoryStatus={AVAILABLE}
				recentMemories={MEMORIES}
				memoriesLoading={false}
				searchResults={[{ type: "gotcha", content: "One", score: 1 }]}
				searchLoading={false}
				onSearch={onSearch}
			/>,
		);
		expect(screen.getByText(tr("memories.resultsFound", { count: 1 }))).toBeInTheDocument();
	});

	it("narrows the browser to one kind, and keeps empty kinds out of reach", () => {
		show({ recentMemories: MEMORIES.filter((m) => m.id !== "map") });
		expect(shownIds()).toHaveLength(7);
		expect(filter("codebase")).toBeDisabled();
		fireEvent.click(filter("prReviews"));
		expect(shownIds()).toEqual(["pr", "pr-by-content"]);
		expect(screen.getByText(tr("memories.shownOf", { shown: 2, count: 7 }))).toBeInTheDocument();
		fireEvent.click(filter("gotchas"));
		expect(shownIds()).toEqual(["gotcha"]);
		fireEvent.click(filter("patterns"));
		expect(shownIds()).toEqual(["pattern"]);
		fireEvent.click(filter("sessions"));
		expect(shownIds()).toEqual(["session", "outcome", "qa"]);
		fireEvent.click(filter("filterAll"));
		expect(shownIds()).toHaveLength(7);
	});

	it("offers to show them all when the kind picked has no memory left", () => {
		const { rerender } = show();
		fireEvent.click(filter("codebase"));
		expect(shownIds()).toEqual(["map"]);
		const props = { memoryStatus: AVAILABLE, memoriesLoading: false, searchResults: [], searchLoading: false, onSearch };
		rerender(<MemoriesTab recentMemories={MEMORIES.filter((m) => m.id !== "map")} {...props} />);
		expect(screen.getByText(tr("memories.noMatchingMemories"))).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("memories.showAll") }));
		expect(shownIds()).toHaveLength(7);
	});

	it("waits while the memories load", () => {
		const { container } = show({ memoriesLoading: true, recentMemories: [] });
		expect(container.querySelector(".animate-spin")).not.toBeNull();
		expect(screen.queryByText(tr("memories.noMemoriesYet"))).toBeNull();
	});

	it("gives each card the lifecycle actions only on a project that can change them", () => {
		const { rerender } = show({ recentMemories: [MEMORIES[2]] });
		expect(screen.getByTestId("memory")).toHaveTextContent("session read-only");
		rerender(
			<MemoriesTab
				projectId="p1"
				onMemoryChanged={vi.fn()}
				memoryStatus={AVAILABLE}
				recentMemories={[MEMORIES[2]]}
				memoriesLoading={false}
				searchResults={[]}
				searchLoading={false}
				onSearch={onSearch}
			/>,
		);
		expect(within(screen.getByTestId("memory")).getByText("session p1")).toBeInTheDocument();
	});
});
