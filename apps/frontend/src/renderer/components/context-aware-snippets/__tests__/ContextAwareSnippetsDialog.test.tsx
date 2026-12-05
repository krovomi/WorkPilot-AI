/**
 * The snippet dialog: the form (type, description, language or detection),
 * a run that can be cancelled or left to finish in the background, a failure
 * in the app's language with its detail underneath, and the snippet with what
 * of the project it followed, ready to copy.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { ContextAwareSnippetResult } from "../../../stores/context-aware-snippets-store";
import { useContextAwareSnippetsStore } from "../../../stores/context-aware-snippets-store";
import { useProjectStore } from "../../../stores/project-store";
import { ContextAwareSnippetsDialog } from "../ContextAwareSnippetsDialog";

const run = vi.hoisted(() => ({ start: vi.fn(), cancel: vi.fn(), reset: vi.fn() }));
vi.mock("../../../stores/context-aware-snippets-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../stores/context-aware-snippets-store")>()),
	startSnippetGeneration: run.start,
	cancelSnippetGeneration: run.cancel,
	resetSnippetRun: run.reset,
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`contextAwareSnippets:${key}`, options);
const writeText = vi.fn();

const RESULT: ContextAwareSnippetResult = {
	snippet: "export function total(items) {}",
	language: "typescript",
	description: "Sums the basket",
	context_used: ["src/cart.ts", "eslint config"],
	adaptations: ["Named export, as the project does"],
	reasoning: "The project never uses default exports.",
};

function setStore(state: Partial<ReturnType<typeof useContextAwareSnippetsStore.getState>>) {
	act(() => {
		useContextAwareSnippetsStore.setState(state);
	});
}

const button = (key: string) => screen.getByRole("button", { name: tr(key) });

beforeEach(async () => {
	await i18n.changeLanguage("en");
	for (const fn of [run.start, run.cancel, run.reset, writeText]) fn.mockReset();
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	Element.prototype.hasPointerCapture = () => false;
	Element.prototype.setPointerCapture = () => undefined;
	Element.prototype.releasePointerCapture = () => undefined;
	HTMLElement.prototype.scrollIntoView = vi.fn();
	act(() => {
		useProjectStore.setState({ selectedProjectId: "p1" });
		useContextAwareSnippetsStore.getState().reset();
		useContextAwareSnippetsStore.getState().openDialog("component");
	});
});

afterEach(() => {
	vi.useRealTimers();
});

describe("ContextAwareSnippetsDialog", () => {
	it("generates once a description is written, for the project open", () => {
		render(<ContextAwareSnippetsDialog />);
		expect(screen.getByText(tr("snippetType.descriptions.component"))).toBeInTheDocument();
		expect(button("actions.generate")).toBeDisabled();
		fireEvent.change(screen.getByLabelText(tr("snippetDescription.label")), { target: { value: "   " } });
		expect(button("actions.generate")).toBeDisabled();
		fireEvent.change(screen.getByLabelText(tr("snippetDescription.label")), { target: { value: "A basket total" } });
		fireEvent.click(button("actions.generate"));
		expect(run.start).toHaveBeenCalledWith("p1");
	});

	it("asks for a project first", () => {
		act(() => {
			useProjectStore.setState({ selectedProjectId: null });
		});
		setStore({ description: "A basket total" });
		render(<ContextAwareSnippetsDialog />);
		expect(screen.getByText(tr("errors.noProject"))).toBeInTheDocument();
		expect(button("actions.generate")).toBeDisabled();
	});

	it("picks the type, and a language by its own name once detection is off", async () => {
		const user = userEvent.setup();
		render(<ContextAwareSnippetsDialog />);
		await user.click(screen.getByLabelText(tr("snippetType.label")));
		await user.click(screen.getByRole("option", { name: tr("snippetType.options.hook") }));
		expect(useContextAwareSnippetsStore.getState().snippetType).toBe("hook");
		expect(screen.getByText(tr("snippetType.descriptions.hook"))).toBeInTheDocument();

		const detect = screen.getByRole("switch", { name: tr("language.autoDetect") });
		const languages = screen.getByLabelText(tr("language.label"));
		if (detect.getAttribute("aria-checked") === "false") await user.click(detect);
		expect(screen.getByText(tr("language.autoDetectDescription"))).toBeInTheDocument();
		expect(languages).toBeDisabled();
		await user.click(detect);
		expect(useContextAwareSnippetsStore.getState().autoDetectLanguage).toBe(false);
		expect(screen.queryByText(tr("language.autoDetectDescription"))).toBeNull();
		await user.click(screen.getByLabelText(tr("language.label")));
		expect(screen.getByRole("option", { name: "TypeScript" })).toBeInTheDocument();
		await user.click(screen.getByRole("option", { name: "C#" }));
		expect(useContextAwareSnippetsStore.getState().language).toBe("csharp");
	});

	it("shows the run with its live text, to cancel or leave running", () => {
		setStore({ description: "A basket total", phase: "generating", status: "", streamingOutput: "" });
		const view = render(<ContextAwareSnippetsDialog />);
		expect(screen.getByText(tr("status.context"))).toBeInTheDocument();
		expect(screen.getByText(tr("status.backgroundHint"))).toBeInTheDocument();
		expect(screen.queryByText(tr("result.streamingOutput"))).toBeNull();
		expect(screen.getByLabelText(tr("snippetDescription.label"))).toBeDisabled();

		setStore({ status: "generating", streamingOutput: "export function" });
		expect(screen.getByText(tr("status.generating"))).toBeInTheDocument();
		const live = screen.getByText("export function");
		Object.defineProperty(live, "scrollHeight", { value: 640, configurable: true });
		setStore({ streamingOutput: "export function total" });
		expect(screen.getByText("export function total").scrollTop).toBe(640);

		fireEvent.click(button("actions.cancel"));
		expect(run.cancel).toHaveBeenCalled();
		fireEvent.click(button("actions.runInBackground"));
		expect(useContextAwareSnippetsStore.getState().isOpen).toBe(false);
		expect(view.baseElement.querySelector("[role='dialog']")).toBeNull();
	});

	it("explains a failure in the app's language, the detail folded underneath", async () => {
		await i18n.changeLanguage("fr");
		setStore({ phase: "error", errorCode: "rate_limit", error: "HTTP 429 from provider" });
		render(<ContextAwareSnippetsDialog />);
		expect(screen.getByText(tr("status.error"))).toBeInTheDocument();
		expect(screen.getByText(tr("errors.codes.rate_limit"))).toBeInTheDocument();
		expect(tr("errors.codes.rate_limit")).not.toBe(i18n.t("contextAwareSnippets:errors.codes.rate_limit", { lng: "en" }));
		expect(screen.queryByText("HTTP 429 from provider")).toBeNull();
		fireEvent.click(screen.getByText(tr("errors.details")));
		expect(screen.getByText("HTTP 429 from provider")).toBeInTheDocument();
		fireEvent.click(button("actions.tryAgain"));
		expect(run.reset).toHaveBeenCalled();
	});

	it("names an unknown failure in general words, without a detail to unfold", () => {
		setStore({ phase: "error", errorCode: "something_new", error: null });
		const { rerender } = render(<ContextAwareSnippetsDialog />);
		expect(screen.getByText(tr("errors.codes.generic"))).toBeInTheDocument();
		expect(screen.queryByText(tr("errors.details"))).toBeNull();
		setStore({ errorCode: null });
		rerender(<ContextAwareSnippetsDialog />);
		expect(screen.getByText(tr("errors.codes.generic"))).toBeInTheDocument();
		// The footer's Close, before the dialog's corner one.
		fireEvent.click(screen.getAllByRole("button", { name: tr("actions.close") })[0]);
		expect(useContextAwareSnippetsStore.getState().isOpen).toBe(false);
	});

	it("shows the snippet and what it followed, and copies it for a while", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		writeText.mockResolvedValue(undefined);
		const onCopySnippet = vi.fn();
		setStore({ phase: "complete", result: RESULT });
		render(<ContextAwareSnippetsDialog onCopySnippet={onCopySnippet} />);
		expect(screen.getByText(`${tr("result.snippet")} (typescript)`)).toBeInTheDocument();
		expect(screen.getByText(RESULT.snippet)).toBeInTheDocument();
		expect(screen.getByText("Sums the basket")).toBeInTheDocument();
		expect(screen.getByText("eslint config")).toBeInTheDocument();
		expect(screen.getByText("Named export, as the project does")).toBeInTheDocument();
		expect(screen.getByText(RESULT.reasoning)).toBeInTheDocument();

		const [inline, footer] = screen.getAllByRole("button", { name: tr("actions.copy") });
		await act(async () => {
			fireEvent.click(inline);
		});
		expect(writeText).toHaveBeenCalledWith(RESULT.snippet);
		expect(onCopySnippet).toHaveBeenCalledWith(RESULT.snippet);
		expect(screen.getAllByRole("button", { name: tr("actions.copied") })).toHaveLength(2);
		act(() => {
			vi.advanceTimersByTime(2000);
		});
		expect(screen.getAllByRole("button", { name: tr("actions.copy") })).toHaveLength(2);
		await act(async () => {
			fireEvent.click(footer);
		});
		expect(writeText).toHaveBeenCalledTimes(2);

		fireEvent.click(button("actions.newSnippet"));
		expect(run.reset).toHaveBeenCalled();
	});

	it("leaves out what the result does not have, and copies without a listener", async () => {
		writeText.mockResolvedValue(undefined);
		setStore({ phase: "complete", result: { ...RESULT, language: "", context_used: [], adaptations: [], reasoning: "" } });
		render(<ContextAwareSnippetsDialog />);
		expect(screen.getByText(tr("result.snippet"))).toBeInTheDocument();
		expect(screen.queryByText(tr("result.contextUsed"))).toBeNull();
		expect(screen.queryByText(tr("result.adaptations"))).toBeNull();
		expect(screen.queryByText(tr("result.reasoning"))).toBeNull();
		await act(async () => {
			fireEvent.click(screen.getAllByRole("button", { name: tr("actions.copy") })[0]);
		});
		expect(writeText).toHaveBeenCalled();
	});

	it("stays as it was when the clipboard refuses", async () => {
		writeText.mockRejectedValue(new Error("denied"));
		const onCopySnippet = vi.fn();
		setStore({ phase: "complete", result: RESULT });
		render(<ContextAwareSnippetsDialog onCopySnippet={onCopySnippet} />);
		await act(async () => {
			fireEvent.click(screen.getAllByRole("button", { name: tr("actions.copy") })[0]);
		});
		expect(onCopySnippet).not.toHaveBeenCalled();
		expect(screen.queryByRole("button", { name: tr("actions.copied") })).toBeNull();
	});

	it("closes from the idle form, and through the dialog's own close", () => {
		render(<ContextAwareSnippetsDialog />);
		const dialog = screen.getByRole("dialog");
		fireEvent.click(within(dialog).getAllByRole("button", { name: tr("actions.close") })[0]);
		expect(useContextAwareSnippetsStore.getState().isOpen).toBe(false);
		act(() => useContextAwareSnippetsStore.getState().openDialog());
		fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
		expect(useContextAwareSnippetsStore.getState().isOpen).toBe(false);
	});
});
