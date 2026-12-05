/**
 * @vitest-environment jsdom
 */
/**
 * The CodeMirror wrapper, on a real editor: the grammar it picks from a file
 * name (and plain text when there is none or it fails to load), the theme that
 * follows the app's dark class, the line it reveals, and the selection it
 * reports in line numbers.
 */
import { LanguageDescription, language } from "@codemirror/language";
import { EditorView } from "@uiw/react-codemirror";
import { act, render, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { CodeEditor } from "../code-editor";

vi.mock("@codemirror/language-data", async (importOriginal) => {
	const original = await importOriginal<typeof import("@codemirror/language-data")>();
	return {
		languages: [
			...original.languages,
			LanguageDescription.of({ name: "Broken", extensions: ["broken"], load: () => Promise.reject(new Error("no grammar")) }),
		],
	};
});

function viewOf(container: HTMLElement): EditorView {
	const dom = container.querySelector(".cm-editor") as HTMLElement;
	const view = EditorView.findFromDOM(dom);
	if (!view) throw new Error("no editor");
	return view;
}

const languageName = (container: HTMLElement) => viewOf(container).state.facet(language)?.name ?? null;

// jsdom lays nothing out: CodeMirror measures text ranges when it scrolls a
// line into view, so a range answers with empty boxes.
beforeAll(() => {
	const empty = () => ({ x: 0, y: 0, top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0, toJSON: () => ({}) }) as DOMRect;
	Object.assign(Range.prototype, {
		getClientRects: () => Object.assign([], { item: () => null }) as unknown as DOMRectList,
		getBoundingClientRect: empty,
	});
});

afterEach(() => document.documentElement.classList.remove("dark"));

describe("the grammar", () => {
	it("is picked from the file name, Windows paths included", async () => {
		const { container } = render(<CodeEditor value="x = 1" filename="src\\tools\\run.py" />);
		await waitFor(() => expect(languageName(container)).toBe("python"));
	});

	it("is plain text without a file name, for an unknown extension and when it fails to load", async () => {
		const none = render(<CodeEditor value="a" />);
		const unknown = render(<CodeEditor value="a" filename="notes.zzz" />);
		const broken = render(<CodeEditor value="a" filename="file.broken" />);
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 20));
		});
		for (const view of [none, unknown, broken]) expect(languageName(view.container)).toBeNull();
	});

	it("is dropped when the file changes before it has loaded", async () => {
		const view = render(<CodeEditor value="a" filename="a.rs" />);
		view.rerender(<CodeEditor value="a" />);
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 50));
		});
		expect(languageName(view.container)).toBeNull();
	});
});

describe("the editor", () => {
	it("follows the app's dark mode", async () => {
		const { container } = render(<CodeEditor value="a" />);
		const light = container.querySelector(".cm-editor")?.className;
		act(() => document.documentElement.classList.add("dark"));
		await waitFor(() => expect(container.querySelector(".cm-editor")?.className).not.toBe(light));
	});

	it("reveals a line, kept inside the document, and reports it as the selection", async () => {
		const onSelectionChange = vi.fn();
		const view = render(<CodeEditor value={"one\ntwo\nthree"} revealLine={2} onSelectionChange={onSelectionChange} />);
		await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith({ start: 2, end: 2 }));
		view.rerender(<CodeEditor value={"one\ntwo\nthree"} revealLine={99} onSelectionChange={onSelectionChange} />);
		await waitFor(() => expect(onSelectionChange).toHaveBeenLastCalledWith({ start: 3, end: 3 }));
	});

	it("reports a selection over several lines, and none when it collapses", () => {
		const onSelectionChange = vi.fn();
		const { container } = render(<CodeEditor value={"one\ntwo\nthree"} readOnly onSelectionChange={onSelectionChange} />);
		const view = viewOf(container);
		// A selection ending at the start of a line does not count that line.
		act(() => view.dispatch({ selection: { anchor: 0, head: 8 } }));
		expect(onSelectionChange).toHaveBeenLastCalledWith({ start: 1, end: 2 });
		act(() => view.dispatch({ selection: { anchor: 2 } }));
		expect(onSelectionChange).toHaveBeenLastCalledWith(null);
		const calls = onSelectionChange.mock.calls.length;
		act(() => view.dispatch({ changes: { from: 0, insert: "" }, scrollIntoView: true }));
		expect(onSelectionChange).toHaveBeenCalledTimes(calls);
	});

	it("hands each edit to onChange, and works without a selection listener", () => {
		const onChange = vi.fn();
		const { container } = render(<CodeEditor value="a" onChange={onChange} />);
		const view = viewOf(container);
		act(() => view.dispatch({ changes: { from: 1, insert: "b" }, selection: { anchor: 2 } }));
		expect(onChange).toHaveBeenCalledWith("ab", expect.anything());
	});
});
