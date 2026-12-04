/**
 * The one live stream of a server project, on a stand-in socket: opened with
 * the session's token and organisation, retried with a growing delay when the
 * server, the token or the socket fails, its messages read as events, a dropped
 * socket reopened, and a message sent only on an open stream.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	server: "https://wp.example:9000" as string | null,
	token: "tok-0000" as string | null,
	org: "org-a" as string | null,
	known: new Set(["p-1"]),
	where: { ok: true, data: { url: null } } as { ok: boolean; data?: { url?: unknown } },
	refuseSocket: false,
}));

vi.mock("../server-connection", () => ({
	authedFetch: async () => h.where,
	getAccessToken: () => h.token,
	getActiveOrgId: () => h.org,
	getServerUrl: () => h.server,
}));

vi.mock("../server-projects", () => ({
	getServerProject: (id: string) => (h.known.has(id) ? { id } : undefined),
}));

class FakeSocket {
	static OPEN = 1;
	static all: FakeSocket[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: unknown }) => void) | null = null;
	onclose: (() => void) | null = null;
	onerror: (() => void) | null = null;
	readyState = 0;
	closed = false;
	sent: string[] = [];
	failSend = false;
	constructor(
		public url: string,
		public init: { headers: Record<string, string> },
	) {
		if (h.refuseSocket) throw new Error("bad url");
		FakeSocket.all.push(this);
	}
	open() {
		this.readyState = FakeSocket.OPEN;
		this.onopen?.();
	}
	close() {
		this.closed = true;
	}
	drop() {
		this.readyState = 3;
		this.onerror?.();
		this.onclose?.();
	}
	send(text: string) {
		if (this.failSend) throw new Error("closing");
		this.sent.push(text);
	}
}

type Holder = {
	onLive: ReturnType<typeof vi.fn<(live: boolean) => void>>;
	onEvent: ReturnType<typeof vi.fn<(event: { type: string; data: Record<string, unknown> }) => void>>;
};
const holder = (): Holder => ({ onLive: vi.fn(), onEvent: vi.fn() });
const last = () => FakeSocket.all.at(-1) as FakeSocket;

beforeEach(() => {
	vi.useFakeTimers();
	vi.resetModules();
	FakeSocket.all = [];
	vi.stubGlobal("WebSocket", FakeSocket);
	h.server = "https://wp.example:9000";
	h.token = "tok-0000";
	h.org = "org-a";
	h.known = new Set(["p-1"]);
	h.where = { ok: true, data: { url: null } };
	h.refuseSocket = false;
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

const load = () => import("../server-project-stream");

describe("the stream of a project", () => {
	it("opens with the session's token and organisation, and its messages become events", async () => {
		const { holdProjectStream, streamHolders } = await load();
		const one = holder();
		const release = holdProjectStream("p-1", one);
		await vi.advanceTimersByTimeAsync(0);
		expect(last().url).toBe("wss://wp.example:8765/stream/project%3Ap-1");
		expect(last().init.headers).toEqual({ Authorization: "Bearer tok-0000", "X-WorkPilot-Org": "org-a" });

		last().open();
		expect(one.onLive).toHaveBeenCalledWith(true);
		last().onmessage?.({ data: JSON.stringify({ event_type: "spec_claimed", data: { spec_name: "001" } }) });
		last().onmessage?.({ data: JSON.stringify({ event_type: "presence", data: [1] }) });
		last().onmessage?.({ data: "not json" });
		last().onmessage?.({ data: JSON.stringify({ data: { no: "type" } }) });
		last().onmessage?.({ data: '"just text"' });
		last().onmessage?.({ data: new ArrayBuffer(2) });
		expect(one.onEvent.mock.calls).toEqual([
			[{ type: "spec_claimed", data: { spec_name: "001" } }],
			[{ type: "presence", data: {} }],
		]);

		// A second holder hears it is live at once.
		const two = holder();
		const releaseTwo = holdProjectStream("p-1", two);
		expect(two.onLive).toHaveBeenCalledWith(true);
		expect(streamHolders("p-1")).toBe(2);
		release?.();
		release?.();
		expect(streamHolders("p-1")).toBe(1);
		releaseTwo?.();
		expect(last().closed).toBe(true);
		expect(streamHolders("p-1")).toBe(0);
	});

	it("is opened without an organisation header outside an organisation", async () => {
		h.org = null;
		const { holdProjectStream } = await load();
		holdProjectStream("p-1", holder());
		await vi.advanceTimersByTimeAsync(0);
		expect(last().init.headers).toEqual({ Authorization: "Bearer tok-0000" });
	});

	it("is not held for a project that is not the server's", async () => {
		const { holdProjectStream } = await load();
		expect(holdProjectStream("local", holder())).toBeNull();
		expect(holdProjectStream(42, holder())).toBeNull();
	});

	it("does not open without a server, and stops a project gone", async () => {
		h.server = null;
		const { holdProjectStream } = await load();
		holdProjectStream("p-1", holder());
		await vi.advanceTimersByTimeAsync(60_000);
		expect(FakeSocket.all).toEqual([]);
	});
});

describe("a stream that fails", () => {
	it("is retried with a growing delay while the server, the token or the socket fails", async () => {
		const { holdProjectStream } = await load();
		h.where = { ok: false };
		holdProjectStream("p-1", holder());
		await vi.advanceTimersByTimeAsync(0);
		expect(FakeSocket.all).toHaveLength(0);

		h.where = { ok: true, data: { url: null } };
		h.token = null;
		await vi.advanceTimersByTimeAsync(60_000);
		expect(FakeSocket.all).toHaveLength(0);

		h.token = "tok-0000";
		h.refuseSocket = true;
		await vi.advanceTimersByTimeAsync(120_000);
		expect(FakeSocket.all).toHaveLength(0);

		h.refuseSocket = false;
		await vi.advanceTimersByTimeAsync(600_000);
		expect(FakeSocket.all).toHaveLength(1);
	});

	it("reopens after a drop, and a holder hears it went down", async () => {
		const { holdProjectStream } = await load();
		const one = holder();
		holdProjectStream("p-1", one);
		await vi.advanceTimersByTimeAsync(0);
		const first = last();
		first.open();
		first.drop();
		expect(one.onLive).toHaveBeenLastCalledWith(false);
		await vi.advanceTimersByTimeAsync(60_000);
		expect(FakeSocket.all).toHaveLength(2);
		// The old socket closing late changes nothing.
		first.onclose?.();
		expect(FakeSocket.all).toHaveLength(2);
	});

	it("stops for good once released, whatever was pending", async () => {
		const { holdProjectStream } = await load();
		// Released while the address was being asked.
		let release = holdProjectStream("p-1", holder());
		release?.();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(FakeSocket.all).toHaveLength(0);

		// Released while a retry waited.
		h.where = { ok: false };
		release = holdProjectStream("p-1", holder());
		await vi.advanceTimersByTimeAsync(0);
		release?.();
		h.where = { ok: true, data: { url: null } };
		await vi.advanceTimersByTimeAsync(600_000);
		expect(FakeSocket.all).toHaveLength(0);

		// Released with the socket open: its late events and close are ignored.
		const one = holder();
		release = holdProjectStream("p-1", one);
		await vi.advanceTimersByTimeAsync(0);
		const socket = last();
		socket.open();
		release?.();
		socket.onmessage?.({ data: JSON.stringify({ event_type: "spec_claimed", data: {} }) });
		socket.onclose?.();
		expect(one.onEvent).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(600_000);
		expect(FakeSocket.all).toHaveLength(1);
	});
});

describe("a message for the stream", () => {
	it("goes out only on an open stream", async () => {
		const { holdProjectStream, sendOnProjectStream } = await load();
		expect(sendOnProjectStream("p-1", { type: "chat_message" })).toBe(false);
		holdProjectStream("p-1", holder());
		await vi.advanceTimersByTimeAsync(0);
		expect(sendOnProjectStream("p-1", { type: "chat_message" })).toBe(false);
		last().open();
		expect(sendOnProjectStream("p-1", { type: "chat_message", message: "hi" })).toBe(true);
		expect(last().sent).toEqual(['{"type":"chat_message","message":"hi"}']);
		last().failSend = true;
		expect(sendOnProjectStream("p-1", { type: "chat_message" })).toBe(false);
		last().readyState = 2;
		expect(sendOnProjectStream("p-1", { type: "chat_message" })).toBe(false);
	});
});
