/**
 * Team room channels: joining sends the room's updates to the window that
 * joined, and leaves the room once that window is gone; leaving, chatting
 * and releasing a claim hand their arguments to the room module; `@ia` is
 * answered with my Insights page's provider and model, as me.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type AiOptions = {
	myId: () => string | null;
	complete: (prompt: string, systemPrompt: string) => Promise<unknown>;
	send: (projectId: string, message: string, replyTo?: string) => boolean;
	onFailure: (projectId: string) => void;
};
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	joined: true,
	onUpdate: null as ((update: { projectId: string }) => void) | null,
	room: {
		joinTeamRoom: vi.fn(),
		leaveTeamRoom: vi.fn(),
		rejectInTeamRoom: vi.fn(),
		releaseCardClaim: vi.fn((taskId: unknown) => ({ released: taskId })),
		sendTeamChat: vi.fn((..._args: unknown[]) => ({ success: true })),
		setTeamChatObserver: vi.fn(),
	},
	ai: null as AiOptions | null,
	user: { id: "u1" } as { id: string } | undefined,
	page: { provider: "", model: "" },
	runOneShotLLM: vi.fn(async (_o: unknown) => "answer"),
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../server-team-room", () => h.room);
vi.mock("../../server-connection", () => ({ getAuthState: () => ({ user: h.user }) }));
vi.mock("../../services/page-llm-config", () => ({ getPageFeatureSettings: () => h.page }));
vi.mock("../../oneshot-llm", () => ({ runOneShotLLM: h.runOneShotLLM }));
vi.mock("../../team-chat-ai", () => ({
	TeamChatAi: class {
		constructor(options: AiOptions) {
			h.ai = options;
		}
	},
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerTeamRoomHandlers } from "../team-room-handlers";

const C = IPC_CHANNELS;
const sender = () => {
	const s = {
		destroyed: false,
		sent: [] as unknown[][],
		onDestroyed: null as (() => void) | null,
		isDestroyed: () => s.destroyed,
		send: (...args: unknown[]) => s.sent.push(args),
		once: (event: string, fn: () => void) => {
			if (event === "destroyed") s.onDestroyed = fn;
		},
	};
	return s;
};

beforeEach(() => {
	h.handlers.clear();
	for (const fn of Object.values(h.room)) fn.mockClear();
	h.room.joinTeamRoom.mockImplementation((_id: unknown, onUpdate: (u: { projectId: string }) => void) => {
		h.onUpdate = onUpdate;
		return h.joined;
	});
	h.joined = true;
	h.user = { id: "u1" };
	h.page = { provider: "", model: "" };
	h.runOneShotLLM.mockClear();
	registerTeamRoomHandlers();
});

describe("team room channels", () => {
	it("send the room's updates to the window that joined, and leave once it is gone", () => {
		const s = sender();
		expect(h.handlers.get(C.TEAM_ROOM_JOIN)?.({ sender: s }, "p1")).toEqual({ success: true });
		h.onUpdate?.({ projectId: "p1" });
		expect(s.sent).toEqual([[C.TEAM_ROOM_UPDATE, { projectId: "p1" }]]);
		s.destroyed = true;
		h.onUpdate?.({ projectId: "p1" });
		expect(s.sent).toHaveLength(1);
		expect(h.room.leaveTeamRoom).toHaveBeenCalledWith("p1");
		h.room.leaveTeamRoom.mockClear();
		s.onDestroyed?.();
		expect(h.room.leaveTeamRoom).toHaveBeenCalledWith("p1");
	});

	it("answer a room it could not join without waiting for the window to close", () => {
		h.joined = false;
		const s = sender();
		expect(h.handlers.get(C.TEAM_ROOM_JOIN)?.({ sender: s }, "p9")).toEqual({ success: false });
		expect(s.onDestroyed).toBeNull();
	});

	it("hand leaving, chatting and releasing a claim to the room module", () => {
		expect(h.handlers.get(C.TEAM_ROOM_LEAVE)?.({}, "p1")).toEqual({ success: true });
		expect(h.room.leaveTeamRoom).toHaveBeenCalledWith("p1");
		expect(h.handlers.get(C.TEAM_CHAT_SEND)?.({}, "p1", "hello", "m1")).toEqual({ success: true });
		expect(h.room.sendTeamChat).toHaveBeenCalledWith("p1", "hello", "m1");
		expect(h.handlers.get(C.TEAM_LOCK_RELEASE)?.({}, "t1")).toEqual({ released: "t1" });
	});
});

describe("@ia in the team chat", () => {
	it("is answered as me, with my Insights page's provider and model when set", async () => {
		expect(h.room.setTeamChatObserver).toHaveBeenCalled();
		const ai = h.ai as AiOptions;
		expect(ai.myId()).toBe("u1");
		h.user = undefined;
		expect(ai.myId()).toBeNull();
		await ai.complete("q", "sys");
		h.page = { provider: "ollama", model: "llama3" };
		await ai.complete("q2", "sys");
		expect(h.runOneShotLLM.mock.calls.map(([o]) => o)).toEqual([
			{ prompt: "q", systemPrompt: "sys", provider: undefined, model: undefined, timeoutMs: 120_000, debugLabel: "TeamChatAI" },
			{ prompt: "q2", systemPrompt: "sys", provider: "ollama", model: "llama3", timeoutMs: 120_000, debugLabel: "TeamChatAI" },
		]);
		expect(ai.send("p1", "answer", "m1")).toBe(true);
		expect(h.room.sendTeamChat).toHaveBeenCalledWith("p1", "answer", "m1");
		ai.onFailure("p1");
		expect(h.room.rejectInTeamRoom).toHaveBeenCalledWith("p1", "ai_unavailable");
	});
});
