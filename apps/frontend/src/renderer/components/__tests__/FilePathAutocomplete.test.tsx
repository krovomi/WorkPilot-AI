/**
 * @vitest-environment jsdom
 */
/**
 * The path field of the documentation view: it searches the project as the
 * person types (after a pause, the latest search winning), lists the matches,
 * and fills the field with the one picked by mouse or keyboard.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../shared/i18n";
import { FilePathAutocomplete } from "../FilePathAutocomplete";

const tr = (key: string) => i18n.t(key);
const searchProjectFiles = vi.fn();

function results(...paths: string[]) {
	return { success: true, data: paths.map((p) => ({ relativePath: p, name: p.split("/").pop(), isDirectory: p.endsWith("/") })) };
}

function Field({ rootPath = "/repo", mode = "file" as "file" | "directory", initial = "" }) {
	const [value, setValue] = useState(initial);
	return (
		<div>
			<FilePathAutocomplete value={value} onChange={setValue} rootPath={rootPath} mode={mode} placeholder="path" />
			<button type="button">outside</button>
		</div>
	);
}

const input = () => screen.getByRole("combobox") as HTMLInputElement;

beforeEach(async () => {
	vi.clearAllMocks();
	Object.assign(globalThis.electronAPI, { searchProjectFiles });
	searchProjectFiles.mockResolvedValue(results("src/app.ts", "src/lib/"));
	await i18n.changeLanguage("en");
});

describe("FilePathAutocomplete", () => {
	it("searches what was typed, after a pause, and fills the field with the match clicked", async () => {
		render(<Field />);
		fireEvent.change(input(), { target: { value: "s" } });
		fireEvent.change(input(), { target: { value: "src" } });
		await waitFor(() => expect(searchProjectFiles).toHaveBeenCalledTimes(1));
		expect(searchProjectFiles).toHaveBeenCalledWith("/repo", "src", "file");
		expect(input()).toHaveAttribute("aria-expanded", "true");
		const option = await screen.findByRole("option", { name: "src/app.ts" });
		fireEvent.mouseDown(option);
		expect(input().value).toBe("src/app.ts");
		expect(screen.queryByRole("listbox")).toBeNull();

		// Focusing again right after a pick does not search again.
		fireEvent.focus(input());
		expect(searchProjectFiles).toHaveBeenCalledTimes(1);
	});

	it("searches on focus, and picks with the arrow keys and Enter", async () => {
		render(<Field initial="sr" />);
		fireEvent.focus(input());
		expect(searchProjectFiles).toHaveBeenCalledWith("/repo", "sr", "file");
		await screen.findByRole("option", { name: "src/lib/" });
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		expect(screen.getByRole("option", { name: "src/app.ts" })).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		expect(screen.getByRole("option", { name: "src/app.ts" })).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(input(), { key: "ArrowUp" });
		expect(screen.getByRole("option", { name: "src/lib/" })).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(input(), { key: "ArrowUp" });
		fireEvent.keyDown(input(), { key: "ArrowUp" });
		expect(screen.getByRole("option", { name: "src/lib/" })).toHaveAttribute("aria-selected", "true");
		fireEvent.mouseEnter(screen.getByRole("option", { name: "src/app.ts" }));
		expect(screen.getByRole("option", { name: "src/app.ts" })).toHaveAttribute("aria-selected", "true");
		fireEvent.keyDown(input(), { key: "Tab" });
		fireEvent.keyDown(input(), { key: "Enter" });
		expect(input().value).toBe("src/app.ts");
	});

	it("does not pick on Enter with nothing highlighted, and closes on Escape", async () => {
		render(<Field initial="sr" />);
		fireEvent.focus(input());
		await screen.findByRole("option", { name: "src/app.ts" });
		fireEvent.keyDown(input(), { key: "Enter" });
		expect(input().value).toBe("sr");
		fireEvent.keyDown(input(), { key: "Escape" });
		expect(screen.queryByRole("listbox")).toBeNull();
		// An arrow key opens it again, with a new search.
		fireEvent.keyDown(input(), { key: "ArrowUp" });
		expect(searchProjectFiles).toHaveBeenCalledTimes(2);
		expect(await screen.findByRole("listbox")).toBeInTheDocument();
	});

	it("closes when the person clicks elsewhere, not inside", async () => {
		render(<Field initial="sr" />);
		fireEvent.focus(input());
		await screen.findByRole("listbox");
		fireEvent.mouseDown(screen.getByRole("listbox"));
		expect(screen.getByRole("listbox")).toBeInTheDocument();
		fireEvent.mouseDown(screen.getByRole("button", { name: "outside" }));
		expect(screen.queryByRole("listbox")).toBeNull();
	});

	it("says it is searching, then that nothing matched, for files or folders", async () => {
		let answer: (value: unknown) => void = () => undefined;
		searchProjectFiles.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }));
		const view = render(<Field mode="directory" />);
		fireEvent.focus(input());
		expect(screen.getByText(tr("documentation:autocomplete.searching"))).toBeInTheDocument();
		await act(async () => answer({ success: false }));
		expect(screen.getByText(tr("documentation:autocomplete.noResultsDir"))).toBeInTheDocument();
		// Arrow keys do nothing on an empty list.
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		view.unmount();

		searchProjectFiles.mockRejectedValueOnce(new Error("gone"));
		render(<Field />);
		fireEvent.focus(input());
		expect(await screen.findByText(tr("documentation:autocomplete.noResults"))).toBeInTheDocument();
	});

	it("keeps the latest search when an earlier one answers last", async () => {
		const answers: ((value: unknown) => void)[] = [];
		const rejections: ((reason: unknown) => void)[] = [];
		searchProjectFiles.mockImplementation(
			() =>
				new Promise((resolve, reject) => {
					answers.push(resolve);
					rejections.push(reject);
				}),
		);
		render(<Field initial="a" />);
		fireEvent.focus(input());
		fireEvent.keyDown(input(), { key: "Escape" });
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		await act(async () => answers[1](results("new.ts")));
		await act(async () => answers[0](results("old.ts")));
		expect(screen.getByRole("option", { name: "new.ts" })).toBeInTheDocument();
		expect(screen.queryByRole("option", { name: "old.ts" })).toBeNull();

		fireEvent.keyDown(input(), { key: "Escape" });
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		fireEvent.keyDown(input(), { key: "Escape" });
		fireEvent.keyDown(input(), { key: "ArrowDown" });
		await act(async () => rejections[2](new Error("late")));
		await act(async () => answers[3](results("newest.ts")));
		expect(screen.getByRole("option", { name: "newest.ts" })).toBeInTheDocument();
	});

	it("searches nothing and shows no list without a project", async () => {
		render(<Field rootPath="" />);
		fireEvent.focus(input());
		fireEvent.change(input(), { target: { value: "x" } });
		await new Promise((resolve) => setTimeout(resolve, 250));
		expect(searchProjectFiles).not.toHaveBeenCalled();
		expect(screen.queryByRole("listbox")).toBeNull();
	});

	it("cancels a pending search when it goes away", () => {
		vi.useFakeTimers();
		try {
			const view = render(<Field />);
			fireEvent.change(input(), { target: { value: "src" } });
			view.unmount();
			vi.advanceTimersByTime(500);
			expect(searchProjectFiles).not.toHaveBeenCalled();
		} finally {
			vi.useRealTimers();
		}
	});
});
