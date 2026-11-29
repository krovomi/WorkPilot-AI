/**
 * The code review workspace beyond its first excerpt: the file list (search,
 * modified filter, paging, refresh, errors), the editor (tabs, diff view,
 * copy), the review basket (whole files, diffs, removal), the pasted diff,
 * the keyboard shortcuts and the compact layout of a narrow window.
 */
import { act, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ReviewFileData } from "../../../../shared/types/code-review";
import { ReviewWorkspace } from "../ReviewWorkspace";

const { translate } = vi.hoisted(() => ({
	translate: (key: string, options?: Record<string, unknown>) =>
		options && "count" in options ? `${key}:${options.count}` : key,
}));
vi.mock("react-i18next", () => ({
	useTranslation: () => ({ t: translate, i18n: { language: "en" } }),
}));
vi.mock("../../ui/code-editor", () => ({
	CodeEditor: ({
		value,
		onSelectionChange,
	}: {
		value: string;
		onSelectionChange: (s: { start: number; end: number }) => void;
	}) => (
		<button type="button" data-testid="editor" onClick={() => onSelectionChange({ start: 1, end: 2 })}>
			{value}
		</button>
	),
}));
vi.mock("../../ui/diff-viewer", () => ({
	DiffViewer: ({ patch, viewMode }: { patch: string; viewMode: string }) => (
		<div data-testid="diff" data-mode={viewMode}>
			<div data-diff-hunk="0">{patch}</div>
			<div data-diff-hunk="1">hunk 2</div>
		</div>
	),
}));
vi.mock("../../ui/resizable-panels", () => ({
	ResizablePanels: ({ leftPanel, rightPanel }: { leftPanel: React.ReactNode; rightPanel: React.ReactNode }) => (
		<div>
			{leftPanel}
			{rightPanel}
		</div>
	),
}));

let resize: ((entries: { contentRect: { width: number } }[]) => void) | undefined;

const files: Record<string, ReviewFileData> = {
	"src/a.ts": { path: "src/a.ts", content: "alpha\nbeta\n", patch: "@@ -1 +1 @@\n-x\n+alpha\n" },
	"src/b.ts": { path: "src/b.ts", content: "bravo\n", patch: "@@ -1 +1 @@\n-y\n+bravo\n" },
	"img.png": { path: "img.png", content: "", patch: "", unavailable: "binary" },
	"gone.ts": { path: "gone.ts", content: "", patch: "@@ -1 +0,0 @@\n-old\n", unavailable: "deleted" },
};

function api() {
	return window.electronAPI as unknown as {
		listReviewFiles: ReturnType<typeof vi.fn>;
		readReviewFile: ReturnType<typeof vi.fn>;
	};
}

beforeEach(() => {
	resize = undefined;
	vi.stubGlobal(
		"ResizeObserver",
		class {
			constructor(callback: typeof resize) {
				resize = callback;
			}
			observe() {
				/* Sized by the test. */
			}
			disconnect() {
				/* Nothing to release. */
			}
		},
	);
	Object.assign(window.electronAPI, {
		listReviewFiles: vi.fn().mockResolvedValue({
			success: true,
			data: [
				{ path: "src/a.ts", status: " M" },
				{ path: "src/b.ts", status: "  " },
				{ path: "img.png", status: "A " },
				{ path: "gone.ts", status: " D" },
			],
		}),
		readReviewFile: vi.fn(async (_project: string, path: string) => ({ success: true, data: files[path] })),
	});
});

function renderWorkspace(props: Partial<React.ComponentProps<typeof ReviewWorkspace>> = {}) {
	const onReview = vi.fn();
	const base = { projectId: "p1", onReview, loading: false, result: null, error: null };
	const view = render(<ReviewWorkspace {...base} {...props} />);
	return {
		...view,
		onReview,
		rerenderWith: (extra: Partial<React.ComponentProps<typeof ReviewWorkspace>>) =>
			view.rerender(<ReviewWorkspace {...base} {...props} {...extra} />),
	};
}

async function openFile(path: string) {
	fireEvent.click(await screen.findByRole("button", { name: path }));
}

const runButton = () => screen.getByRole("button", { name: "actions.runReview" });

