/**
 * @vitest-environment jsdom
 */
/**
 * The log search box speaks the app's language: every label, the counter
 * and its plural come from the locale files, with no French fallback text
 * left in the code.
 */

import { createRef } from "react";
import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import i18n from "../../../shared/i18n";
import { DEFAULT_SEARCH_FLAGS, TaskLogsSearchBar } from "./TaskLogsSearchBar";

function bar(props: Partial<React.ComponentProps<typeof TaskLogsSearchBar>> = {}) {
	return (
		<TaskLogsSearchBar
			inputRef={createRef<HTMLInputElement>()}
			query="error"
			onQueryChange={vi.fn()}
			flags={DEFAULT_SEARCH_FLAGS}
			onFlagsChange={vi.fn()}
			regexError={null}
			isActive={true}
			isSearching={true}
			total={1}
			current={-1}
			onNext={vi.fn()}
			onPrevious={vi.fn()}
			phases={[]}
			phaseFilter={new Set()}
			onTogglePhase={vi.fn()}
			kindFilter={new Set()}
			onToggleKind={vi.fn()}
			activeFilterCount={0}
			onResetFilters={vi.fn()}
			{...props}
		/>
	);
}

const renderBar = (
	props: Partial<React.ComponentProps<typeof TaskLogsSearchBar>> = {},
) => render(bar(props));

afterEach(async () => {
	await act(() => i18n.changeLanguage("en"));
});

describe("TaskLogsSearchBar language", () => {
	it("writes every label and the counter in English", async () => {
		await act(() => i18n.changeLanguage("en"));
		const { rerender } = renderBar();

		expect(screen.getByText("1 result")).toBeInTheDocument();
		expect(
			screen.getByRole("textbox", { name: "Search logs" }),
		).toBeInTheDocument();
		for (const name of [
			"Previous match (Shift+Enter)",
			"Next match (Enter)",
			"Filters",
			"Clear search",
			"Match case (Alt+C)",
			"Match whole word (Alt+W)",
			"Use regular expression (Alt+R)",
		]) {
			expect(screen.getByRole("button", { name })).toBeInTheDocument();
		}
		expect(screen.queryByText(/résultat|Filtres/)).not.toBeInTheDocument();

		rerender(
			bar({ query: "", isSearching: false, total: 3, activeFilterCount: 1 }),
		);
		expect(screen.getByText("3 entries")).toBeInTheDocument();
	});

	it("names an invalid expression in English", async () => {
		await act(() => i18n.changeLanguage("en"));
		renderBar({ regexError: "Unterminated group" });

		expect(screen.getByText("Invalid expression")).toBeInTheDocument();
	});

	it("uses the French plural in French", async () => {
		await act(() => i18n.changeLanguage("fr"));
		renderBar({ total: 2 });

		expect(screen.getByText("2 résultats")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: "Filtres" }),
		).toBeInTheDocument();
	});
});
