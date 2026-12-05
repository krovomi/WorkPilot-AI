/** @vitest-environment jsdom */
/**
 * SubtaskFilesViewer, around the cases next door: opening and closing a
 * folder by hand, the icon of each kind of file, a file's counts when only
 * one side changed, a path that is both a file and a folder, the diff layout
 * remembered, and a failure that arrives after the viewer closed.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installRendererApi, type RendererApi } from "../../../../__tests__/helpers/renderer-api";
import { stubModule, stubProps } from "../../../../__tests__/helpers/stub-component";
import "../../../../shared/i18n";
import type { WorktreeDiffFile } from "../../../../shared/types";
import { DIFF_VIEW_MODE_STORAGE_KEY } from "../../ui/diff-model";
import { buildFileTree, SubtaskFilesViewer } from "../SubtaskFilesViewer";

vi.mock("../../ui/diff-viewer", () => stubModule("DiffViewer"));

const diff = (
	path: string,
	additions: number,
	deletions: number,
	status: WorktreeDiffFile["status"] = "modified",
): WorktreeDiffFile => ({ path, status, additions, deletions, patch: "@@ -1 +1 @@\n-a\n+b" }) as WorktreeDiffFile;

let api: RendererApi;

function useApi(overrides: Record<string, unknown>) {
	api?.restore();
	api = installRendererApi(overrides);
}

beforeEach(() => {
	useApi({
		getWorktreeDiff: vi.fn(async () => ({ success: true, data: { files: [] } })),
		getFileDiff: vi.fn(async () => ({ success: false })),
	});
});
afterEach(() => {
	cleanup();
	api.restore();
	localStorage.clear();
});

function show(files: string[], taskId?: string) {
	return render(
		<SubtaskFilesViewer files={files} subtaskTitle="Subtask" taskId={taskId} onClose={vi.fn()} />,
	);
}

const row = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name.replace(".", "\\.")}`) });
/** The file or folder icon of a row: the one after its chevron. */
const icon = (name: string) => row(name).querySelectorAll("svg")[1];

describe("SubtaskFilesViewer: folders", () => {
	it("opens and closes a folder from its row", () => {
		show(["src/app.ts"]);
		expect(screen.queryByText("app.ts")).toBeNull();
		expect(icon("src")).toHaveClass("lucide-folder");

		fireEvent.click(row("src"));
		expect(screen.getByText("app.ts")).toBeInTheDocument();
		expect(icon("src")).toHaveClass("lucide-folder-open");

		fireEvent.click(row("src"));
		expect(screen.queryByText("app.ts")).toBeNull();
	});

	it("expands every folder at every depth at once", () => {
		show(["src/a/b/deep.ts", "docs/guide.md"]);
		fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
		expect(screen.getByText("deep.ts")).toBeInTheDocument();
		expect(screen.getByText("guide.md")).toBeInTheDocument();
		expect(screen.getByText("Folders").previousElementSibling).toHaveTextContent("4");
	});

	it("keeps a path that is both a file and a folder open as a folder", () => {
		const tree = buildFileTree(["src/a", "src/a/b.ts"], new Map());
		const a = tree[0].children?.[0];
		expect(a).toMatchObject({ name: "a", path: "src/a", isFolder: false });
		expect(a?.children?.map((child) => child.path)).toEqual(["src/a/b.ts"]);

		show(["src/a", "src/a/b.ts"]);
		fireEvent.click(screen.getByRole("button", { name: "Expand all" }));
		expect(screen.getByText("b.ts")).toBeInTheDocument();
		fireEvent.click(row("a"));
		expect(screen.queryByText("b.ts")).toBeNull();
	});
});

