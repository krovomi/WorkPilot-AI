/** @vitest-environment jsdom */
/**
 * TaskLogsSearchBar: the query box and its keys, the three options, the
 * counter in each of its states, the previous/next buttons, and the filter
 * panel (phases, kinds, reset).
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { TaskLogPhase } from "../../../../shared/types";
import type { LogEntryKind } from "../../../../shared/utils/task-logs-search";
import { DEFAULT_SEARCH_FLAGS, TaskLogsSearchBar } from "../TaskLogsSearchBar";

type Props = Parameters<typeof TaskLogsSearchBar>[0];

function show(over: Partial<Props> = {}) {
	const props: Props = {
		inputRef: createRef<HTMLInputElement>(),
		query: "",
		onQueryChange: vi.fn(),
		flags: DEFAULT_SEARCH_FLAGS,
		onFlagsChange: vi.fn(),
		regexError: null,
		isActive: false,
		isSearching: false,
		total: 0,
		current: -1,
		onNext: vi.fn(),
		onPrevious: vi.fn(),
		phases: ["planning", "coding"] as TaskLogPhase[],
		phaseFilter: new Set<TaskLogPhase>(["planning"]),
		onTogglePhase: vi.fn(),
		kindFilter: new Set<LogEntryKind>(["error"]),
		onToggleKind: vi.fn(),
		activeFilterCount: 0,
		onResetFilters: vi.fn(),
		...over,
	};
	render(<TaskLogsSearchBar {...props} />);
	return props;
}

const box = () => screen.getByRole("textbox", { name: "Search logs" });

afterEach(cleanup);

describe("TaskLogsSearchBar", () => {
	it("types a query, and moves through the matches with Enter, Shift+Enter and F3", () => {
		const props = show({ query: "err", isActive: true, isSearching: true, total: 3 });
		fireEvent.change(box(), { target: { value: "error" } });
		expect(props.onQueryChange).toHaveBeenCalledWith("error");
		fireEvent.keyDown(box(), { key: "Enter" });
		fireEvent.keyDown(box(), { key: "F3" });
		fireEvent.keyDown(box(), { key: "Enter", shiftKey: true });
		expect(props.onNext).toHaveBeenCalledTimes(2);
		expect(props.onPrevious).toHaveBeenCalledTimes(1);
		expect(screen.getByText("3 results")).toBeInTheDocument();
	});

	it("clears the query with Escape or its button, and leaves Escape alone when empty", () => {
		const props = show({ query: "err" });
		fireEvent.keyDown(box(), { key: "Escape" });
		fireEvent.click(screen.getByRole("button", { name: "Clear search" }));
		expect(props.onQueryChange).toHaveBeenNthCalledWith(1, "");
		expect(props.onQueryChange).toHaveBeenNthCalledWith(2, "");
		cleanup();
		const empty = show();
		fireEvent.keyDown(box(), { key: "Escape" });
		expect(empty.onQueryChange).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: "Clear search" })).toBeNull();
	});

	it.each([
		["KeyC", "caseSensitive"],
		["KeyW", "wholeWord"],
		["KeyR", "regex"],
	] as const)("toggles an option with Alt and %s", (code, flag) => {
		const props = show();
		fireEvent.keyDown(box(), { key: "x", code, altKey: true });
		expect(props.onFlagsChange).toHaveBeenCalledWith({ ...DEFAULT_SEARCH_FLAGS, [flag]: true });
	});

	it("ignores Alt with another key, or with Ctrl or Cmd", () => {
		const props = show();
		fireEvent.keyDown(box(), { key: "x", code: "KeyX", altKey: true });
		fireEvent.keyDown(box(), { key: "c", code: "KeyC", altKey: true, ctrlKey: true });
		fireEvent.keyDown(box(), { key: "c", code: "KeyC", altKey: true, metaKey: true });
		fireEvent.keyDown(box(), { key: "c", code: "KeyC" });
		expect(props.onFlagsChange).not.toHaveBeenCalled();
	});

	it("turns an option off from its button, and shows it pressed", () => {
		const props = show({ flags: { ...DEFAULT_SEARCH_FLAGS, regex: true } });
		const regex = screen.getByRole("button", { name: "Use regular expression (Alt+R)" });
		expect(regex).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(regex);
		expect(props.onFlagsChange).toHaveBeenCalledWith(DEFAULT_SEARCH_FLAGS);
	});

	it("says the expression does not compile", () => {
		show({ query: "(", isActive: true, isSearching: true, regexError: "Unterminated group" });
		expect(screen.getByText("Invalid expression")).toHaveClass("text-destructive");
		expect(box()).toHaveAttribute("aria-invalid", "true");
		expect(box()).toHaveAttribute("title", "Unterminated group");
	});

	it("shows the position of the current match, or how many entries a filter keeps", () => {
		show({ isActive: true, isSearching: true, total: 4, current: 1 });
		expect(screen.getByText("2/4")).toBeInTheDocument();
		cleanup();
		show({ isActive: true, total: 1 });
		expect(screen.getByText("1 entry")).toBeInTheDocument();
	});

	it("moves with the arrows only when something narrows the list and matches", () => {
		const props = show({ isActive: true, total: 2 });
		fireEvent.click(screen.getByRole("button", { name: "Previous match (Shift+Enter)" }));
		fireEvent.click(screen.getByRole("button", { name: "Next match (Enter)" }));
		expect(props.onPrevious).toHaveBeenCalledTimes(1);
		expect(props.onNext).toHaveBeenCalledTimes(1);
		cleanup();
		show({ isActive: true, total: 0 });
		expect(screen.getByRole("button", { name: "Next match (Enter)" })).toBeDisabled();
		expect(screen.getByText("0 entries")).toBeInTheDocument();
	});

	it("opens the filters, toggles a phase and a kind, and resets them", () => {
		const props = show({ activeFilterCount: 2 });
		const filters = screen.getByRole("button", { name: "Filters" });
		expect(filters).toHaveTextContent("2");
		fireEvent.click(filters);
		expect(filters).toHaveAttribute("aria-expanded", "true");
		expect(screen.getByRole("button", { name: "Planning" })).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(screen.getByRole("button", { name: "Coding" }));
		expect(props.onTogglePhase).toHaveBeenCalledWith("coding");
		expect(screen.getByRole("button", { name: "Errors" })).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(screen.getByRole("button", { name: "Tools" }));
		expect(props.onToggleKind).toHaveBeenCalledWith("tool");
		fireEvent.click(screen.getByRole("button", { name: "Reset" }));
		expect(props.onResetFilters).toHaveBeenCalled();
		fireEvent.click(filters);
		expect(screen.queryByRole("button", { name: "Coding" })).toBeNull();
	});

	it("offers no reset when nothing is filtered", () => {
		show();
		fireEvent.click(screen.getByRole("button", { name: "Filters" }));
		expect(screen.queryByRole("button", { name: "Reset" })).toBeNull();
	});
});
