/**
 * @vitest-environment node
 *
 * Line comments over IPC, on a real repository: the path must stay inside
 * the task's worktree, the excerpt is read by the main process, every spec
 * copy is written, a comment whose lines are gone turns stale, and only the
 * open comments the request names reach QA_FIX_REQUEST.md.
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ipcMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ repo: "", dirs: [] as string[], card: null as null | { cardId: string } }));

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock("../../../cli-tool-manager", () => ({ getToolPath: () => "git" }));
vi.mock("../../../server-board-actions", () => ({ findServerCard: () => state.card }));
vi.mock("../../../worktree-paths", () => ({ findTaskWorktree: () => state.repo }));
vi.mock("../shared", () => ({
	findTaskAndProject: (id: string) =>
		id === "task-1" ? { task: { id, specId: "001" }, project: { path: "/unused" } } : { task: null, project: null },
}));
vi.mock("../resume-task", () => ({ getSpecPaths: () => ({}), allSpecDirs: () => state.dirs }));

import {
	addReviewComment,
	listReviewComments,
	openCommentsFor,
	registerReviewCommentsHandlers,
	updateReviewComment,
} from "../review-comments-handlers";

const SERVICE = "class OrderService {\n  total(order) {\n    return order.items.sum();\n  }\n}\n";

function git(...args: string[]): string {
	return execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@example.com", ...args], {
		cwd: state.repo,
		encoding: "utf-8",
	}).trim();
}

beforeEach(() => {
	const root = mkdtempSync(path.join(tmpdir(), "review-comments-"));
	state.repo = path.join(root, "wt");
	mkdirSync(path.join(state.repo, "src"), { recursive: true });
	git("init", "-q", "-b", "main");
	writeFileSync(path.join(state.repo, "src", "OrderService.ts"), SERVICE, "utf-8");
	git("add", "-A");
	git("commit", "-q", "-m", "base");
	state.dirs = [path.join(root, "spec-a"), path.join(root, "spec-b")];
	for (const d of state.dirs) mkdirSync(d, { recursive: true });
	state.card = null;
});

describe("review comments handlers", () => {
	it("anchors a comment with the excerpt it reads, in every spec copy", async () => {
		const result = await addReviewComment("task-1", { path: "src/OrderService.ts", side: "new", line: 3, text: "Null order?" });
		expect(result.success).toBe(true);
		const [c] = result.data ?? [];
		expect(c.excerpt).toEqual(["  total(order) {", "    return order.items.sum();", "  }"]);
		expect(c.commit).toBe(git("rev-parse", "HEAD"));
		for (const d of state.dirs) {
			expect(readFileSync(path.join(d, "review-comments.json"), "utf-8")).toContain("Null order?");
		}
	});

	it.each([
		[{ path: "../outside.ts", line: 1, text: "x" }, "invalid_path"],
		[{ path: "src/missing.ts", line: 1, text: "x" }, "invalid_path"],
		[{ path: "src/OrderService.ts", line: 99, text: "x" }, "invalid_line"],
		[{ path: "src/OrderService.ts", line: 1, text: "x", commit: "deadbeef" }, "invalid_commit"],
	])("refuses %j", async (input, error) => {
		expect(await addReviewComment("task-1", input)).toEqual({ success: false, error });
	});

	it("refuses a link that leaves the worktree", async () => {
		const outside = path.join(path.dirname(state.repo), "secret.txt");
		writeFileSync(outside, "token\n", "utf-8");
		symlinkSync(outside, path.join(state.repo, "src", "link.txt"));
		expect(await addReviewComment("task-1", { path: "src/link.txt", line: 1, text: "x" })).toEqual({
			success: false,
			error: "invalid_path",
		});
	});

	it("marks stale a comment whose lines are gone, and lets the person resolve one", async () => {
		const added = await addReviewComment("task-1", { path: "src/OrderService.ts", line: 3, text: "Null order?" });
		const id = added.data?.[0].id ?? "";
		writeFileSync(path.join(state.repo, "src", "OrderService.ts"), "export {};\n", "utf-8");
		expect((await listReviewComments("task-1")).data?.[0].status).toBe("stale");
		expect((await updateReviewComment("task-1", id, "resolve")).data?.[0].status).toBe("resolved");
		expect(await updateReviewComment("task-1", id, "approve")).toEqual({ success: false, error: "invalid_action" });
	});

	it("gives the fixer only the open comments the request names, at their current line", async () => {
		const first = await addReviewComment("task-1", { path: "src/OrderService.ts", line: 3, text: "Null order?" });
		const second = await addReviewComment("task-1", { path: "src/OrderService.ts", line: 1, text: "Rename" });
		const [a, b] = second.data ?? [];
		await updateReviewComment("task-1", b.id, "resolve");
		writeFileSync(path.join(state.repo, "src", "OrderService.ts"), `// header\n${SERVICE}`, "utf-8");
		const sent = openCommentsFor("task-1", [a.id, b.id, "made-up"]);
		expect(sent.map((c) => [c.id, c.line])).toEqual([[first.data?.[0].id, 4]]);
		expect(openCommentsFor("task-1", "not a list")).toEqual([]);
	});

	it("names nothing but a task, and leaves a server card alone", async () => {
		expect(await listReviewComments("../../x")).toEqual({ success: false, error: "task_not_found" });
		state.card = { cardId: "c" };
		expect(await listReviewComments("task-1")).toEqual({ success: false, error: "local_only" });
	});

	it("refuses a task id that is not a short string, a task without worktree or spec", async () => {
		expect(await listReviewComments(42)).toEqual({ success: false, error: "task_not_found" });
		expect(await listReviewComments("x".repeat(301))).toEqual({ success: false, error: "task_not_found" });
		expect(await addReviewComment("", { path: "a", line: 1, text: "x" })).toEqual({ success: false, error: "task_not_found" });
		expect(await updateReviewComment("nope", "id", "resolve")).toEqual({ success: false, error: "task_not_found" });
		expect(openCommentsFor("nope", ["id"])).toEqual([]);
		const repo = state.repo;
		state.repo = "";
		expect(await listReviewComments("task-1")).toEqual({ success: false, error: "no_worktree" });
		state.repo = repo;
		state.dirs = [];
		expect(await listReviewComments("task-1")).toEqual({ success: false, error: "no_spec" });
	});

	it("refuses the worktree itself as a file, and an input the shared check refuses", async () => {
		expect(await addReviewComment("task-1", { path: ".", line: 1, text: "x" })).toEqual({ success: false, error: "invalid_path" });
		expect(await addReviewComment("task-1", { path: "src/OrderService.ts", line: 1, text: "   " })).toEqual({
			success: false,
			error: "empty_comment",
		});
	});

	it("reads a file without a final newline", async () => {
		writeFileSync(path.join(state.repo, "src", "flat.ts"), "a\nb", "utf-8");
		const result = await addReviewComment("task-1", { path: "src/flat.ts", line: 2, text: "Why b?" });
		expect(result.data?.[0].excerpt).toEqual(["a", "b"]);
	});

	it("anchors a removed line in HEAD, or in the commit of a group", async () => {
		const head = git("rev-parse", "HEAD");
		writeFileSync(path.join(state.repo, "src", "OrderService.ts"), "export {};\n", "utf-8");
		const old = await addReviewComment("task-1", { path: "src/OrderService.ts", side: "old", line: 3, text: "Gone?" });
		expect(old.data?.[0]).toMatchObject({ side: "old", commit: head, excerpt: ["  total(order) {", "    return order.items.sum();", "  }"] });
		const inCommit = await addReviewComment("task-1", { path: "src/OrderService.ts", line: 1, text: "Name", commit: head });
		expect(inCommit.data?.[1]).toMatchObject({ side: "new", commit: head, excerpt: ["class OrderService {", "  total(order) {"] });
		// A file the commit does not hold.
		writeFileSync(path.join(state.repo, "src", "New.ts"), "new\n", "utf-8");
		expect(await addReviewComment("task-1", { path: "src/New.ts", line: 1, text: "x", commit: head })).toEqual({
			success: false,
			error: "invalid_path",
		});
		// An old-side comment never turns stale, and reaches the fixer at its own line.
		const list = await listReviewComments("task-1");
		expect(list.data?.map((c) => c.status)).toEqual(["open", "stale"]);
		expect(openCommentsFor("task-1", [old.data?.[0].id]).map((c) => c.line)).toEqual([3]);
	});

	it("refuses the old side when the worktree has no commit", async () => {
		rmSync(path.join(state.repo, ".git"), { recursive: true, force: true });
		git("init", "-q", "-b", "main");
		expect(await addReviewComment("task-1", { path: "src/OrderService.ts", side: "old", line: 1, text: "x" })).toEqual({
			success: false,
			error: "invalid_commit",
		});
	});

	it("stops at the comment limit", async () => {
		const many = Array.from({ length: 500 }, (_, i) => ({ id: `c${i}`, path: "src/OrderService.ts", line: 1, status: "resolved" }));
		writeFileSync(path.join(state.dirs[0], "review-comments.json"), JSON.stringify({ comments: many }), "utf-8");
		expect(await addReviewComment("task-1", { path: "src/OrderService.ts", line: 1, text: "x" })).toEqual({
			success: false,
			error: "too_many_comments",
		});
	});

	it("writes the copies it can, and says when none could be written", async () => {
		const added = await addReviewComment("task-1", { path: "src/OrderService.ts", line: 1, text: "x" });
		const id = added.data?.[0].id ?? "";
		const [kept, gone] = state.dirs;
		rmSync(gone, { recursive: true, force: true });
		expect((await updateReviewComment("task-1", id, "resolve")).success).toBe(true);
		expect(readFileSync(path.join(kept, "review-comments.json"), "utf-8")).toContain('"resolved"');
		state.dirs = [gone];
		expect(await addReviewComment("task-1", { path: "src/OrderService.ts", line: 1, text: "y" })).toEqual({
			success: false,
			error: "not_writable",
		});
		expect(await updateReviewComment("task-1", "missing", "delete")).toEqual({ success: false, error: "comment_not_found" });
		// The copy is still read, but its temporary file cannot be written.
		mkdirSync(path.join(kept, `review-comments.json.${process.pid}.tmp`));
		state.dirs = [kept, gone];
		expect(await updateReviewComment("task-1", id, "delete")).toEqual({ success: false, error: "not_writable" });
	});

	it("reopens and deletes a comment, and refuses an unknown one", async () => {
		const added = await addReviewComment("task-1", { path: "src/OrderService.ts", line: 1, text: "x" });
		const id = added.data?.[0].id ?? "";
		await updateReviewComment("task-1", id, "resolve");
		expect((await updateReviewComment("task-1", id, "reopen")).data?.[0].status).toBe("open");
		expect(await updateReviewComment("task-1", 7, "delete")).toEqual({ success: false, error: "invalid_action" });
		expect(await updateReviewComment("task-1", "missing", "delete")).toEqual({ success: false, error: "comment_not_found" });
		expect((await updateReviewComment("task-1", id, "delete")).data).toEqual([]);
	});

	it("leaves a stored path it cannot read as it is, and keeps the stored line when the excerpt moved away", async () => {
		const stored = [
			{ id: "dot", path: ".", line: 1, excerpt: ["x"], status: "open", created_at: "1" },
			{ id: "moved", path: "src/OrderService.ts", line: 2, excerpt: ["nowhere"], status: "open", created_at: "2" },
		];
		writeFileSync(path.join(state.dirs[0], "review-comments.json"), JSON.stringify({ comments: stored }), "utf-8");
		const listed = await listReviewComments("task-1");
		expect(listed.data?.map((c) => [c.id, c.status])).toEqual([
			["dot", "open"],
			["moved", "stale"],
		]);
		// A stale comment is not sent; one still open whose lines vanished since keeps its line.
		writeFileSync(path.join(state.dirs[0], "review-comments.json"), JSON.stringify({ comments: [stored[1]] }), "utf-8");
		rmSync(state.dirs[1], { recursive: true, force: true });
		expect(openCommentsFor("task-1", ["moved", "dot"]).map((c) => [c.id, c.line])).toEqual([["moved", 2]]);
		expect(openCommentsFor("task-1", [])).toEqual([]);
		// A file removed from the worktree: the stored line is all there is.
		const removed = { ...stored[1], id: "removed", path: "src/Removed.ts", line: 5 };
		writeFileSync(path.join(state.dirs[0], "review-comments.json"), JSON.stringify({ comments: [removed] }), "utf-8");
		expect(openCommentsFor("task-1", ["removed"]).map((c) => c.line)).toEqual([5]);
	});

	it("lists without writing when nothing turned stale", async () => {
		await addReviewComment("task-1", { path: "src/OrderService.ts", line: 3, text: "Null order?" });
		const file = path.join(state.dirs[0], "review-comments.json");
		const before = readFileSync(file, "utf-8");
		writeFileSync(file, before.replace("Null order?", "Edited elsewhere"), "utf-8");
		expect((await listReviewComments("task-1")).data?.[0].status).toBe("open");
		expect(readFileSync(path.join(state.dirs[1], "review-comments.json"), "utf-8")).toBe(before);
	});

	it("registers the three channels on the handlers", async () => {
		registerReviewCommentsHandlers();
		const calls = vi.mocked(ipcMain.handle).mock.calls;
		const byChannel = new Map(calls.map(([channel, fn]) => [channel, fn as (...a: unknown[]) => Promise<unknown>]));
		expect(byChannel.size).toBe(3);
		const [list, add, update] = [...byChannel.values()];
		expect(await list({}, "nope")).toEqual({ success: false, error: "task_not_found" });
		expect(await add({}, "nope", {})).toEqual({ success: false, error: "task_not_found" });
		expect(await update({}, "nope", "id", "resolve")).toEqual({ success: false, error: "task_not_found" });
	});
});
