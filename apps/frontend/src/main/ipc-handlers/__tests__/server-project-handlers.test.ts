/**
 * Server project channels: creating hands the input to the server module;
 * a shown board or shared view sends its changes to the window that asked
 * and is released once that window is gone (each window registered once);
 * unwatching releases it.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type Listener = (update: { projectId: string }) => void;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	watching: true,
	board: null as Listener | null,
	view: null as Listener | null,
	createServerProject: vi.fn(async (input: unknown) => ({ created: input })),
	watchServerBoard: vi.fn(),
	unwatchServerBoard: vi.fn(),
	watchServerView: vi.fn(),
	unwatchServerView: vi.fn(),
	unwatchWindowViews: vi.fn(),
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../server-projects", () => ({ createServerProject: h.createServerProject }));
vi.mock("../../server-board-live", () => ({
	watchServerBoard: h.watchServerBoard,
	unwatchServerBoard: h.unwatchServerBoard,
}));
vi.mock("../../server-live-views", () => ({
	watchServerView: h.watchServerView,
	unwatchServerView: h.unwatchServerView,
	unwatchWindowViews: h.unwatchWindowViews,
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerServerProjectHandlers } from "../server-project-handlers";

const C = IPC_CHANNELS;
const sender = (id = 7) => {
	const s = {
		id,
		destroyed: false,
		sent: [] as unknown[][],
		closed: [] as (() => void)[],
		isDestroyed: () => s.destroyed,
		send: (...args: unknown[]) => s.sent.push(args),
		once: (event: string, fn: () => void) => {
			if (event === "destroyed") s.closed.push(fn);
		},
	};
	return s;
};
const call = (channel: string, event: unknown, ...args: unknown[]) => h.handlers.get(channel)?.(event, ...args);

beforeEach(() => {
	h.handlers.clear();
	h.watching = true;
	for (const fn of [h.unwatchServerBoard, h.unwatchServerView, h.unwatchWindowViews]) fn.mockClear();
	h.watchServerBoard.mockImplementation((_id: unknown, fn: Listener) => {
		h.board = fn;
		return h.watching;
	});
	h.watchServerView.mockImplementation((_owner: unknown, _id: unknown, _view: unknown, fn: Listener) => {
		h.view = fn;
		return h.watching;
	});
	registerServerProjectHandlers();
});

describe("server project channels", () => {
	it("hand a new project to the server module", async () => {
		const input = { name: "App", repoUrl: "https://git.example/app.git", branch: "main" };
		await expect(call(C.SERVER_PROJECT_CREATE, {}, input)).resolves.toEqual({ created: input });
	});

	it("send a board's changes to the window that asked, and release it once gone or unwatched", () => {
		const s = sender();
		expect(call(C.SERVER_BOARD_WATCH, { sender: s }, "p1")).toEqual({ success: true });
		h.board?.({ projectId: "p1" });
		expect(s.sent).toEqual([[C.SERVER_BOARD_LIVE, { projectId: "p1" }]]);
		s.destroyed = true;
		h.board?.({ projectId: "p1" });
		expect(h.unwatchServerBoard).toHaveBeenCalledWith("p1");
		h.unwatchServerBoard.mockClear();
		for (const close of s.closed) close();
		expect(h.unwatchServerBoard).toHaveBeenCalledWith("p1");
		expect(call(C.SERVER_BOARD_UNWATCH, {}, "p2")).toEqual({ success: true });
		expect(h.unwatchServerBoard).toHaveBeenLastCalledWith("p2");
		h.watching = false;
		const other = sender();
		expect(call(C.SERVER_BOARD_WATCH, { sender: other }, "p3")).toEqual({ success: false });
		expect(other.closed).toEqual([]);
	});

	it("send a shared view's changes to its window, registering each window once", () => {
		const s = sender(7);
		expect(call(C.SERVER_VIEW_WATCH, { sender: s }, "p1", "list")).toEqual({ success: true });
		expect(call(C.SERVER_VIEW_WATCH, { sender: s }, "p1", "timeline")).toEqual({ success: true });
		expect(h.watchServerView).toHaveBeenCalledWith(7, "p1", "timeline", expect.any(Function));
		expect(s.closed).toHaveLength(1);
		h.view?.({ projectId: "p1" });
		expect(s.sent).toEqual([[C.SERVER_VIEW_CHANGED, { projectId: "p1" }]]);
		s.destroyed = true;
		h.view?.({ projectId: "p1" });
		expect(h.unwatchWindowViews).toHaveBeenCalledWith(7);
		h.unwatchWindowViews.mockClear();
		s.closed[0]();
		expect(h.unwatchWindowViews).toHaveBeenCalledWith(7);
		// Once closed, the window would register again.
		const again = sender(7);
		call(C.SERVER_VIEW_WATCH, { sender: again }, "p1", "list");
		expect(again.closed).toHaveLength(1);
		expect(call(C.SERVER_VIEW_UNWATCH, { sender: again }, "p1", "list")).toEqual({ success: true });
		expect(h.unwatchServerView).toHaveBeenCalledWith(7, "p1", "list");
		h.watching = false;
		const refused = sender(8);
		expect(call(C.SERVER_VIEW_WATCH, { sender: refused }, "p1", "list")).toEqual({ success: false });
		expect(refused.closed).toEqual([]);
	});
});
