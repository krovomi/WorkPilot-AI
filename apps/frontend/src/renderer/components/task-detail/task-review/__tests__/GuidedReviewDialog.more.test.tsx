/** @vitest-environment jsdom */
/**
 * The guided review, around the cases next door: "viewed" marks that cannot
 * be read back, the ways loading the groups fails, the group picked kept
 * across a reload, the title of each kind of group, and the details of a
 * file (a change by a group the list does not know, a move out, a QA note
 * without a line, a file without a text diff).
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../../shared/i18n";
import type { ReviewGroup, ReviewGroupFile, ReviewGroups } from "../../../../../shared/types/review-groups";
import { GuidedReviewDialog } from "../GuidedReviewDialog";

function file(path: string, over: Partial<ReviewGroupFile> = {}): ReviewGroupFile {
	return {
		path,
		status: "modified",
		additions: 1,
		deletions: 1,
		patch: "@@ -1 +1 @@\n-a\n+b",
		hash: `h-${path}`,
		outOfPlan: false,
		touchedLater: [],
		moved: [],
		qaNotes: [],
		...over,
	};
}

function group(key: string, over: Partial<ReviewGroup> = {}): ReviewGroup {
	return { key, kind: "subtask", title: key, description: "", files: [file(`${key}.ts`)], ...over };
}

function answer(groups: ReviewGroup[], over: Partial<ReviewGroups> = {}) {
	return { success: true, data: { approximate: false, outOfPlan: [], unanchoredQa: [], groups, ...over } };
}

const api = { getReviewGroups: vi.fn() };
const original = globalThis.electronAPI;

beforeEach(() => {
	window.localStorage.clear();
	api.getReviewGroups.mockReset().mockResolvedValue(answer([group("one"), group("two")]));
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
});
afterEach(() => {
	cleanup();
	globalThis.electronAPI = original;
});

function show(open = true) {
	const props = { taskId: "task-1", onOpenChange: vi.fn(), onShowFinalDiff: vi.fn() };
	const view = render(<GuidedReviewDialog open={open} {...props} />);
	return {
		...props,
		reopen: (next: boolean) => view.rerender(<GuidedReviewDialog open={next} {...props} />),
	};
}

const nav = () => screen.getByRole("navigation", { name: "Groups of changes" });
const groupButton = (name: string) => within(nav()).getByRole("button", { name: new RegExp(name) });

describe("GuidedReviewDialog: viewed marks", () => {
	it.each([
		["unreadable", "{not json"],
		["not an object", "5"],
		["empty", "null"],
	])("starts with nothing viewed when the stored marks are %s", async (_name, stored) => {
		window.localStorage.setItem("workpilot:guided-review:task-1", stored);
		show();
		expect(await screen.findAllByText("0/1 viewed")).toHaveLength(2);
	});
});

describe("GuidedReviewDialog: loading", () => {
	it("waits until it is opened, and says it is grouping meanwhile", async () => {
		let resolve: (value: unknown) => void = () => undefined;
		api.getReviewGroups.mockReturnValue(new Promise((r) => (resolve = r)));
		const view = show(false);
		expect(api.getReviewGroups).not.toHaveBeenCalled();
		view.reopen(true);
		expect(await screen.findByText("Grouping the changes…")).toBeInTheDocument();
		await act(async () => resolve(answer([group("one")])));
		expect(screen.queryByText("Grouping the changes…")).toBeNull();
	});

	it.each([
		["a bare refusal", () => api.getReviewGroups.mockResolvedValue({ success: false })],
		["a failure", () => api.getReviewGroups.mockRejectedValue(new Error("IPC"))],
		["a code it has no sentence for", () => api.getReviewGroups.mockResolvedValue({ success: false, error: "EIO" })],
	])("says git could not compute the changes after %s", async (_name, arrange) => {
		arrange();
		show();
		expect(
			await screen.findByText("Git could not compute the changes. The final diff may still open."),
		).toBeInTheDocument();
	});

	it("says when the task changed nothing", async () => {
		api.getReviewGroups.mockResolvedValue(answer([]));
		show();
		expect(await screen.findByText("The task has not changed anything yet.")).toBeInTheDocument();
	});

	it("keeps the group picked across a reload, or goes back to the first one", async () => {
		const view = show();
		fireEvent.click(await screen.findByRole("button", { name: /^two/ }));
		expect(groupButton("^two")).toHaveAttribute("aria-current", "true");

		view.reopen(false);
		view.reopen(true);
		await screen.findAllByText("0/1 viewed");
		expect(groupButton("^two")).toHaveAttribute("aria-current", "true");

		api.getReviewGroups.mockResolvedValue(answer([group("one"), group("three")]));
		view.reopen(false);
		view.reopen(true);
		expect(await screen.findByRole("button", { name: /^three/ })).toBeInTheDocument();
		expect(groupButton("^one")).toHaveAttribute("aria-current", "true");
	});

	it("warns that older builds group approximately, and lists QA notes on no changed file", async () => {
		api.getReviewGroups.mockResolvedValue(
			answer([group("one")], {
				approximate: true,
				unanchoredQa: [
					{ file: "docs/api.md", line: 12, title: "Outdated route", severity: "minor" },
					{ file: "README.md", line: null, title: "No setup step", severity: "minor" },
				],
			}),
		);
		show();
		expect(await screen.findByText(/This task was built before WorkPilot recorded/)).toBeInTheDocument();
		expect(screen.getByText("QA issues about files this task did not change")).toBeInTheDocument();
		expect(screen.getByText("docs/api.md:12")).toBeInTheDocument();
		expect(screen.getByText("README.md")).toBeInTheDocument();
	});
});

describe("GuidedReviewDialog: group titles", () => {
	it("names each kind of group", async () => {
		api.getReviewGroups.mockResolvedValue(
			answer([
				group("s1", { title: "Add the route", part: 1, parts: 2 }),
				group("s2", { title: "", subtaskId: "subtask-2" }),
				group("c1", { kind: "commit", title: "", to: "0123456789abcdef" }),
				group("c2", { kind: "commit", title: "" }),
				group("u", { kind: "uncommitted", title: "" }),
			]),
		);
		show();
		expect(await screen.findByRole("button", { name: /Add the route \(part 1 of 2\)/ })).toBeInTheDocument();
		expect(groupButton("subtask-2")).toBeInTheDocument();
		expect(groupButton("01234567")).toBeInTheDocument();
		const uncommitted = groupButton("Not committed yet");
		expect(uncommitted.querySelector(".lucide-pencil-line")).not.toBeNull();
		expect(groupButton("01234567").querySelector(".lucide-git-commit-horizontal, .lucide-git-commit")).not.toBeNull();

		fireEvent.click(groupButton("01234567"));
		expect(screen.getByText(/A commit no subtask recorded/)).toBeInTheDocument();
		const buttons = within(nav()).getAllByRole("button");
		expect(buttons[3]).toHaveTextContent(/^0\/1 viewed/);
	});
});

describe("GuidedReviewDialog: a file", () => {
	it("names a later group it does not know by its key, and tells a move out", async () => {
		api.getReviewGroups.mockResolvedValue(
			answer([
				group("one", {
					files: [
						file("a.ts", {
							touchedLater: ["commit:gone"],
							moved: [{ direction: "out", otherPath: "b.ts", lines: 1, preview: "const x = 1;" }],
							qaNotes: [{ file: "a.ts", line: null, title: "Unused import", severity: "minor" }],
						}),
					],
				}),
			]),
		);
		const props = show();
		expect(await screen.findByText(/Changed again later by: commit:gone\./)).toBeInTheDocument();
		expect(screen.getByText("1 line moved to b.ts")).toBeInTheDocument();
		const note = screen.getByText("Unused import").parentElement as HTMLElement;
		expect(note).not.toHaveTextContent(/line \d/);
		fireEvent.click(screen.getByRole("button", { name: "See the final diff" }));
		expect(props.onShowFinalDiff).toHaveBeenCalled();
	});

	it("says a file has no text diff, and folds it on request", async () => {
		api.getReviewGroups.mockResolvedValue(answer([group("one", { files: [file("logo.png", { patch: "" })] })]));
		show();
		expect(await screen.findByText("No text diff for this file (binary or too large).")).toBeInTheDocument();
		const toggle = screen.getByRole("button", { name: "logo.png" });
		expect(toggle).toHaveAttribute("aria-expanded", "true");
		fireEvent.click(toggle);
		expect(toggle).toHaveAttribute("aria-expanded", "false");
		expect(screen.queryByText("No text diff for this file (binary or too large).")).toBeNull();
	});
});
