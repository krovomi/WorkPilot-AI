/**
 * The translation view: the history of the project open, the source pasted,
 * the result as it streams then with its tests, a copy of what is shown, the
 * failure to dismiss, and the run to start or cancel, dates and counts in the
 * app's language.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { formatAppDateTime } from "../../../lib/date-format";
import { useCrossLangTranslationStore } from "../../../stores/cross-language-translation-store";
import { useProjectStore } from "../../../stores/project-store";
import { CrossLanguageTranslationDashboard } from "../CrossLanguageTranslationDashboard";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`crossLanguageTranslation:${key}`, options);
const actions = {
	loadLanguages: vi.fn(),
	loadHistory: vi.fn(),
	translate: vi.fn(),
	cancelTranslation: vi.fn(),
	clearHistory: vi.fn(),
	clearError: vi.fn(),
	swapLanguages: vi.fn(),
};
const writeText = vi.fn();

function openProject(path: string | null) {
	act(() => {
		useProjectStore.setState({
			projects: path ? [{ id: "p1", path, name: "shop" }] : [],
			activeProjectId: path ? "p1" : null,
			selectedProjectId: path ? "p1" : null,
		} as never);
	});
}

function setStore(state: Partial<ReturnType<typeof useCrossLangTranslationStore.getState>>) {
	act(() => {
		useCrossLangTranslationStore.setState(state);
	});
}

const button = (key: string) => screen.getByRole("button", { name: tr(key) });

beforeEach(async () => {
	await i18n.changeLanguage("en");
	for (const fn of [...Object.values(actions), writeText]) fn.mockReset();
	writeText.mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	openProject("/repo");
	setStore({
		...actions,
		sourceLang: "python",
		targetLang: "typescript",
		inputCode: "",
		outputCode: "",
		testCode: "",
		resultLang: "typescript",
		streamBuffer: "",
		status: "idle",
		history: [],
		error: null,
	});
});

afterEach(() => {
	vi.useRealTimers();
});

describe("CrossLanguageTranslationDashboard", () => {
	it("loads the languages and the history of the project open", () => {
		const { rerender } = render(<CrossLanguageTranslationDashboard />);
		expect(actions.loadLanguages).toHaveBeenCalled();
		expect(actions.loadHistory).toHaveBeenCalledWith("/repo");
		expect(screen.getByText(tr("history.empty"))).toBeInTheDocument();
		openProject(null);
		rerender(<CrossLanguageTranslationDashboard />);
		expect(actions.loadHistory).toHaveBeenCalledTimes(1);
	});

	it("lists past runs with their status, date and size, in the app's language", async () => {
		await i18n.changeLanguage("fr");
		setStore({
			history: [
				{ id: "a", started_at: "2026-11-02T16:30:00Z", source_lang: "python", target_lang: "go", lines: 12, status: "complete" },
				{ id: "b", started_at: "not a date", source_lang: "cobol", target_lang: "typescript", status: "unknown" as never },
			],
		});
		render(<CrossLanguageTranslationDashboard />);
		expect(screen.getByText("Python → Go")).toBeInTheDocument();
		expect(screen.getByText(tr("historyStatus.complete"))).toBeInTheDocument();
		expect(screen.getByText(`${formatAppDateTime("2026-11-02T16:30:00Z")} · ${tr("history.lines", { count: 12 })}`)).toBeInTheDocument();
		// A language or a status this version does not know keeps its own name.
		expect(screen.getByText("cobol → TypeScript")).toBeInTheDocument();
		expect(screen.getByText("unknown")).toBeInTheDocument();
		expect(screen.getByText("not a date")).toBeInTheDocument();

		fireEvent.click(button("history.clear"));
		expect(actions.clearHistory).toHaveBeenCalledWith("/repo");
	});

	it("clears no history once no project is open", () => {
		openProject(null);
		setStore({ history: [{ id: "a", started_at: "2026-11-02T16:30:00Z", source_lang: "python", target_lang: "go", status: "failed" }] });
		render(<CrossLanguageTranslationDashboard />);
		fireEvent.click(button("history.clear"));
		expect(actions.clearHistory).not.toHaveBeenCalled();
	});

	it("translates the code pasted, counting its lines, between two languages", () => {
		render(<CrossLanguageTranslationDashboard />);
		expect(button("actions.translate")).toBeDisabled();
		setStore({ inputCode: "def total():\n    return 1\n\n" });
		expect(screen.getByText(tr("history.lines", { count: 2 }))).toBeInTheDocument();
		fireEvent.click(button("actions.translate"));
		expect(actions.translate).toHaveBeenCalledWith("/repo");

		setStore({ targetLang: "python" });
		expect(screen.getByText(tr("languages.same"))).toBeInTheDocument();
		expect(button("actions.translate")).toBeDisabled();
	});

	it("types into the source, and keeps the options and the swap", () => {
		const { rerender } = render(<CrossLanguageTranslationDashboard />);
		fireEvent.change(screen.getByPlaceholderText(tr("editor.placeholder")), { target: { value: "print(1)" } });
		expect(useCrossLangTranslationStore.getState().inputCode).toBe("print(1)");
		setStore({ preserveComments: true, generateTests: false });
		rerender(<CrossLanguageTranslationDashboard />);
		fireEvent.click(screen.getByRole("checkbox", { name: tr("options.preserveComments") }));
		fireEvent.click(screen.getByRole("checkbox", { name: tr("options.generateTests") }));
		expect(useCrossLangTranslationStore.getState()).toMatchObject({ preserveComments: false, generateTests: true });
		fireEvent.click(button("languages.swap"));
		expect(actions.swapLanguages).toHaveBeenCalled();
	});

	it("shows the run, then what it streams, and cancels it", () => {
		setStore({ status: "translating", inputCode: "x = 1" });
		render(<CrossLanguageTranslationDashboard />);
		expect(screen.getByText(tr("editor.translating"))).toBeInTheDocument();
		expect(screen.getByPlaceholderText(tr("editor.placeholder"))).toBeDisabled();
		setStore({ streamBuffer: "const x" });
		expect(screen.getByText("const x")).toBeInTheDocument();
		fireEvent.click(button("actions.cancel"));
		expect(actions.cancelTranslation).toHaveBeenCalledWith("/repo");
	});

	it("cancels nothing once the project is gone", () => {
		openProject(null);
		setStore({ status: "translating" });
		render(<CrossLanguageTranslationDashboard />);
		fireEvent.click(button("actions.cancel"));
		expect(actions.cancelTranslation).not.toHaveBeenCalled();
	});

	it("shows the translation and its tests, copying the one shown", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		setStore({ outputCode: "export const total = 1;", testCode: "test('total', () => {});", resultLang: "go" });
		render(<CrossLanguageTranslationDashboard />);
		expect(screen.getByText(tr("editor.result", { language: "Go" }))).toBeInTheDocument();
		expect(screen.getByText("export const total = 1;")).toBeInTheDocument();
		const copy = button("actions.copy");
		await act(async () => {
			fireEvent.click(copy);
		});
		expect(writeText).toHaveBeenLastCalledWith("export const total = 1;");
		expect(copy.querySelector(".lucide-check")).not.toBeNull();
		act(() => {
			vi.advanceTimersByTime(1500);
		});
		expect(copy.querySelector(".lucide-copy")).not.toBeNull();

		fireEvent.click(screen.getByRole("button", { name: tr("editor.tabs.tests") }));
		expect(screen.getByText("test('total', () => {});")).toBeInTheDocument();
		await act(async () => {
			fireEvent.click(copy);
		});
		expect(writeText).toHaveBeenLastCalledWith("test('total', () => {});");
		fireEvent.click(screen.getByRole("button", { name: tr("editor.tabs.code") }));
		expect(screen.getByText("export const total = 1;")).toBeInTheDocument();

		// A new result opens on its translation.
		fireEvent.click(screen.getByRole("button", { name: tr("editor.tabs.tests") }));
		setStore({ outputCode: "export const total = 2;" });
		expect(screen.getByText("export const total = 2;")).toBeInTheDocument();
	});

	it("copies nothing before a result, and stays quiet when the clipboard refuses", async () => {
		render(<CrossLanguageTranslationDashboard />);
		expect(button("actions.copy")).toBeDisabled();
		writeText.mockRejectedValue(new Error("denied"));
		setStore({ outputCode: "x" });
		await act(async () => {
			fireEvent.click(button("actions.copy"));
		});
		expect(button("actions.copy").querySelector(".lucide-copy")).not.toBeNull();
		Object.defineProperty(navigator, "clipboard", { value: undefined, configurable: true });
		await act(async () => {
			fireEvent.click(button("actions.copy"));
		});
		expect(writeText).toHaveBeenCalledTimes(1);
	});

	it("shows main's error until it is dismissed", () => {
		setStore({ error: "The model refused" });
		render(<CrossLanguageTranslationDashboard />);
		expect(within(screen.getByRole("alert")).getByText("The model refused")).toBeInTheDocument();
		fireEvent.click(button("actions.dismiss"));
		expect(actions.clearError).toHaveBeenCalled();
	});
});