describe("file list", () => {
	it("filters by name and by modified files", async () => {
		renderWorkspace();
		await screen.findByRole("button", { name: "src/a.ts" });
		fireEvent.change(screen.getByLabelText("workspace.search"), { target: { value: "SRC/" } });
		expect(screen.queryByRole("button", { name: "img.png" })).toBeNull();
		expect(screen.getByRole("button", { name: "src/b.ts" })).toBeInTheDocument();

		fireEvent.change(screen.getByLabelText("workspace.search"), { target: { value: "" } });
		fireEvent.click(screen.getByRole("button", { name: "workspace.modified" }));
		expect(screen.queryByRole("button", { name: "src/b.ts" })).toBeNull();
		expect(screen.getByRole("button", { name: "gone.ts" })).toBeInTheDocument();

		fireEvent.change(screen.getByLabelText("workspace.search"), { target: { value: "nothing" } });
		expect(screen.getByText("workspace.noFiles")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "workspace.allFiles" }));
	});

	it("shows 200 files at a time", async () => {
		api().listReviewFiles.mockResolvedValue({
			success: true,
			data: Array.from({ length: 450 }, (_, i) => ({ path: `f${i}.ts`, status: " M" })),
		});
		renderWorkspace();
		await screen.findByRole("button", { name: "f0.ts" });
		expect(screen.queryByRole("button", { name: "f200.ts" })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: "workspace.showMore" }));
		expect(screen.getByRole("button", { name: "f399.ts" })).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "workspace.showMore" }));
		expect(screen.queryByRole("button", { name: "workspace.showMore" })).toBeNull();
	});

	it.each([
		[{ success: false, error: "not a git repository" }, "not a git repository"],
		[{ success: false }, "workspace.loadFailed"],
	])("shows why the list failed and retries", async (answer, message) => {
		api().listReviewFiles.mockResolvedValueOnce(answer);
		renderWorkspace();
		expect(await screen.findByText(message)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "workspace.retry" }));
		expect(await screen.findByRole("button", { name: "src/a.ts" })).toBeInTheDocument();
		expect(screen.queryByText(message)).toBeNull();
	});

	it("shows a failure that is not an Error as text", async () => {
		api().listReviewFiles.mockRejectedValueOnce("offline");
		renderWorkspace();
		expect(await screen.findByText("offline")).toBeInTheDocument();
	});

	it("refreshes the list and forgets checked files that are gone", async () => {
		renderWorkspace();
		await screen.findByRole("button", { name: "src/a.ts" });
		fireEvent.click(screen.getAllByLabelText("workspace.selectFile")[0]);
		fireEvent.click(screen.getAllByLabelText("workspace.selectFile")[1]);
		expect(screen.getByRole("button", { name: "workspace.addFiles:2" })).toBeEnabled();

		api().listReviewFiles.mockResolvedValueOnce({ success: true, data: [{ path: "src/b.ts", status: " M" }] });
		fireEvent.click(screen.getByRole("button", { name: "workspace.refresh" }));
		await waitFor(() => expect(screen.queryByRole("button", { name: "src/a.ts" })).toBeNull());
		expect(screen.getByRole("button", { name: "workspace.addFiles:1" })).toBeEnabled();

		fireEvent.click(screen.getByLabelText("workspace.selectFile"));
		expect(screen.getByRole("button", { name: "workspace.addFiles:0" })).toBeDisabled();
	});

	it.each([
		[{ success: false }, "workspace.loadFailed"],
		["down", "down"],
	])("shows why a refresh failed", async (answer, message) => {
		renderWorkspace();
		await screen.findByRole("button", { name: "src/a.ts" });
		if (typeof answer === "string") api().listReviewFiles.mockRejectedValueOnce(answer);
		else api().listReviewFiles.mockResolvedValueOnce(answer);
		fireEvent.click(screen.getByRole("button", { name: "workspace.refresh" }));
		expect(await screen.findByText(message)).toBeInTheDocument();
	});

	it("drops a refresh answer after a project switch", async () => {
		let answer: (value: unknown) => void = () => undefined;
		const view = renderWorkspace();
		await screen.findByRole("button", { name: "src/a.ts" });
		api().listReviewFiles.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		fireEvent.click(screen.getByRole("button", { name: "workspace.refresh" }));
		view.rerenderWith({ projectId: "p2" });
		await screen.findByRole("button", { name: "src/a.ts" });
		answer({ success: true, data: [{ path: "stale.ts", status: " M" }] });
		await act(async () => Promise.resolve());
		expect(screen.queryByText("stale.ts")).toBeNull();
	});
});

