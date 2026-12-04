/**
 * @vitest-environment jsdom
 */
/**
 * The Learning Loop dialog on its real store: what it loads when it opens on a
 * project, an analysis run, followed and cancelled (closing cancels it too), its
 * outcome, and each learned pattern, opened, switched off or deleted.
 *
 * The rules learned from reviews are their own section, with their own test.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { LearningPattern } from "../../../../shared/types/learning-loop";
import { useLearningLoopStore } from "../../../stores/learning-loop-store";
import { useProjectStore } from "../../../stores/project-store";
import { LearningLoopDialog } from "../LearningLoopDialog";

const h = vi.hoisted(() => ({
	loadLearningPatterns: vi.fn(),
	loadLearningSummary: vi.fn(),
	loadReviewLessons: vi.fn(),
	startLearningAnalysis: vi.fn(),
	cancelLearningAnalysis: vi.fn(),
	toggleLearningPattern: vi.fn(),
	deleteLearningPattern: vi.fn(),
}));

vi.mock("../../../stores/learning-loop-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../stores/learning-loop-store")>()),
	...h,
}));

vi.mock("../ReviewLessonsSection", () => ({
	ReviewLessonsSection: ({ projectDir }: { projectDir: string }) => <p>{`lessons of ${projectDir}`}</p>,
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

function pattern(overrides: Partial<LearningPattern> = {}): LearningPattern {
	return {
		pattern_id: "p1",
		category: "qa_pattern",
		pattern_type: "success",
		source: "qa_feedback",
		description: "Run the linter before QA",
		confidence: 0.85,
		occurrence_count: 3,
		agent_phase: "coding",
		context_tags: ["lint", "ts"],
		actionable_instruction: "Run pnpm lint first.",
		first_seen: "",
		last_seen: "",
		applied_count: 4,
		success_after_apply: 3,
		source_build_ids: [],
		enabled: true,
		effectiveness_rate: 0.75,
		...overrides,
	};
}

function openOn(state: Partial<ReturnType<typeof useLearningLoopStore.getState>> = {}) {
	act(() => useLearningLoopStore.setState({ isOpen: true, ...state }));
}

beforeEach(() => {
	vi.clearAllMocks();
	useLearningLoopStore.getState().reset();
	useLearningLoopStore.setState({ isOpen: false });
	useProjectStore.setState({ projects: [{ id: "p1", name: "Shop", path: "/repo/shop" } as never], selectedProjectId: "p1" });
});

describe("opening", () => {
	it("loads the project's patterns, summary and review rules, and shows the summary", () => {
		render(<LearningLoopDialog />);
		expect(h.loadLearningPatterns).not.toHaveBeenCalled();
		openOn({
			summary: { total_patterns: 4, enabled_count: 3, disabled_count: 1, average_confidence: 0.723, total_builds_analyzed: 9 } as never,
		});
		expect(h.loadLearningPatterns).toHaveBeenCalledWith("/repo/shop");
		expect(h.loadLearningSummary).toHaveBeenCalledWith("/repo/shop");
		expect(h.loadReviewLessons).toHaveBeenCalledWith("/repo/shop");
		expect(screen.getByText("72%")).toBeInTheDocument();
		expect(screen.getByText("9")).toBeInTheDocument();
		expect(screen.getByText("lessons of /repo/shop")).toBeInTheDocument();
		expect(screen.getByText(tr("learningLoop:empty.title"))).toBeInTheDocument();
		expect(screen.getByRole("button", { name: tr("learningLoop:actions.analyze") })).toBeEnabled();
	});

	it("asks for a project when none is selected, and starts nothing", () => {
		useProjectStore.setState({ selectedProjectId: null });
		render(<LearningLoopDialog />);
		openOn({ summary: { total_patterns: 0 } as never });
		expect(screen.getByText(tr("learningLoop:errors.noProject"))).toBeInTheDocument();
		expect(h.loadLearningPatterns).not.toHaveBeenCalled();
		expect(screen.queryByText(/lessons of/)).toBeNull();
		expect(screen.queryByText(tr("learningLoop:summary.totalPatterns"))).toBeNull();
		expect(screen.getByRole("button", { name: tr("learningLoop:actions.analyze") })).toBeDisabled();
	});

	it("shows a spinner while loading, instead of the empty state", () => {
		render(<LearningLoopDialog />);
		openOn({ isLoading: true });
		expect(screen.queryByText(tr("learningLoop:empty.title"))).toBeNull();
	});
});

describe("an analysis", () => {
	it("starts on the project, follows its output and is cancelled", () => {
		render(<LearningLoopDialog />);
		openOn();
		fireEvent.click(screen.getByRole("button", { name: tr("learningLoop:actions.analyze") }));
		expect(h.startLearningAnalysis).toHaveBeenCalledWith("/repo/shop");
		act(() => useLearningLoopStore.setState({ phase: "analyzing", status: "" }));
		expect(screen.getByText(tr("learningLoop:status.analyzing"))).toBeInTheDocument();
		expect(screen.queryByText(/lessons of/)).toBeNull();
		act(() => useLearningLoopStore.setState({ status: "Reading build 3", streamingOutput: "line 1" }));
		expect(screen.getByText("Reading build 3")).toBeInTheDocument();
		const output = screen.getByText("line 1");
		Object.defineProperty(output, "scrollHeight", { configurable: true, value: 480 });
		act(() => useLearningLoopStore.setState({ streamingOutput: "line 1\nline 2" }));
		expect(output.scrollTop).toBe(480);
		fireEvent.click(screen.getByRole("button", { name: tr("common:actions.cancel") }));
		expect(h.cancelLearningAnalysis).toHaveBeenCalledTimes(1);
		expect(screen.queryByRole("button", { name: tr("learningLoop:actions.analyze") })).toBeNull();
	});

	it("is cancelled when the dialog closes during it, and not otherwise", () => {
		render(<LearningLoopDialog />);
		openOn({ phase: "analyzing" });
		fireEvent.click(screen.getAllByRole("button", { name: tr("common:actions.close") })[0]);
		expect(h.cancelLearningAnalysis).toHaveBeenCalledTimes(1);
		expect(useLearningLoopStore.getState().isOpen).toBe(false);
		openOn({ phase: "complete" });
		fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
		expect(h.cancelLearningAnalysis).toHaveBeenCalledTimes(1);
		expect(useLearningLoopStore.getState().isOpen).toBe(false);
	});

	it("says when it is complete, and shows its error", () => {
		render(<LearningLoopDialog />);
		openOn({ phase: "complete" });
		expect(screen.getByRole("status")).toHaveTextContent(tr("learningLoop:status.complete"));
		act(() => useLearningLoopStore.setState({ phase: "error", error: "backend down" }));
		expect(screen.getByRole("alert")).toHaveTextContent("backend down");
		expect(screen.queryByText(tr("learningLoop:empty.title"))).toBeNull();
	});
});

describe("a learned pattern", () => {
	it("shows its category, phase, confidence and repeats, then its details once opened", async () => {
		await i18n.changeLanguage("fr");
		render(<LearningLoopDialog />);
		openOn({ patterns: [pattern()] });
		expect(screen.getByText(tr("learningLoop:patterns.title", { count: 1 }))).toBeInTheDocument();
		expect(screen.getByText(tr("learningLoop:categories.qa_pattern"))).toBeInTheDocument();
		expect(screen.getByText("coding")).toBeInTheDocument();
		expect(screen.getByText("85%")).toHaveClass("text-success");
		expect(screen.getByText("×3")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: tr("learningLoop:actions.reanalyze") })).toBeInTheDocument();
		const details = screen.getByRole("button", { name: tr("learningLoop:actions.toggleDetails") });
		expect(details).toHaveAttribute("aria-expanded", "false");
		fireEvent.click(details);
		expect(details).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByText("Run pnpm lint first.")).toBeInTheDocument();
		expect(screen.getByText(tr("learningLoop:patterns.applied", { count: 4 }))).toBeInTheDocument();
		expect(screen.getByText(tr("learningLoop:patterns.effectiveness", { rate: "75" }))).toBeInTheDocument();
		expect(screen.getByText(tr("learningLoop:patterns.sourceValue", { source: tr("learningLoop:sources.qa_feedback") }))).toBeInTheDocument();
		expect(screen.getByText("lint")).toBeInTheDocument();
		fireEvent.click(details);
		expect(screen.queryByText("Run pnpm lint first.")).toBeNull();
		await i18n.changeLanguage("en");
	});

	it("shows an unknown source as written, and nothing it has not got", () => {
		render(<LearningLoopDialog />);
		openOn({
			patterns: [
				pattern({
					pattern_type: "optimization",
					source: "imported" as never,
					category: "code_structure",
					confidence: 0.65,
					occurrence_count: 1,
					applied_count: 0,
					context_tags: [],
				}),
				pattern({ pattern_id: "p2", pattern_type: "odd" as never, category: "odd" as never, confidence: 0.3, description: "Low one" }),
			],
		});
		expect(screen.getByText("65%")).toHaveClass("text-warning");
		expect(screen.getByText("30%")).toHaveClass("text-destructive");
		expect(screen.queryByText("×1")).toBeNull();
		fireEvent.click(screen.getAllByRole("button", { name: tr("learningLoop:actions.toggleDetails") })[0]);
		expect(screen.getByText(tr("learningLoop:patterns.sourceValue", { source: "imported" }))).toBeInTheDocument();
		expect(screen.queryByText(tr("learningLoop:patterns.effectiveness", { rate: "75" }))).toBeNull();
		expect(screen.queryByText("lint")).toBeNull();
	});

	it("is switched on or off and deleted on the project", () => {
		render(<LearningLoopDialog />);
		openOn({ patterns: [pattern(), pattern({ pattern_id: "p2", enabled: false, description: "Off" })] });
		fireEvent.click(screen.getByTitle(tr("learningLoop:actions.disable")));
		expect(h.toggleLearningPattern).toHaveBeenCalledWith("/repo/shop", "p1");
		fireEvent.click(screen.getByTitle(tr("learningLoop:actions.enable")));
		expect(h.toggleLearningPattern).toHaveBeenCalledWith("/repo/shop", "p2");
		fireEvent.click(screen.getAllByTitle(tr("learningLoop:actions.delete"))[1]);
		expect(h.deleteLearningPattern).toHaveBeenCalledWith("/repo/shop", "p2");
	});

	it("is left alone when the project is gone", () => {
		render(<LearningLoopDialog />);
		openOn({ patterns: [pattern()] });
		act(() => useProjectStore.setState({ projects: [] }));
		fireEvent.click(screen.getByTitle(tr("learningLoop:actions.disable")));
		fireEvent.click(screen.getByTitle(tr("learningLoop:actions.delete")));
		fireEvent.click(screen.getByRole("button", { name: tr("learningLoop:actions.reanalyze") }));
		expect(h.toggleLearningPattern).not.toHaveBeenCalled();
		expect(h.deleteLearningPattern).not.toHaveBeenCalled();
		expect(h.startLearningAnalysis).not.toHaveBeenCalled();
	});
});
