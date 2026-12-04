/**
 * @vitest-environment jsdom
 */
/**
 * The code playground dialog: an idea typed (prefilled from where it was
 * opened), a playground and a sandbox chosen, the generation followed, then
 * the code by language with its own copy button, the preview, the files and
 * the integration; a failure offers to try again with the same idea.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { type PlaygroundResult, useCodePlaygroundStore } from "../../../stores/code-playground-store";
import { useProjectStore } from "../../../stores/project-store";
import { CodePlaygroundDialog } from "../CodePlaygroundDialog";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`codePlayground:${key}`, options);
const startCodePlayground = vi.fn();
const writeText = vi.fn(() => Promise.resolve());

const RESULT: PlaygroundResult = {
	html: "<button id='go'>Go</button>",
	css: "button { color: red }",
	javascript: "go.onclick = () => alert(1)",
	files: [
		{ path: "index.html", content: "", size: 120 },
		{ path: "app.js", content: "", size: 1 },
	],
	integrationNotes: "Copy app.js into src/widgets.",
	playgroundType: "html",
	sandboxType: "iframe",
};

function setStore(state: Partial<ReturnType<typeof useCodePlaygroundStore.getState>>) {
	act(() => useCodePlaygroundStore.setState(state));
}

const idea = () => screen.getByLabelText(tr("idea.label")) as HTMLTextAreaElement;
const button = (key: string) => screen.getByRole("button", { name: tr(key) });
// The footer's Close, not the dialog's corner cross (which says the same to a screen reader).
const closeButton = () => screen.getAllByRole("button", { name: tr("actions.close") })[0];

beforeAll(() => {
	// Radix Select reads pointer capture, which jsdom does not implement.
	Object.assign(Element.prototype, {
		hasPointerCapture: () => false,
		setPointerCapture: () => undefined,
		releasePointerCapture: () => undefined,
	});
});

beforeEach(() => {
	vi.clearAllMocks();
	act(() => {
		void i18n.changeLanguage("en");
	});
	Object.assign(globalThis.electronAPI, { startCodePlayground });
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	useProjectStore.setState({ selectedProjectId: "p1" });
	useCodePlaygroundStore.setState({
		phase: "idle",
		status: "",
		streamingOutput: "",
		result: null,
		error: null,
		isOpen: true,
		initialIdea: "A clock",
		playgroundType: "html",
		sandboxType: "iframe",
	});
});

describe("starting a playground", () => {
	it("prefills the idea and starts it for the selected project with the types chosen", async () => {
		const user = userEvent.setup();
		render(<CodePlaygroundDialog />);
		expect(idea().value).toBe("A clock");

		await user.click(screen.getByRole("combobox", { name: tr("playgroundType.label") }));
		await user.click(await screen.findByRole("option", { name: tr("playgroundType.options.react") }));
		await user.click(screen.getByRole("combobox", { name: tr("sandboxType.label") }));
		await user.click(await screen.findByRole("option", { name: tr("sandboxType.options.docker") }));
		fireEvent.change(idea(), { target: { value: "A clock with alarms" } });
		fireEvent.click(button("actions.start"));

		expect(startCodePlayground).toHaveBeenCalledWith("p1", "A clock with alarms", "react", "docker");
		const state = useCodePlaygroundStore.getState();
		expect(state.initialIdea).toBe("A clock with alarms");
		expect(state.phase).toBe("generating");
	});

	it("needs an idea and a project before it starts", () => {
		setStore({ initialIdea: "   " });
		const { rerender } = render(<CodePlaygroundDialog />);
		expect(button("actions.start")).toHaveProperty("disabled", true);

		fireEvent.change(idea(), { target: { value: "A clock" } });
		expect(button("actions.start")).toHaveProperty("disabled", false);

		act(() => useProjectStore.setState({ selectedProjectId: null }));
		rerender(<CodePlaygroundDialog />);
		expect(screen.getByText(tr("errors.noProject"))).toBeTruthy();
		expect(button("actions.start")).toHaveProperty("disabled", true);
	});

	it("closes from its button", () => {
		render(<CodePlaygroundDialog />);
		fireEvent.click(closeButton());
		expect(useCodePlaygroundStore.getState().isOpen).toBe(false);
	});

	it("closes with Escape", () => {
		render(<CodePlaygroundDialog />);
		fireEvent.keyDown(idea(), { key: "Escape" });
		expect(useCodePlaygroundStore.getState().isOpen).toBe(false);
	});

	it("is translated", async () => {
		await act(() => i18n.changeLanguage("fr"));
		render(<CodePlaygroundDialog />);
		expect(button("actions.start")).toBeTruthy();
		expect(tr("actions.start")).not.toBe(i18n.getFixedT("en")("codePlayground:actions.start"));
	});
});

describe("while it generates", () => {
	it("says it is generating in the app's language, then follows the output to its end", () => {
		setStore({ phase: "generating" });
		const { rerender } = render(<CodePlaygroundDialog />);

		expect(screen.getByText(tr("status.generating"))).toBeTruthy();
		expect(idea().disabled).toBe(true);
		expect(screen.queryByRole("button", { name: tr("actions.start") })).toBeNull();

		const scrollHeight = vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(480);
		setStore({ status: "Writing index.html", streamingOutput: "line 1\n" });
		rerender(<CodePlaygroundDialog />);
		const output = screen.getByText(/line 1/);
		expect(screen.getByText("Writing index.html")).toBeTruthy();
		expect(output.scrollTop).toBe(480);

		output.scrollTop = 0;
		setStore({ streamingOutput: "line 1\nline 2\n" });
		expect(output.scrollTop).toBe(480);
		scrollHeight.mockRestore();

		fireEvent.click(closeButton());
		expect(useCodePlaygroundStore.getState().isOpen).toBe(false);
	});
});

describe("a failed generation", () => {
	it("shows the error, or a generic one, and tries again with the idea kept", () => {
		setStore({ phase: "error", error: "Model refused" });
		const { rerender } = render(<CodePlaygroundDialog />);
		expect(screen.getByText(tr("status.error"))).toBeTruthy();
		expect(screen.getByText("Model refused")).toBeTruthy();

		setStore({ error: null });
		rerender(<CodePlaygroundDialog />);
		expect(screen.getByText(tr("errors.generic"))).toBeTruthy();

		fireEvent.change(idea(), { target: { value: "A smaller clock" } });
		fireEvent.click(button("actions.tryAgain"));
		const state = useCodePlaygroundStore.getState();
		expect(state).toMatchObject({ phase: "idle", isOpen: true, initialIdea: "A smaller clock" });
		expect(idea().value).toBe("A smaller clock");
	});

	it("closes from its button", () => {
		setStore({ phase: "error", error: "x" });
		render(<CodePlaygroundDialog />);
		fireEvent.click(closeButton());
		expect(useCodePlaygroundStore.getState().isOpen).toBe(false);
	});
});

describe("the playground generated", () => {
	it("shows each language's code, and only the block copied says so", async () => {
		setStore({ phase: "ready", result: RESULT });
		render(<CodePlaygroundDialog />);

		expect(screen.getByText(RESULT.css as string)).toBeTruthy();
		const copies = screen.getAllByRole("button", { name: tr("actions.copy") });
		expect(copies).toHaveLength(3);

		await act(async () => {
			fireEvent.click(copies[1]);
		});
		expect(writeText).toHaveBeenCalledWith(RESULT.css);
		expect(screen.getAllByRole("button", { name: tr("actions.copied") })).toHaveLength(1);
		expect(screen.getAllByRole("button", { name: tr("actions.copy") })).toHaveLength(2);
		const cssHeader = screen.getByText("CSS").parentElement as HTMLElement;
		expect(within(cssHeader).getByRole("button", { name: tr("actions.copied") })).toBeTruthy();
	});

	it("says copied for two seconds only, and stays quiet when the clipboard refuses", async () => {
		vi.useFakeTimers();
		setStore({ phase: "ready", result: { ...RESULT, css: undefined, javascript: undefined } });
		render(<CodePlaygroundDialog />);

		await act(async () => {
			fireEvent.click(button("actions.copy"));
		});
		expect(button("actions.copied")).toBeTruthy();
		act(() => vi.advanceTimersByTime(2000));
		expect(button("actions.copy")).toBeTruthy();

		writeText.mockRejectedValueOnce(new Error("denied"));
		await act(async () => {
			fireEvent.click(button("actions.copy"));
		});
		expect(button("actions.copy")).toBeTruthy();
		vi.useRealTimers();
	});

	it("previews the page generated", async () => {
		const user = userEvent.setup();
		setStore({ phase: "ready", result: RESULT });
		render(<CodePlaygroundDialog />);

		await user.click(screen.getByRole("tab", { name: tr("tabs.preview") }));
		expect(screen.getByText(tr("preview.title"))).toBeTruthy();
		expect((screen.getByTitle(tr("previewTitle")) as HTMLIFrameElement).srcdoc).toBe(RESULT.html);
	});

	it("says there is nothing to preview without HTML", async () => {
		const user = userEvent.setup();
		setStore({ phase: "ready", result: { ...RESULT, html: undefined } });
		render(<CodePlaygroundDialog />);

		expect(screen.queryByText("HTML")).toBeNull();
		await user.click(screen.getByRole("tab", { name: tr("tabs.preview") }));
		expect(screen.getByText(tr("preview.noPreview"))).toBeTruthy();
	});

	it("lists the files with their size, and the integration notes", async () => {
		const user = userEvent.setup();
		setStore({ phase: "ready", result: RESULT });
		render(<CodePlaygroundDialog />);

		await user.click(screen.getByRole("tab", { name: tr("tabs.files") }));
		expect(screen.getByText("index.html")).toBeTruthy();
		expect(screen.getByText(tr("fileSizeBytes", { count: 120 }))).toBeTruthy();
		expect(screen.getByText("Copy app.js into src/widgets.")).toBeTruthy();
	});

	it("says no file was generated, without notes", async () => {
		const user = userEvent.setup();
		setStore({ phase: "ready", result: { ...RESULT, files: [], integrationNotes: "" } });
		render(<CodePlaygroundDialog />);

		await user.click(screen.getByRole("tab", { name: tr("tabs.files") }));
		expect(screen.getByText(tr("files.noFiles"))).toBeTruthy();
		expect(screen.queryByText(tr("integration.title"))).toBeNull();
	});

	it("hands the result to the project and closes, when the caller integrates", () => {
		const onIntegrate = vi.fn();
		setStore({ phase: "ready", result: RESULT });
		render(<CodePlaygroundDialog onIntegrate={onIntegrate} />);

		fireEvent.click(button("actions.integrate"));
		expect(onIntegrate).toHaveBeenCalledWith(RESULT);
		expect(useCodePlaygroundStore.getState().isOpen).toBe(false);
	});

	it("offers no integration without a caller, and closes", () => {
		setStore({ phase: "ready", result: RESULT });
		render(<CodePlaygroundDialog />);

		expect(screen.queryByRole("button", { name: tr("actions.integrate") })).toBeNull();
		fireEvent.click(closeButton());
		expect(useCodePlaygroundStore.getState().isOpen).toBe(false);
	});
});
