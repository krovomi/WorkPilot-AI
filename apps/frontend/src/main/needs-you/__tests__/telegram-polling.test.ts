// @vitest-environment node
/**
 * The Telegram poll itself: it asks for the presses after the last one it
 * read, handles each, waits longer after each failure (5 s, then 10 s), does
 * not start twice for the same target, and drops an answer that arrives
 * after it was stopped. Telegram is a stand-in `fetch`.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { ApprovalStore } from "../approvals";
import { telegramCall } from "../channels";
import { TelegramApprovalPoller } from "../telegram-poller";

const target = { botToken: "123456789:AAAbbbCCCdddEEEfffGGGhhhIIIjjj", chatId: "42" };

type Answer = { resolve: (r: Response) => void; reject: (e: unknown) => void };

function telegram() {
	const polls: Array<{ offset: number } & Answer> = [];
	const other: string[] = [];
	const fetch = vi.fn((url: string, init: RequestInit) => {
		const method = url.split("/").pop() as string;
		if (method !== "getUpdates") {
			other.push(method);
			return Promise.resolve(Response.json({ ok: true }));
		}
		return new Promise<Response>((resolve, reject) => {
			polls.push({ offset: JSON.parse(String(init.body)).offset, resolve, reject });
		});
	});
	return { fetch, polls, other };
}

/** Lets the poll's promises settle without moving the clock. */
async function settle(): Promise<void> {
	for (let i = 0; i < 20; i++) await vi.advanceTimersByTimeAsync(0);
}

afterEach(() => {
	vi.useRealTimers();
});

describe("TelegramApprovalPoller's poll", () => {
	it("reads the presses in order, and waits longer after each failure", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const { fetch, polls, other } = telegram();
		const approvals = new ApprovalStore();
		const approve = vi.fn(async () => "approved" as const);
		const log = vi.fn();
		const poller = new TelegramApprovalPoller({ approvals, approve, reply: (k) => k, fetch, log });
		const token = approvals.issue("t1", "approve_plan");

		poller.configure(target);
		poller.configure({ ...target });
		await settle();
		expect(polls).toHaveLength(1);
		expect(polls[0].offset).toBe(0);

		polls[0].resolve(
			Response.json({
				ok: true,
				result: [
					{
						update_id: 10,
						callback_query: {
							id: "cb",
							from: { id: 42 },
							data: `approve:${token}`,
							message: { chat: { id: 42 } },
						},
					},
					{ update_id: 11 },
				],
			}),
		);
		await settle();
		expect(approve).toHaveBeenCalledWith("t1");
		expect(other).toEqual(["answerCallbackQuery"]);
		expect(polls[1].offset).toBe(12);

		polls[1].resolve(Response.json({ ok: false }));
		await settle();
		expect(log).toHaveBeenCalledWith("[NeedsYou] Telegram polling failed", new Error("getUpdates failed"));
		await vi.advanceTimersByTimeAsync(4_999);
		expect(polls).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(1);
		await settle();
		expect(polls).toHaveLength(3);

		polls[2].reject(new TypeError("fetch failed"));
		await settle();
		await vi.advanceTimersByTimeAsync(9_999);
		expect(polls).toHaveLength(3);
		await vi.advanceTimersByTimeAsync(1);
		await settle();
		expect(polls).toHaveLength(4);

		// An answer that comes back once stopped is dropped.
		poller.stop();
		polls[3].resolve(Response.json({ ok: true, result: [{ update_id: 99 }] }));
		await settle();
		expect(polls).toHaveLength(4);
	});

	it("drops a failure that comes back once stopped, without waiting", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const { fetch, polls } = telegram();
		const log = vi.fn();
		const poller = new TelegramApprovalPoller({
			approvals: new ApprovalStore(),
			approve: vi.fn(),
			reply: (k) => k,
			fetch,
			log,
		});
		poller.configure(target);
		await settle();
		poller.stop();
		polls[0].reject(new TypeError("fetch failed"));
		await settle();
		expect(log).not.toHaveBeenCalled();
		expect(polls).toHaveLength(1);
	});
});

describe("telegramCall", () => {
	it("answers not ok when Telegram's answer is not JSON", async () => {
		const fetch = vi.fn(async () => new Response("<html>bad gateway</html>", { status: 502 }));
		await expect(telegramCall(target, "getMe", {}, fetch)).resolves.toEqual({ ok: false });
	});
});

describe("ApprovalStore", () => {
	it("drops the oldest token past 200 pending", () => {
		const approvals = new ApprovalStore();
		const first = approvals.issue("task-0", "approve_plan");
		const second = approvals.issue("task-1", "approve_plan");
		for (let i = 2; i <= 200; i++) approvals.issue(`task-${i}`, "approve_plan");
		expect(approvals.consume(first)).toBeNull();
		expect(approvals.consume(second)?.taskId).toBe("task-1");
	});
});
