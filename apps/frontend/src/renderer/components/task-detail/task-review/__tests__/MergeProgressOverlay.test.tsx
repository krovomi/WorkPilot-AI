/** @vitest-environment jsdom */
/**
 * MergeProgressOverlay: the stage of a running merge, a merge that has said
 * nothing for 30 seconds, its end (merged or failed), the conflicts and the
 * file being merged, and the log it can unfold.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../../shared/i18n";
import type { MergeLogEntry, MergeProgress } from "../../../../../shared/types";
import { MergeProgressOverlay } from "../MergeProgressOverlay";

function progress(over: Partial<MergeProgress> = {}): MergeProgress {
	return { stage: "analyzing", percent: 10, message: "", ...over };
}

const log: MergeLogEntry[] = [
	{ timestamp: "2026-12-05T10:00:00Z", type: "info", message: "Reading the base" },
	{ timestamp: "2026-12-05T10:00:05Z", type: "error", message: "src/a.ts could not be merged" },
];

function show(value: MergeProgress | null, entries: MergeLogEntry[] = []) {
	const view = render(<MergeProgressOverlay mergeProgress={value} logEntries={entries} />);
	return {
		...view,
		again: (next: MergeProgress | null) =>
			view.rerender(<MergeProgressOverlay mergeProgress={next} logEntries={entries} />),
	};
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe("MergeProgressOverlay", () => {
	it("shows nothing before a merge starts", () => {
		expect(show(null).container).toBeEmptyDOMElement();
	});

	it("names the stage, the conflicts and the file being merged", () => {
		show(progress({ stage: "resolving", percent: 42, details: { conflicts_found: 3, current_file: "src/app.ts" } }));
		expect(screen.getByText("Resolving conflicts")).toBeInTheDocument();
		expect(screen.getByText("42%")).toBeInTheDocument();
		expect(screen.getByText("3 found, 0 resolved")).toBeInTheDocument();
		expect(screen.getByText(/src\/app\.ts/)).toBeInTheDocument();
	});

	it("shows the backend's message for a stage it has no name for", () => {
		show(progress({ stage: "rebasing" as never, message: "Rebasing onto develop" }));
		expect(screen.getByText("Rebasing onto develop")).toBeInTheDocument();
	});

	it("says the merge stalled after 30 seconds without news, and recovers on the next update", () => {
		const view = show(progress());
		act(() => vi.advanceTimersByTime(29_999));
		expect(screen.getByText("Analyzing changes")).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(1));
		expect(screen.getByText("Merge stalled")).toBeInTheDocument();
		view.again(progress({ stage: "validating", percent: 80 }));
		expect(screen.getByText("Validating merge")).toBeInTheDocument();
	});

	it("ends the stall when the merge completes, and hides the file", () => {
		const view = show(progress({ details: { current_file: "src/app.ts" } }));
		act(() => vi.advanceTimersByTime(30_000));
		view.again(progress({ stage: "complete", percent: 100, details: { current_file: "src/app.ts" } }));
		expect(screen.getByText("Merge complete")).toBeInTheDocument();
		expect(screen.getByText("All changes have been merged successfully.")).toBeInTheDocument();
		expect(screen.queryByText(/src\/app\.ts/)).toBeNull();
		act(() => vi.advanceTimersByTime(60_000));
		expect(screen.queryByText("Merge stalled")).toBeNull();
	});

	it("says the merge failed", () => {
		show(progress({ stage: "error", percent: 60 }));
		expect(screen.getByText("Merge failed")).toBeInTheDocument();
		expect(screen.getByText("An error occurred during the merge process.")).toBeInTheDocument();
	});

	it("unfolds and folds the merge log", () => {
		show(progress(), log);
		fireEvent.click(screen.getByRole("button", { name: "View logs" }));
		expect(screen.getByText("Reading the base")).toBeInTheDocument();
		expect(screen.getByText("src/a.ts could not be merged")).toHaveClass("text-destructive");
		fireEvent.click(screen.getByRole("button", { name: "Hide logs" }));
		expect(screen.queryByText("Reading the base")).toBeNull();
	});

	it("stops watching for a stall once closed", () => {
		const clear = vi.spyOn(globalThis, "clearTimeout");
		show(progress()).unmount();
		expect(clear).toHaveBeenCalled();
		clear.mockRestore();
	});

	it("clears its timer when the merge goes away, and has none left to clear when closed", () => {
		const view = show(progress());
		view.again(null);
		expect(view.container).toBeEmptyDOMElement();
		const clear = vi.spyOn(globalThis, "clearTimeout");
		view.unmount();
		expect(clear).not.toHaveBeenCalled();
		clear.mockRestore();
	});
});