describe("SubtaskFilesViewer: files", () => {
	it.each([
		["a.json", "lucide-file-json", "text-warning"],
		["b.ts", "lucide-file-code", "text-blue-500"],
		["c.tsx", "lucide-file-code", "text-blue-500"],
		["d.js", "lucide-file-code", "text-warning"],
		["e.jsx", "lucide-file-code", "text-warning"],
		["f.css", "lucide-file-code", "text-pink-500"],
		["g.scss", "lucide-file-code", "text-pink-500"],
		["h.md", "lucide-file-text", "text-slate-500"],
		["i.html", "lucide-file-code", "text-orange-500"],
		["j.py", "lucide-file-code", "text-success"],
		["k.xml", "lucide-file-code", "text-purple-500"],
		["l.yaml", "lucide-file-code", "text-purple-500"],
		["m.yml", "lucide-file-code", "text-purple-500"],
		["n.resx", "lucide-file-code", "text-purple-500"],
		["o.TXT", "lucide-file", "text-muted-foreground"],
	])("draws %s with its kind's icon", (name, shape, colour) => {
		show([name]);
		expect(icon(name)).toHaveClass(shape, colour);
	});

	it.each([
		["only added lines", diff("add.ts", 4, 0, "added"), "+4", "-0", "Added"],
		["only removed lines", diff("del.ts", 0, 3, "deleted"), "-3", "+0", "Deleted"],
	])("counts a file with %s", async (_name, file, shown, hidden, status) => {
		useApi({ getWorktreeDiff: vi.fn(async () => ({ success: true, data: { files: [file] } })) });
		show([file.path], "t1");
		const line = await screen.findAllByText(shown);
		expect(line.length).toBeGreaterThan(0);
		const fileRow = row(file.path);
		expect(fileRow).not.toHaveTextContent(hidden);
		expect(fileRow.querySelector(`[title="${status}"]`)).not.toBeNull();
	});

	it.each([
		["a longer diff path", "web/src/app.ts", "src\\app.ts"],
		["a longer planned path", "src/app.ts", "/repo/src/app.ts"],
	])("matches a planned file to its diff by %s", async (_name, diffPath, planned) => {
		useApi({
			getWorktreeDiff: vi.fn(async () => ({ success: true, data: { files: [diff(diffPath, 7, 2)] } })),
		});
		show([planned], "t1");
		expect(await screen.findAllByText("+7")).toHaveLength(2);
	});

	it("shows a file's extension when its diff has no line", async () => {
		useApi({
			getWorktreeDiff: vi.fn(async () => ({
				success: true,
				data: { files: [diff("moved.ts", 0, 0, "renamed")] },
			})),
		});
		show(["moved.ts"], "t1");
		await screen.findByText("+0");
		expect(row("moved.ts")).toHaveTextContent("ts");
		expect(row("moved.ts").querySelector('[title="Renamed"]')).toBeNull();
	});

	it("says what a click on a file does", () => {
		show(["notes.md"]);
		expect(row("notes.md")).toHaveAttribute("title", "View changes");
		fireEvent.click(row("notes.md"));
		expect(row("notes.md")).toHaveAttribute("title", "Hide changes");
	});
});

describe("SubtaskFilesViewer: diff layout and late answers", () => {
	it("hands the chosen layout to the diff and remembers it", async () => {
		useApi({
			getWorktreeDiff: vi.fn(async () => ({ success: true, data: { files: [diff("app.ts", 1, 1)] } })),
		});
		show(["app.ts"], "t1");
		fireEvent.click(await screen.findByRole("button", { name: /^app\.ts/ }));
		fireEvent.click(screen.getByRole("button", { name: "Side by side" }));
		expect(stubProps("DiffViewer").viewMode).toBe("split");
		expect(localStorage.getItem(DIFF_VIEW_MODE_STORAGE_KEY)).toBe("split");
		expect(screen.getByRole("button", { name: "Side by side" })).toHaveAttribute("aria-pressed", "true");
	});

	it("ignores a failure that arrives after the viewer closed", async () => {
		let fail: (reason: unknown) => void = () => undefined;
		useApi({ getWorktreeDiff: vi.fn(() => new Promise((_resolve, reject) => (fail = reject))) });
		const view = show(["app.ts"], "t1");
		view.unmount();
		await act(async () => fail(new Error("IPC")));
		expect(screen.queryByText("Unable to load changes for this task")).toBeNull();
	});
});