describe("editor", () => {
	it("opens files in tabs and closes them", async () => {
		renderWorkspace();
		await openFile("src/a.ts");
		expect(await screen.findByText(/alpha/)).toBeInTheDocument();
		await openFile("src/b.ts");
		expect(await screen.findByText(/bravo/)).toBeInTheDocument();
		// The tab of a.ts brings it back.
		fireEvent.click(screen.getByRole("button", { name: "a.ts" }));
		expect(await screen.findByText(/alpha/)).toBeInTheDocument();

		fireEvent.click(screen.getAllByRole("button", { name: "workspace.closeFile" })[0]);
		expect(await screen.findByText(/bravo/)).toBeInTheDocument();
		// Closing a tab that is not the active one keeps the active file.
		await openFile("src/a.ts");
		fireEvent.click(screen.getAllByRole("button", { name: "workspace.closeFile" })[0]);
		expect(await screen.findByText(/alpha/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "workspace.closeFile" }));
		expect(await screen.findByText("workspace.emptyTitle")).toBeInTheDocument();
	});

	it("switches to the diff, unified or split, and walks its changes", async () => {
		const scroll = vi.fn();
		HTMLElement.prototype.scrollIntoView = scroll;
		renderWorkspace();
		await openFile("src/a.ts");
		await screen.findByTestId("editor");
		fireEvent.click(screen.getByRole("button", { name: "workspace.diff" }));
		expect(screen.getByTestId("diff")).toHaveAttribute("data-mode", "split");
		fireEvent.click(screen.getByRole("button", { name: "workspace.split" }));
		expect(screen.getByTestId("diff")).toHaveAttribute("data-mode", "unified");

		fireEvent.click(screen.getByRole("button", { name: "workspace.nextChange" }));
		fireEvent.click(screen.getByRole("button", { name: "workspace.nextChange" }));
		fireEvent.click(screen.getByRole("button", { name: "workspace.previousChange" }));
		expect(scroll).toHaveBeenCalledTimes(3);
		fireEvent.click(screen.getByRole("button", { name: "workspace.code" }));
		expect(screen.getByTestId("editor")).toBeInTheDocument();
	});

	it("does not walk the changes of an empty diff", async () => {
		const scroll = vi.fn();
		HTMLElement.prototype.scrollIntoView = scroll;
		renderWorkspace();
		await openFile("img.png");
		fireEvent.click(await screen.findByRole("button", { name: "workspace.diff" }));
		fireEvent.click(screen.getByRole("button", { name: "workspace.nextChange" }));
		expect(scroll).not.toHaveBeenCalled();
	});

	it("says a binary file cannot be shown and adds nothing for it", async () => {
		renderWorkspace();
		await openFile("img.png");
		expect(await screen.findByText("workspace.binary")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "workspace.addFile" })).toBeDisabled();
		expect(screen.getByRole("button", { name: "workspace.copy" })).toBeDisabled();
	});

	it("opens a deleted file on its diff", async () => {
		renderWorkspace();
		await openFile("gone.ts");
		expect(await screen.findByTestId("diff")).toHaveTextContent("-old");
		fireEvent.click(screen.getByRole("button", { name: "workspace.addDiff" }));
		// The basket names the comparison the diff came from (the select names it too).
		expect(screen.getAllByText("workspace.scope.all")).toHaveLength(2);
		fireEvent.click(screen.getByRole("button", { name: "workspace.code" }));
		expect(screen.getByText("workspace.deleted")).toBeInTheDocument();
	});

	it.each([
		[{ success: false, error: "outside the project" }, "outside the project"],
		[{ success: false }, "workspace.loadFailed"],
	])("shows why a file could not be read", async (answer, message) => {
		api().readReviewFile.mockResolvedValueOnce(answer);
		renderWorkspace();
		await openFile("src/a.ts");
		expect(await screen.findByText(message)).toBeInTheDocument();
	});

	it("shows a read failure that is not an Error as text", async () => {
		api().readReviewFile.mockRejectedValueOnce("EACCES");
		renderWorkspace();
		await openFile("src/a.ts");
		expect(await screen.findByText("EACCES")).toBeInTheDocument();
	});

	it("rereads the file in the comparison scope chosen", async () => {
		renderWorkspace();
		await openFile("src/a.ts");
		await screen.findByTestId("editor");
		fireEvent.change(screen.getByRole("combobox", { name: "workspace.comparison" }), {
			target: { value: "working" },
		});
		await waitFor(() =>
			expect(api().readReviewFile).toHaveBeenLastCalledWith("p1", "src/a.ts", "working"),
		);
	});

	it("copies the code, the selection, the diff or a Markdown excerpt", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		renderWorkspace();
		await openFile("src/a.ts");
		await screen.findByTestId("editor");

		fireEvent.click(screen.getByRole("button", { name: "workspace.copy" }));
		await waitFor(() => expect(writeText).toHaveBeenCalledWith(expect.stringContaining("alpha")));

		fireEvent.click(screen.getByTestId("editor"));
		expect(screen.getByText("workspace.selectedLines")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "workspace.extract" }));
		await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(expect.stringContaining("src/a.ts")));

		fireEvent.click(screen.getByRole("button", { name: "workspace.diff" }));
		fireEvent.click(screen.getByRole("button", { name: "workspace.copy" }));
		await waitFor(() => expect(writeText).toHaveBeenLastCalledWith(files["src/a.ts"].patch));
	});

	it("says when the clipboard refused the copy", async () => {
		Object.defineProperty(navigator, "clipboard", {
			value: { writeText: vi.fn().mockRejectedValue(new Error("denied")) },
			configurable: true,
		});
		renderWorkspace();
		await openFile("src/a.ts");
		await screen.findByTestId("editor");
		fireEvent.click(screen.getByRole("button", { name: "workspace.copy" }));
		expect(await screen.findByText("workspace.copyFailed")).toBeInTheDocument();
	});
});

