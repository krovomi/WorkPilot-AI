/**
 * @vitest-environment node
 *
 * The team room's edges: the chat AI that reads along, a failure told to the
 * room, an anonymous window, a room joined again or left on sign-out, what a
 * server sends that is not what it should be, claims read for a project gone
 * or answered late, and a claim released by a joined window.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TeamRoomUpdate } from "../../shared/types";

const PID = "6f1c2b9e-0d4a-4c1e-9a7b-1f2e3d4c5b6a";
const OTHER = "0b0b0b0b-0d4a-4c1e-9a7b-1f2e3d4c5b6a";

type Holder = {
	onLive(live: boolean): void;
	onEvent(event: { type: string; data: Record<string, unknown> }): void;
};

const fake = vi.hoisted(() => ({
	holders: [] as Holder[],
	released: [] as string[],
	streamRefused: false,
	projects: new Set<string>(),
	user: { id: "me", display_name: "Me" } as { id: string; display_name: string } | null,
	sent: [] as object[],
	authedFetch: vi.fn(),
	cardIndex: { success: true, data: "idx-1" } as { success: boolean; data?: string; error?: string },
}));

vi.mock("../server-project-stream", () => ({
	holdProjectStream: (projectId: string, holder: Holder) => {
		if (fake.streamRefused) return null;
		fake.holders.push(holder);
		return () => {
			fake.released.push(projectId);
		};
	},
	sendOnProjectStream: (_projectId: string, message: object) => {
		fake.sent.push(message);
		return true;
	},
}));

vi.mock("../server-projects", () => ({
	getServerProject: (id: string) => (fake.projects.has(id) ? { id, path: "/mirror" } : undefined),
}));

vi.mock("../server-connection", () => ({
	authedFetch: fake.authedFetch,
	getAuthState: () => ({ user: fake.user }),
}));

vi.mock("../server-board-actions", () => ({
	findServerCard: (taskId: string) => {
		const match = /^server:([^:]+):(.+)$/.exec(taskId);
		return match ? { project: { id: match[1] }, cardId: match[2] } : null;
	},
	serverCardIndexId: async () => fake.cardIndex,
}));

import {
	activityOf,
	joinTeamRoom,
	leaveAllTeamRooms,
	leaveTeamRoom,
	parseLocks,
	parseRoster,
	rejectInTeamRoom,
	releaseCardClaim,
	sendTeamChat,
	setTeamChatObserver,
} from "../server-team-room";

let updates: TeamRoomUpdate[];
const holder = () => fake.holders.at(-1) as Holder;
const emit = (type: string, data: Record<string, unknown>) => holder().onEvent({ type, data });
const ofKind = <K extends TeamRoomUpdate["kind"]>(kind: K) =>
	updates.filter((u): u is Extract<TeamRoomUpdate, { kind: K }> => u.kind === kind);

function join(projectId = PID): void {
	expect(joinTeamRoom(projectId, (u) => updates.push(u))).toBe(true);
}

beforeEach(() => {
	vi.useFakeTimers();
	updates = [];
	fake.holders = [];
	fake.released = [];
	fake.streamRefused = false;
	fake.projects = new Set([PID, OTHER]);
	fake.user = { id: "me", display_name: "Me" };
	fake.sent = [];
	fake.cardIndex = { success: true, data: "idx-1" };
	fake.authedFetch.mockReset();
	fake.authedFetch.mockResolvedValue({ ok: true, data: [{ spec_name: "001-login", claimed_by: "u-ann" }] });
});

afterEach(() => {
	leaveAllTeamRooms();
	setTeamChatObserver(null);
	vi.useRealTimers();
});

describe("the chat AI", () => {
	it("reads every message the window gets, and forgets a room left", () => {
		const observe = vi.fn();
		const forget = vi.fn();
		setTeamChatObserver({ observe, forget });
		join();
		const ok = { id: "m1", author_id: "u-ann", author: "Ann", message: "hi", at: "2026-12-04T10:00:00Z" };
		emit("chat_history", { messages: "not a list" });
		emit("chat_message", ok);
		emit("chat_message", { ...ok, message: "" });
		emit("chat_history", { messages: ["not a message", ok] });
		expect(observe.mock.calls).toEqual([
			[PID, [], true],
			[PID, [{ id: "m1", authorId: "u-ann", author: "Ann", message: "hi", replyTo: "", at: ok.at }], false],
			[PID, [{ id: "m1", authorId: "u-ann", author: "Ann", message: "hi", replyTo: "", at: ok.at }], true],
		]);
		expect(ofKind("chat")).toHaveLength(3);
		leaveTeamRoom(PID);
		expect(forget).toHaveBeenCalledWith(PID);
	});

	it("that fails is told to the joined room only", () => {
		rejectInTeamRoom(PID, "unavailable");
		join();
		rejectInTeamRoom(PID, "unavailable");
		expect(ofKind("rejected")).toEqual([{ kind: "rejected", projectId: PID, reason: "unavailable" }]);
	});
});

describe("joining", () => {
	it("is refused when the project's stream cannot be held", () => {
		fake.streamRefused = true;
		expect(joinTeamRoom(PID, () => undefined)).toBe(false);
		expect(sendTeamChat(PID, "hi", "")).toEqual({ success: false, error: "notJoined" });
	});

	it("again replaces the earlier join, whose stream no longer counts", () => {
		join();
		const first = holder();
		const firstUpdates = updates;
		updates = [];
		join();
		expect(fake.released).toEqual([PID]);
		first.onLive(true);
		first.onEvent({ type: "chat_rejected", data: { reason: "too_fast" } });
		expect(firstUpdates).toHaveLength(1);
		expect(updates).toHaveLength(1);
	});

	it("without a signed-in person shows no me, and every teammate's action", () => {
		fake.user = null;
		join();
		expect(ofKind("state")[0].me).toBeNull();
		emit("spec_released", { spec_name: "001-login", user_id: "me" });
		emit("spec_status_changed", { spec_name: "001-login", run_status: 3 });
		emit("spec_deleted", { user_id: "u-ann" });
		expect(ofKind("activity").map((u) => u.activity)).toEqual([{ type: "released", user: "", card: "001-login" }]);
	});

	it("ends for every room on sign-out, and leaving twice or with no id is harmless", () => {
		join(PID);
		join(OTHER);
		leaveAllTeamRooms();
		expect(fake.released.sort()).toEqual([OTHER, PID].sort());
		leaveTeamRoom(PID);
		leaveTeamRoom(42);
		expect(fake.released).toHaveLength(2);
	});
});

describe("what the server sends", () => {
	it("is a roster only when it is one, capped and cleaned", () => {
		expect(parseRoster({ users: "everyone" })).toBeNull();
		const many = Array.from({ length: 250 }, (_, i) => ({ id: `u${i}`, name: `User ${i}` }));
		expect(parseRoster({ users: ["x", null, ...many] })).toHaveLength(198);
		expect(parseRoster({ users: [{ id: "u1", name: "" }, { id: "", name: "x" }, { id: "x".repeat(65), name: "y" }] })).toEqual([
			{ id: "u1", name: "" },
		]);
		join();
		holder().onLive(true);
		emit("presence", { users: "everyone" });
		expect(ofKind("state").at(-1)?.users).toEqual([]);
	});

	it("gives claims only from a list of rows, capped and named", () => {
		expect(parseLocks(PID, { rows: [] })).toEqual([]);
		const rows = Array.from({ length: 600 }, (_, i) => ({ spec_name: `${i}-card`, claimed_by: "u-ann" }));
		expect(parseLocks(PID, ["x", ...rows])).toHaveLength(500);
		expect(parseLocks(PID, [{ spec_name: "001-a", claimed_by: "u-ann", claimed_by_name: 3 }])).toEqual([
			{ taskId: `server:${PID}:001-a`, cardId: "001-a", userId: "u-ann", userName: "" },
		]);
		expect(parseLocks(PID, [{ spec_name: "a:b\nc", claimed_by: "u-ann" }])).toEqual([]);
	});

	it("is an activity only for a card and a known end of run", () => {
		expect(activityOf({ type: "spec_claimed", data: { user_id: "u-ann" } }, "me")).toBeNull();
		expect(activityOf({ type: "spec_created", data: { spec_name: "001-a", user_id: "u-ann" } }, "me")).toBeNull();
		expect(activityOf({ type: "spec_status_changed", data: { spec_name: "001-a", run_status: "cancelled" } }, null)).toEqual({
			type: "run_finished",
			user: "",
			card: "001-a",
			phase: "",
			status: "cancelled",
		});
	});
});

describe("the claims", () => {
	it("are not read for a project gone, nor kept from a refused or late answer", async () => {
		join();
		fake.projects.delete(PID);
		holder().onLive(true);
		await vi.runAllTimersAsync();
		expect(fake.authedFetch).not.toHaveBeenCalled();

		fake.projects.add(PID);
		fake.authedFetch.mockResolvedValueOnce({ ok: false, error: "down" });
		holder().onLive(true);
		await vi.runAllTimersAsync();
		expect(ofKind("state").at(-1)?.locks).toEqual([]);

		// Two reads in flight: only the later answer is kept.
		let answerFirst: (value: unknown) => void = () => undefined;
		fake.authedFetch.mockImplementationOnce(() => new Promise((resolve) => (answerFirst = resolve)));
		fake.authedFetch.mockResolvedValueOnce({ ok: true, data: [] });
		holder().onLive(true);
		holder().onLive(true);
		await vi.runAllTimersAsync();
		answerFirst({ ok: true, data: [{ spec_name: "001-login", claimed_by: "u-ann" }] });
		await vi.runAllTimersAsync();
		expect(ofKind("state").at(-1)?.locks).toEqual([]);
	});

	it("are read again after a claim is released from a joined window, and a pending read stops on leave", async () => {
		join();
		expect(await releaseCardClaim(`server:${PID}:001-login`)).toEqual({ success: true });
		expect(fake.authedFetch).toHaveBeenLastCalledWith(`/projects/${PID}/specs/idx-1/release`, "POST");
		await vi.runAllTimersAsync();
		expect(fake.authedFetch).toHaveBeenLastCalledWith(`/projects/${PID}/specs`, "GET");

		emit("spec_claimed", { spec_name: "001-login", user_id: "u-ann" });
		leaveTeamRoom(PID);
		const calls = fake.authedFetch.mock.calls.length;
		await vi.runAllTimersAsync();
		expect(fake.authedFetch.mock.calls.length).toBe(calls);

		expect(await releaseCardClaim(`server:${OTHER}:001-login`)).toEqual({ success: true });
		await vi.runAllTimersAsync();
		expect(fake.authedFetch.mock.calls.length).toBe(calls + 1);
	});

	it("cannot be released for a card the server does not index", async () => {
		fake.cardIndex = { success: false, error: "notFound" };
		expect(await releaseCardClaim(`server:${PID}:001-login`)).toEqual({ success: false, error: "notFound" });
		fake.cardIndex = { success: true };
		expect(await releaseCardClaim(`server:${PID}:001-login`)).toEqual({ success: false, error: undefined });
		expect(fake.authedFetch).not.toHaveBeenCalled();
	});
});

it("a chat reply to an id too long to be one goes out as a plain message", () => {
	join();
	expect(sendTeamChat(PID, "hi", "x".repeat(65))).toEqual({ success: true });
	expect(sendTeamChat(PID, "hi", 12)).toEqual({ success: true });
	expect(fake.sent).toEqual([
		{ type: "chat_message", message: "hi" },
		{ type: "chat_message", message: "hi" },
	]);
});
