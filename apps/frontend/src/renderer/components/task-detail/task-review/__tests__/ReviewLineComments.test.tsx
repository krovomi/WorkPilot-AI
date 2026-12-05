/** @vitest-environment jsdom */
/**
 * ReviewLineComments: which comments a group shows for a file (by commit, or
 * on no commit for uncommitted changes), resolve / reopen / delete, the
 * composer opened from the gutter, a refused comment, and the summary of the
 * open comments a change request will send.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "../../../../../shared/i18n";
import type { ReviewComment } from "../../../../../shared/types/review-comments";
import type { ReviewGroup } from "../../../../../shared/types/review-groups";
import {
	commentsFor,
	FileComments,
	groupVersion,
	OpenCommentsSummary,
	ReviewCommentsContext,
	type ReviewCommentsApi,
} from "../ReviewLineComments";

const group = { key: "g1", kind: "subtask", title: "", description: "", from: "aaa", to: "bbb" } as ReviewGroup;
const uncommitted = { key: "wip", kind: "uncommitted", title: "", description: "" } as ReviewGroup;

function comment(over: Partial<ReviewComment>): ReviewComment {
	return {
		id: "c",
		path: "src/a.ts",
		side: "new",
		line: 3,
		commit: "bbb",
		excerpt: [],
		excerptOffset: 0,
		text: "Rename this",
		status: "open",
		...over,
	} as ReviewComment;
}

function api(over: Partial<ReviewCommentsApi> = {}): ReviewCommentsApi {
	return {
		comments: [],
		error: null,
		add: vi.fn(async () => true),
		update: vi.fn(async () => true),
		versions: new Set(["aaa", "bbb"]),
		...over,
	};
}

function show(value: ReviewCommentsApi | null, props: Partial<Parameters<typeof FileComments>[0]> = {}) {
	const onCloseComposer = vi.fn();
	const view = render(
		<ReviewCommentsContext.Provider value={value}>
			<FileComments group={group} path="src/a.ts" target={null} onCloseComposer={onCloseComposer} {...props} />
		</ReviewCommentsContext.Provider>,
	);
	return { ...view, onCloseComposer };
}

afterEach(cleanup);

describe("commentsFor", () => {
	it("keeps a group's comments by the commit of their side, and gives uncommitted changes the others", () => {
		const onNew = comment({ id: "new" });
		const onOld = comment({ id: "old", side: "old", commit: "aaa" });
		const elsewhere = comment({ id: "other-file", path: "b.ts" });
		const unknown = comment({ id: "wip", commit: "ccc" });
		const value = api({ comments: [onNew, onOld, elsewhere, unknown] });
		expect(commentsFor(value, group, "src/a.ts").map((c) => c.id)).toEqual(["new", "old"]);
		expect(commentsFor(value, uncommitted, "src/a.ts").map((c) => c.id)).toEqual(["wip"]);
		expect(groupVersion(group, "old")).toBe("aaa");
	});
});

describe("FileComments", () => {
	it("shows nothing outside the review, or without comments or a composer", () => {
		expect(show(null).container).toBeEmptyDOMElement();
		cleanup();
		expect(show(api()).container).toBeEmptyDOMElement();
	});

	it("resolves, reopens and deletes a comment, and marks a removed line", () => {
		const value = api({
			comments: [comment({ id: "a" }), comment({ id: "b", side: "old", commit: "aaa", status: "resolved", line: 9 })],
		});
		show(value);
		expect(screen.getByText("line 9 (removed line)")).toBeInTheDocument();
		expect(screen.getByText("Resolved")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Resolve" }));
		fireEvent.click(screen.getByRole("button", { name: "Reopen" }));
		fireEvent.click(screen.getAllByRole("button", { name: "Delete the comment" })[0]);
		expect(value.update).toHaveBeenNthCalledWith(1, "a", "resolve");
		expect(value.update).toHaveBeenNthCalledWith(2, "b", "reopen");
		expect(value.update).toHaveBeenNthCalledWith(3, "a", "delete");
	});

	it("adds a comment on the chosen line of the group's version, then closes the composer", async () => {
		const value = api();
		const { onCloseComposer } = show(value, { target: { side: "old", line: 4 } as never });
		const add = screen.getByRole("button", { name: "Add the comment" });
		expect(add).toBeDisabled();
		fireEvent.change(screen.getByLabelText("Comment on line 4"), { target: { value: "Why removed?" } });
		fireEvent.click(add);
		await waitFor(() => expect(onCloseComposer).toHaveBeenCalled());
		expect(value.add).toHaveBeenCalledWith({ path: "src/a.ts", side: "old", line: 4, text: "Why removed?", commit: "aaa" });
		expect(screen.getByLabelText("Comment on line 4")).toHaveValue("");
	});

	it("keeps the composer open with its text when the comment is refused, and says why", async () => {
		const value = api({ add: vi.fn(async () => false), error: "brand_new" });
		const { onCloseComposer } = show(value, { target: { side: "new", line: 2 } as never });
		expect(screen.getByText("The comment could not be saved.")).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("Comment on line 2"), { target: { value: "Fix" } });
		fireEvent.click(screen.getByRole("button", { name: "Add the comment" }));
		await waitFor(() => expect(screen.getByRole("button", { name: "Add the comment" })).toBeEnabled());
		expect(onCloseComposer).not.toHaveBeenCalled();
		expect(screen.getByLabelText("Comment on line 2")).toHaveValue("Fix");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(onCloseComposer).toHaveBeenCalled();
	});
});

describe("OpenCommentsSummary", () => {
	it("lists the open comments a change request sends, and nothing when none is open", () => {
		const view = render(
			<OpenCommentsSummary comments={[comment({ id: "a" }), comment({ id: "b", status: "resolved", text: "Done" })]} />,
		);
		expect(screen.getByText("1 open line comment will be sent with the request:")).toBeInTheDocument();
		expect(screen.getByText("src/a.ts:3")).toBeInTheDocument();
		expect(screen.queryByText(/Done/)).toBeNull();
		view.rerender(<OpenCommentsSummary comments={[comment({ status: "stale" })]} />);
		expect(view.container).toBeEmptyDOMElement();
	});
});