describe("review basket", () => {
	it("adds a whole file, replaces it, removes it, and opens it from the basket", async () => {
		const view = renderWorkspace();
		await openFile("src/a.ts");
		await screen.findByTestId("editor");
		fireEvent.click(screen.getByRole("button", { name: "workspace.addFile" }));
		fireEvent.click(screen.getByRole("button", { name: "workspace.addFile" }));
		const basket = screen.getAllByTitle("src/a.ts").find((el) => el.tagName === "BUTTON" && el.textContent?.includes("1–"));
		expect(basket).toBeTruthy();
		expect(screen.queryByText("workspace.basketEmpty")).toBeNull();

		fireEvent.click(runButton());
		expect(view.onReview).toHaveBeenCalledWith(expect.stringContaining("+++ b/src/a.ts"));

		fireEvent.click(basket as HTMLElement);
		fireEvent.click(screen.getByRole("button", { name: "workspace.remove" }));
		expect(screen.getByText("workspace.basketEmpty")).toBeInTheDocument();
		expect(runButton()).toBeDisabled();
	});

	it("adds the checked files, as diffs in the diff view", async () => {
		const view = renderWorkspace();
		await screen.findByRole("button", { name: "src/a.ts" });
		const boxes = screen.getAllByLabelText("workspace.selectFile");
		fireEvent.click(boxes[0]);
		fireEvent.click(boxes[3]);
		fireEvent.click(screen.getByRole("button", { name: "workspace.addFiles:2" }));
		await waitFor(() => expect(runButton()).toBeEnabled());
		fireEvent.click(runButton());
		const sent = view.onReview.mock.calls[0][0] as string;
		expect(sent).toContain("alpha");
		expect(sent).toContain("-old");
	});

	it("adds the checked files' diffs when the diff view is open", async () => {
		const view = renderWorkspace();
		await openFile("src/b.ts");
		fireEvent.click(await screen.findByRole("button", { name: "workspace.diff" }));
		fireEvent.click(screen.getAllByLabelText("workspace.selectFile")[0]);
		fireEvent.click(screen.getByRole("button", { name: "workspace.addFiles:1" }));
		await waitFor(() => expect(runButton()).toBeEnabled());
		fireEvent.click(runButton());
		expect(view.onReview).toHaveBeenCalledWith(files["src/a.ts"].patch);
	});

	it.each([
		["img.png", 2, "img.png: workspace.binary"],
		["src/a.ts", 0, "workspace.loadFailed"],
	])("stops adding at a file it cannot add (%s)", async (_path, index, message) => {
		if (index === 0) api().readReviewFile.mockResolvedValueOnce({ success: false });
		renderWorkspace();
		await screen.findByRole("button", { name: "src/a.ts" });
		fireEvent.click(screen.getAllByLabelText("workspace.selectFile")[index]);
		fireEvent.click(screen.getByRole("button", { name: "workspace.addFiles:1" }));
		expect(await screen.findByText(message)).toBeInTheDocument();
	});

	it("shows a non-Error failure while adding files", async () => {
		api().readReviewFile.mockRejectedValueOnce("EIO");
		renderWorkspace();
		await screen.findByRole("button", { name: "src/a.ts" });
		fireEvent.click(screen.getAllByLabelText("workspace.selectFile")[0]);
		fireEvent.click(screen.getByRole("button", { name: "workspace.addFiles:1" }));
		expect(await screen.findByText("EIO")).toBeInTheDocument();
	});

	it("drops the files being added when the project changes", async () => {
		let answer: (value: unknown) => void = () => undefined;
		const view = renderWorkspace();
		await screen.findByRole("button", { name: "src/a.ts" });
		fireEvent.click(screen.getAllByLabelText("workspace.selectFile")[0]);
		api().readReviewFile.mockReturnValueOnce(new Promise((resolve) => (answer = resolve)));
		fireEvent.click(screen.getByRole("button", { name: "workspace.addFiles:1" }));
		view.rerenderWith({ projectId: "p2" });
		answer({ success: true, data: files["src/a.ts"] });
		await screen.findByRole("button", { name: "src/a.ts" });
		expect(screen.getByText("workspace.basketEmpty")).toBeInTheDocument();
	});

	it("shows the review error only for the basket that was reviewed", async () => {
		const view = renderWorkspace();
		await openFile("src/a.ts");
		await screen.findByTestId("editor");
		fireEvent.click(screen.getByRole("button", { name: "workspace.addFile" }));
		fireEvent.click(runButton());
		view.rerenderWith({ error: "backend down" });
		expect(screen.getByText("backend down")).toBeInTheDocument();

		await openFile("src/b.ts");
		await screen.findByText(/bravo/);
		fireEvent.click(screen.getByRole("button", { name: "workspace.addFile" }));
		expect(screen.queryByText("backend down")).toBeNull();
	});

	it("shows the analyzing state while a review runs", async () => {
		renderWorkspace({ loading: true });
		expect(await screen.findByRole("button", { name: "actions.analyzing" })).toBeDisabled();
	});
});

