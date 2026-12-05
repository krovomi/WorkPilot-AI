/**
 * Server mode: each server card action stops at the first thing that fails
 * (the board unreadable, an answer without a card id, a settings change or a
 * text edit the server refuses, a card the index does not know, the runs
 * unreadable) and says why, without sending the next request.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

type Reply = { ok: true; data?: unknown } | { ok: false; error: string };

const h = vi.hoisted(() => ({
	board: { success: true, data: [] } as { success: boolean; data?: Task[]; error?: string },
	routes: {} as Record<string, Reply>,
	sent: [] as string[],
}));

vi.mock("../remote-board", () => ({
	getRemoteTasks: async () => h.board,
	parseServerTaskId: () => null,
}));
vi.mock("../server-projects", () => ({ getServerProject: () => undefined }));
vi.mock("../server-card-images", () => ({ serverImageUploads: () => ({ uploads: [] }) }));
vi.mock("../server-connection", () => ({
	authedFetch: async (url: string, method: string) => {
		const key = `${method} ${url.split("?")[0]}`;
		h.sent.push(key);
		return h.routes[key] ?? { ok: false, error: `unexpected ${key}` };
	},
}));

import {
	createServerCard,
	serverCardTask,
	startServerCard,
	stopServerCard,
	updateServerCard,
} from "../server-board-actions";

const project = { id: "p1", name: "Shop", path: "/nowhere/mirror" } as Project;
const card = { project, cardId: "001-login" };
const task = { id: "server:p1:001-login", specId: "001-login", title: "Login", description: "Users sign in." } as Task;

beforeEach(() => {
	h.board = { success: true, data: [task] };
	h.routes = {};
	h.sent = [];
});

describe("reading a card", () => {
	it("fails with the board, or names a card it does not have", async () => {
		h.board = { success: false };
		expect(await serverCardTask(project, "001-login")).toEqual({ success: false, error: "Board unavailable" });
		h.board = { success: false, error: "Offline" };
		expect(await serverCardTask(project, "001-login")).toEqual({ success: false, error: "Offline" });
		h.board = { success: true, data: [] };
		expect(await serverCardTask(project, "001-login")).toEqual({ success: false, error: "Card not found" });
	});
});

describe("creating a card", () => {
	it("passes on a refusal, and an answer without a card id is not a card", async () => {
		h.routes["POST /api/board/cards"] = { ok: false, error: "Quota reached" };
		expect(await createServerCard(project, "Login", "Users sign in.")).toEqual({ success: false, error: "Quota reached" });
		h.routes["POST /api/board/cards"] = { ok: true, data: { id: 7 } };
		expect(await createServerCard(project, "Login", "Users sign in.")).toEqual({
			success: false,
			error: "Unexpected answer from the server",
		});
	});
});

describe("editing a card", () => {
	it("stops when the card cannot be read, or the server refuses the settings or the text", async () => {
		h.board = { success: false, error: "Offline" };
		expect(await updateServerCard(card, { title: "Sign in" })).toEqual({ success: false, error: "Offline" });

		h.board = { success: true, data: [task] };
		h.routes["PATCH /api/board/cards/001-login/settings"] = { ok: false, error: "Only an owner can change the engine" };
		expect(await updateServerCard(card, { title: "Sign in", metadata: { priority: "high" } })).toEqual({
			success: false,
			error: "Only an owner can change the engine",
		});
		expect(h.sent).not.toContain("PATCH /api/board/cards/001-login");

		h.routes["PATCH /api/board/cards/001-login"] = { ok: false, error: "Work has started" };
		expect(await updateServerCard(card, { description: "Users sign in with GitHub." })).toEqual({
			success: false,
			error: "Work has started",
		});
	});

	it("refuses an empty title or a description too long before sending", async () => {
		expect(await updateServerCard(card, { title: "   " })).toEqual({ success: false, error: "Invalid title" });
		expect(await updateServerCard(card, { description: "x".repeat(100_001) })).toEqual({
			success: false,
			error: "Description too long",
		});
		expect(h.sent).toEqual([]);
	});

	it("sends nothing when nothing changed, and reads the card again", async () => {
		expect(await updateServerCard(card, null)).toEqual({ success: true, data: task });
		expect(h.sent).toEqual([]);
	});
});

describe("starting and stopping a card", () => {
	it("stops when the card, its index id or its runs cannot be read", async () => {
		h.board = { success: false, error: "Offline" };
		expect(await startServerCard(card)).toEqual({ success: false, error: "Offline" });

		h.board = { success: true, data: [task] };
		h.routes["GET /projects/p1/specs"] = { ok: true, data: [{ spec_name: "other", id: "idx-2" }] };
		expect(await startServerCard(card)).toEqual({ success: false, error: "Card not found" });
		expect(await stopServerCard(card)).toEqual({ success: false, error: "Card not found" });

		h.routes["GET /projects/p1/specs"] = { ok: false, error: "Forbidden" };
		expect(await stopServerCard(card)).toEqual({ success: false, error: "Forbidden" });

		h.routes["GET /projects/p1/specs"] = { ok: true, data: { not: "a list" } };
		expect(await stopServerCard(card)).toEqual({ success: false, error: "Card not found" });

		h.routes["GET /projects/p1/specs"] = { ok: true, data: [null, { spec_name: "001-login", id: "idx-1" }] };
		h.routes["GET /projects/p1/specs/idx-1/runs"] = { ok: false, error: "Server busy" };
		expect(await stopServerCard(card)).toEqual({ success: false, error: "Server busy" });
		h.routes["GET /projects/p1/specs/idx-1/runs"] = { ok: true, data: "none" };
		expect(await stopServerCard(card)).toEqual({ success: true });
	});
});
