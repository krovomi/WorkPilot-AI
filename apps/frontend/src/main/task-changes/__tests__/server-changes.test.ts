/**
 * @vitest-environment node
 *
 * A server card's live « Changements »: the server's snapshot taken field by
 * field, its pushes on the project's stream followed (with or without the
 * files), one file's patch read through the snapshot's route, and an older
 * server without those routes read as before.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../../shared/types";
import type { StreamHolder } from "../../server-project-stream";

type Reply = { ok: true; data?: unknown } | { ok: false; error: string };

const h = vi.hoisted(() => ({
	routes: {} as Record<string, Reply>,
	sent: [] as string[],
	holder: null as StreamHolder | null,
	released: 0,
	held: true,
	review: { success: true, data: { files: [], summary: "" } } as Record<string, unknown>,
}));

vi.mock("../../server-connection", () => ({
	authedFetch: async (url: string, method: string) => {
		h.sent.push(`${method} ${url}`);
		return h.routes[`${method} ${url.split("?")[0]}`] ?? { ok: false, error: "unexpected" };
	},
}));
vi.mock("../../server-project-stream", () => ({
	holdProjectStream: (_projectId: string, holder: StreamHolder) => {
		if (!h.held) return null;
		h.holder = holder;
		return () => {
			h.released++;
		};
	},
}));
vi.mock("../../server-board-review", () => ({
	serverWorktreeDiff: vi.fn(async () => h.review),
	serverFileDiff: vi.fn(async (_card: unknown, file: string) => ({
		success: true,
		data: { path: file, status: "modified", additions: 0, deletions: 0, patch: "+old" },
	})),
}));

import {
	followServerChanges,
	parseServerSnapshot,
	readServerChanges,
	serverChangeFile,
} from "../server-changes";

const card = { project: { id: "p 1" } as Project, cardId: "001-login" };
const SNAPSHOT = "GET /api/board/cards/001-login/changes/snapshot";
const PATCH = "GET /api/board/cards/001-login/changes/patch";
const file = { path: "src/a.ts", status: "modified", additions: 2, deletions: 1, uncommitted: true };

beforeEach(() => {
	h.routes = {};
	h.sent = [];
	h.holder = null;
	h.released = 0;
	h.held = true;
	h.review = { success: true, data: { files: [], summary: "" } };
});

describe("the server's snapshot", () => {
	it("is taken field by field", () => {
		expect(
			parseServerSnapshot({
				exists: true,
				baseBranch: "main",
				files: [
					{ ...file, extra: "dropped" },
					{ path: "b\\c.bin", status: "added", additions: -3, deletions: "x", binary: true, oldPath: "", uncommitted: "yes" },
					{ path: "r.ts", status: "renamed", additions: 1.7, deletions: 0, oldPath: "q.ts" },
					{ path: "", status: "modified" },
					{ path: "z.ts", status: "copied" },
					"junk",
				],
			}),
		).toEqual({
			baseBranch: "main",
			files: [
				{ path: "src/a.ts", status: "modified", additions: 2, deletions: 1, uncommitted: true },
				{ path: "b/c.bin", status: "added", additions: 0, deletions: 0, uncommitted: false, binary: true },
				{ path: "r.ts", status: "renamed", additions: 1, deletions: 0, uncommitted: false, oldPath: "q.ts" },
			],
		});
	});

	it("says no workspace, a failure, a cut list and an unexpected answer", () => {
		expect(parseServerSnapshot({ exists: false, files: [file] })).toBeNull();
		expect(() => parseServerSnapshot({ exists: true, error: "Git could not read the changes" })).toThrow(
			"Git could not read the changes",
		);
		expect(() => parseServerSnapshot([])).toThrow("Unexpected answer from the server");
		const cut = parseServerSnapshot({ exists: true, truncated: true, files: [file], baseBranch: 7 });
		expect(cut).toMatchObject({ truncated: true, baseBranch: null });
		const many = parseServerSnapshot({ exists: true, files: Array.from({ length: 1005 }, () => file) });
		expect(many?.files).toHaveLength(1000);
		expect(many?.truncated).toBe(true);
		expect(parseServerSnapshot({ exists: true })?.files).toEqual([]);
	});
});

describe("one read", () => {
	it("asks the snapshot route of the card's project", async () => {
		h.routes[SNAPSHOT] = { ok: true, data: { exists: true, files: [file], baseBranch: "main" } };
		expect((await readServerChanges(card))?.files).toHaveLength(1);
		expect(h.sent).toEqual(["GET /api/board/cards/001-login/changes/snapshot?project_id=p%201"]);
	});

	it("reports the server's refusal", async () => {
		h.routes[SNAPSHOT] = { ok: false, error: "Missing permission: task.read" };
		await expect(readServerChanges(card)).rejects.toThrow("Missing permission: task.read");
		h.routes[SNAPSHOT] = { ok: false, error: "" };
		await expect(readServerChanges(card)).rejects.toThrow("Server changes unavailable");
	});

	it("reads an older server through its review route", async () => {
		h.routes[SNAPSHOT] = { ok: false, error: "Not Found" };
		h.review = {
			success: true,
			data: { files: [{ path: "a.py", status: "added", additions: 1, deletions: 0 }], summary: "" },
		};
		expect(await readServerChanges(card)).toEqual({
			files: [{ path: "a.py", status: "added", additions: 1, deletions: 0, uncommitted: false }],
			baseBranch: null,
		});
		h.review = { success: false, error: "No worktree found for this task" };
		expect(await readServerChanges(card)).toBeNull();
		h.review = { success: false, error: "Forbidden" };
		await expect(readServerChanges(card)).rejects.toThrow("Forbidden");
		h.review = { success: false };
		await expect(readServerChanges(card)).rejects.toThrow("Server changes unavailable");
	});
});

describe("the pushes", () => {
	function follow() {
		const pushes: unknown[] = [];
		const lives: boolean[] = [];
		const stop = followServerChanges(card, {
			push: (...args: unknown[]) => pushes.push(args.length ? args[0] : "read"),
			live: (on) => lives.push(on),
		});
		return { pushes, lives, stop };
	}

	it("hand over this card's list, and ask a read when it is not carried", () => {
		const { pushes, lives, stop } = follow();
		const holder = h.holder as StreamHolder;
		holder.onLive(true);
		holder.onEvent({ type: "card_changes", data: { spec: "001-login", complete: true, snapshot: { exists: true, files: [file] } } });
		holder.onEvent({ type: "card_changes", data: { spec: "002-other", complete: true, snapshot: {} } });
		holder.onEvent({ type: "spec_updated", data: { spec: "001-login" } });
		holder.onEvent({ type: "card_changes", data: { spec: "001-login", complete: false, snapshot: {} } });
		holder.onEvent({ type: "card_changes", data: { spec: "001-login", complete: true, snapshot: "junk" } });
		holder.onEvent({ type: "card_changes", data: { spec: "001-login", complete: true, snapshot: { exists: false } } });
		holder.onLive(false);
		expect(lives).toEqual([true, false]);
		expect(pushes).toEqual([
			"read",
			{ files: [{ ...file }], baseBranch: null },
			"read",
			"read",
			null,
		]);
		stop();
		expect(h.released).toBe(1);
	});

	it("stop quietly when the stream cannot be held", () => {
		h.held = false;
		const { stop } = follow();
		expect(() => stop()).not.toThrow();
	});
});

describe("one file", () => {
	it("is read with its patch, uncommitted work included", async () => {
		h.routes[PATCH] = { ok: true, data: { ...file, patch: "+x" } };
		expect(await serverChangeFile(card, "./src/a.ts")).toEqual({
			success: true,
			data: { path: "src/a.ts", status: "modified", additions: 2, deletions: 1, patch: "+x" },
		});
		expect(h.sent[0]).toBe("GET /api/board/cards/001-login/changes/patch?project_id=p%201&file=src%2Fa.ts");
		h.routes[PATCH] = { ok: true, data: { ...file, patch: null } };
		expect((await serverChangeFile(card, "src/a.ts")).data?.patch).toBeUndefined();
	});

	it("refuses a name that is not one, and says the server's refusal", async () => {
		expect(await serverChangeFile(card, 42)).toEqual({ success: false, error: "Invalid file path" });
		expect(await serverChangeFile(card, "x".repeat(5000))).toEqual({ success: false, error: "Invalid file path" });
		expect(h.sent).toEqual([]);
		h.routes[PATCH] = { ok: false, error: "File not changed" };
		expect(await serverChangeFile(card, "nope.ts")).toEqual({ success: false, error: "File not changed" });
		h.routes[PATCH] = { ok: true, data: { path: "a", status: "weird" } };
		expect(await serverChangeFile(card, "a")).toEqual({ success: false, error: "Unexpected answer from the server" });
	});

	it("is read through the review route on an older server", async () => {
		h.routes[PATCH] = { ok: false, error: "Not Found" };
		expect((await serverChangeFile(card, "src/a.ts")).data?.patch).toBe("+old");
	});
});