describe("pasted diff", () => {
	it("reviews a pasted diff and refuses one over 2 MB", async () => {
		const view = renderWorkspace();
		await screen.findByRole("button", { name: "src/a.ts" });
		fireEvent.click(screen.getByRole("button", { name: "workspace.paste" }));
		const area = screen.getByPlaceholderText("input.placeholder");
		fireEvent.change(area, { target: { value: "diff --git a/x b/x" } });
		fireEvent.click(runButton());
		expect(view.onReview).toHaveBeenCalledWith("diff --git a/x b/x");

		fireEvent.change(area, { target: { value: "x".repeat(2 * 1024 * 1024 + 1) } });
		expect(screen.getByText("workspace.tooMuch")).toBeInTheDocument();
		expect(runButton()).toBeDisabled();

		fireEvent.click(screen.getByRole("button", { name: "workspace.project" }));
		expect(screen.getByRole("button", { name: "src/a.ts" })).toBeInTheDocument();
	});
});

describe("shortcuts", () => {
	it("focuses the search with Ctrl+P and reviews with Ctrl+Enter", async () => {
		const view = renderWorkspace();
		await screen.findByRole("button", { name: "src/a.ts" });
		fireEvent.keyDown(window, { key: "Enter", ctrlKey: true });
		expect(view.onReview).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole("button", { name: "workspace.paste" }));
		fireEvent.change(screen.getByPlaceholderText("input.placeholder"), { target: { value: "patch" } });
		fireEvent.keyDown(window, { key: "Enter", metaKey: true });
		expect(view.onReview).toHaveBeenCalledWith("patch");

		fireEvent.keyDown(window, { key: "P", ctrlKey: true });
		await waitFor(() => expect(screen.getByLabelText("workspace.search")).toHaveFocus());
		fireEvent.keyDown(window, { key: "p" });
		fireEvent.keyDown(window, { key: "k", ctrlKey: true });
	});
});

describe("narrow window", () => {
	it("shows one panel at a time, with the basket size on the review tab", async () => {
		renderWorkspace();
		await screen.findByRole("button", { name: "src/a.ts" });
		act(() => resize?.([{ contentRect: { width: 800 } }]));
		const nav = screen.getByRole("navigation", { name: "workspace.panels" });
		expect(within(nav).getByRole("button", { name: "workspace.panel.files" })).toHaveAttribute("aria-pressed", "true");

		await openFile("src/a.ts");
		expect(within(nav).getByRole("button", { name: "workspace.panel.code" })).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(await screen.findByRole("button", { name: "workspace.addFile" }));
		expect(within(nav).getByRole("button", { name: "workspace.panel.review (1)" })).toBeInTheDocument();

		fireEvent.click(within(nav).getByRole("button", { name: "workspace.panel.review (1)" }));
		expect(runButton()).toBeInTheDocument();
		expect(screen.queryByTestId("editor")).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: "workspace.paste" }));
		fireEvent.change(screen.getByLabelText("input.label"), { target: { value: "pasted" } });
		expect(screen.getByLabelText("input.label")).toHaveValue("pasted");

		act(() => resize?.([{ contentRect: { width: 1200 } }]));
		expect(screen.queryByRole("navigation", { name: "workspace.panels" })).toBeNull();
	});
});
