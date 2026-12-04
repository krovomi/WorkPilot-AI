/**
 * Server mode: answering a blocked subtask of a server card (the server
 * applies it, and a retry or reply starts a build run), and the review views
 * when the server's answer about the card's changes is not one.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project } from "../../shared/types";

type Reply = { ok: true; data?: unknown } | { ok: false; error: string };

const h = vi.hoisted(() => ({
	routes: {} as Record<string, Reply>,
	sent: [] as unknown[][],
	run: { success: true } as { success: boolean; error?: string },
	runs: [] as string[],
}));

vi.mock("../server-connection", () => ({
	authedFetch: async (url: string, method: string, body?: unknown) => {
		h.sent.push([method, url, body]);
		return h.routes[`${method} ${url.split("?")[0]}`] ?? { ok: false, error: "unexpected" };
	},
}));
vi.mock("../server-board-actions", () => ({
	startRun: async (_card: unknown, phase: string) => {
		h.runs.push(phase);
		return h.run;
	},
}));
vi.mock("../server-card-images", () => ({ serverImageUploads: () => ({ uploads: [] }) }));

import { serverFileDiff, serverWorktreeDiff, unblockServerSubtask } from "../server-board-review";

const card = { project: { id: "p1", path: "/mirror" } as Project, cardId: "001-login" };
const UNBLOCK = "POST /api/board/cards/001-login/subtasks/2.1%2Fa/unblock";

beforeEach(() => {
	h.routes = {};
	h.sent = [];
	h.run = { success: true };
	h.runs = [];
});

describe("a blocked subtask", () => {
	it("is answered on the server, and a build starts again only when the server says so", async () => {
		h.routes[UNBLOCK] = { ok: true, data: { restart: false } };
		expect(await unblockServerSubtask(card, "2.1/a", "skip")).toEqual({ success: true, data: { restarted: false } });
		expect(h.sent[0]).toEqual(["POST", "/api/board/cards/001-login/subtasks/2.1%2Fa/unblock?project_id=p1", { action: "skip", reply: "" }]);
		expect(h.runs).toEqual([]);

		h.routes[UNBLOCK] = { ok: true, data: { restart: true } };
		expect(await unblockServerSubtask(card, "2.1/a", "reply", "Use the v2 API")).toEqual({ success: true, data: { restarted: true } });
		expect(h.sent[1][2]).toEqual({ action: "reply", reply: "Use the v2 API" });
		expect(h.runs).toEqual(["build"]);

		h.routes[UNBLOCK] = { ok: true };
		expect(await unblockServerSubtask(card, "2.1/a", "retry")).toEqual({ success: true, data: { restarted: false } });
	});

	it("reports the server's refusal, or a build that cannot start", async () => {
		h.routes[UNBLOCK] = { ok: false, error: "Not blocked" };
		expect(await unblockServerSubtask(card, "2.1/a", "retry")).toEqual({ success: false, error: "Not blocked" });
		h.routes[UNBLOCK] = { ok: true, data: { restart: true } };
		h.run = { success: false, error: "Run already active" };
		expect(await unblockServerSubtask(card, "2.1/a", "retry")).toEqual({ success: false, error: "Run already active" });
	});
});

describe("the card's changes", () => {
	it("are an error when the server's answer is not one, or cannot be had", async () => {
		h.routes["GET /api/board/cards/001-login/changes"] = { ok: true, data: "garbage" };
		expect(await serverWorktreeDiff(card)).toEqual({ success: false, error: "Unexpected answer from the server" });
		h.routes["GET /api/board/cards/001-login/changes"] = { ok: true, data: null };
		expect(await serverFileDiff(card, "src/a.ts")).toEqual({ success: false, error: "Unexpected answer from the server" });
		h.routes["GET /api/board/cards/001-login/changes"] = { ok: false, error: "Forbidden" };
		expect(await serverFileDiff(card, "src/a.ts")).toEqual({ success: false, error: "Forbidden" });
	});
});
