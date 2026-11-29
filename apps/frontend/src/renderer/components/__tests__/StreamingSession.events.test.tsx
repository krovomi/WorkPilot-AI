/**
 * The live coding session, fed event by event over its WebSocket: what each
 * event type shows, the files tab, the event detail, the controls sent back,
 * the recording, the share fallbacks and the reconnection after five retries.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../shared/i18n";
import { StreamingSession } from "../streaming/StreamingSession";

class FakeSocket {
	static readonly CONNECTING = 0;
	static readonly OPEN = 1;
	static readonly instances: FakeSocket[] = [];
	readyState = FakeSocket.CONNECTING;
	sent: unknown[] = [];
	onopen: (() => void) | null = null;
	onmessage: ((event: { data: string }) => void) | null = null;
	onerror: (() => void) | null = null;
	onclose: (() => void) | null = null;
	constructor(readonly url: string) {
		FakeSocket.instances.push(this);
	}
	send(data: string) {
		this.sent.push(JSON.parse(data));
	}
	close() {
		this.readyState = 3;
		this.onclose?.();
	}
	open() {
		this.readyState = FakeSocket.OPEN;
		this.onopen?.();
	}
	emit(event: Record<string, unknown>) {
		this.onmessage?.({ data: JSON.stringify({ timestamp: 1_764_400_000 + FakeSocket.tick++, data: {}, ...event }) });
	}
	static tick = 0;
}

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

async function connected(props: Partial<React.ComponentProps<typeof StreamingSession>> = {}) {
	const onClose = vi.fn();
	const view = render(<StreamingSession sessionId="s1" projectPath="/work/shop" onClose={onClose} {...props} />);
	await act(async () => vi.advanceTimersByTime(600));
	const socket = FakeSocket.instances.at(-1) as FakeSocket;
	act(() => socket.open());
	return { ...view, socket, onClose };
}

function emit(socket: FakeSocket, event: Record<string, unknown>) {
	act(() => socket.emit(event));
}

beforeEach(async () => {
	FakeSocket.instances.length = 0;
	vi.stubGlobal("WebSocket", FakeSocket);
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	await i18n.changeLanguage("en");
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

describe("events", () => {
	it("follows the session start and its confirmation", async () => {
		const { socket } = await connected();
		expect(socket.url).toBe("ws://localhost:8765/stream/s1");
		expect(socket.sent[0]).toEqual({ type: "init_session", session_id: "s1" });
		emit(socket, { event_type: "session_start" });
		expect(screen.getByText(tr("streaming:status.sessionStarted"))).toBeInTheDocument();
		emit(socket, { event_type: "session_confirmed" });
		expect(screen.getByText(tr("streaming:status.sessionConfirmed"))).toBeInTheDocument();
	});

	it("shows file changes, created and deleted files, keeping the last content", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const { socket } = await connected();
		emit(socket, { event_type: "file_create", data: { file_path: "a.ts", content: "const a = 1;" } });
		emit(socket, { event_type: "file_update", data: { file_path: "a.ts" } });
		emit(socket, { event_type: "file_delete", data: { file_path: "b.ts" } });
		emit(socket, { event_type: "code_change", data: { content: "loose" } });
		expect(screen.getByText("loose")).toBeInTheDocument();
		expect(screen.getByText(tr("streaming:stats.files", { count: 2 }))).toBeInTheDocument();

		await user.click(screen.getByRole("tab", { name: /2\)$/ }));
		expect(screen.getByText("delete")).toBeInTheDocument();
		expect(screen.getByText("update")).toBeInTheDocument();
		await user.click(screen.getByTitle("a.ts"));
		expect(screen.getByText("const a = 1;")).toBeInTheDocument();
		// A file without content keeps what the code view showed.
		await user.click(screen.getByTitle("b.ts"));
		expect(screen.getByText("const a = 1;")).toBeInTheDocument();
	});

	it.each([
		["en", "Running a command…", "Terminal output"],
		["fr", "Commande en cours…", "Sortie du terminal"],
	])("names commands and their output in %s", async (lng, running, output) => {
		await i18n.changeLanguage(lng);
		const { socket } = await connected();
		emit(socket, { event_type: "command_run", data: {} });
		expect(screen.getByText(`⚡ ${running}`)).toBeInTheDocument();
		emit(socket, { event_type: "command", data: { command: "pnpm test" } });
		expect(screen.getByText("⚡ pnpm test")).toBeInTheDocument();
		emit(socket, { event_type: "command_output", data: { output: "3 passed" } });
		expect(screen.getByText(output)).toBeInTheDocument();
		expect(screen.getByText("3 passed")).toBeInTheDocument();
		emit(socket, { event_type: "command_output", data: {} });
		expect(screen.getByText("3 passed")).toBeInTheDocument();
	});

	it("counts test runs and ignores test results", async () => {
		const { socket } = await connected();
		emit(socket, { event_type: "test_run" });
		emit(socket, { event_type: "test_run" });
		emit(socket, { event_type: "test_result" });
		emit(socket, { event_type: "something_new" });
		expect(screen.getByText(tr("streaming:stats.tests")).nextSibling).toHaveTextContent("2");
	});

	it("shows the tool in use, the thinking and the response", async () => {
		const { socket } = await connected();
		emit(socket, { event_type: "tool_use", data: { tool_name: "Read", tool_input: "src/a.ts" } });
		expect(screen.getByText("🔧 Read: src/a.ts")).toBeInTheDocument();
		emit(socket, { event_type: "tool_use", data: { tool_name: "Bash" } });
		expect(screen.getByText("🔧 Bash")).toBeInTheDocument();
		emit(socket, { event_type: "agent_thinking", data: {} });
		expect(screen.getByText(tr("streaming:status.thinking", { thought: "..." }))).toBeInTheDocument();
		emit(socket, { event_type: "agent_thinking", data: { thinking: "Planning the route" } });
		expect(screen.getByText("Planning the route")).toBeInTheDocument();
		emit(socket, { event_type: "agent_response" });
		expect(screen.getByText(tr("streaming:status.responding"))).toBeInTheDocument();
	});

	it("follows the progress and the pause state", async () => {
		const { socket } = await connected();
		emit(socket, { event_type: "progress_update", data: { progress: 40, status: "Halfway", is_paused: true } });
		expect(screen.getByText("Halfway")).toBeInTheDocument();
		expect(screen.getByTitle(tr("streaming:controls.resume"))).toBeInTheDocument();
		emit(socket, { event_type: "progress_update", data: { progress: 50, status: "On" } });
		expect(screen.getByTitle(tr("streaming:controls.resume"))).toBeInTheDocument();
	});

	it("shows chat messages from the agent and the person", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const { socket } = await connected();
		emit(socket, { event_type: "chat_message", data: { author: "Claude", message: "On it", author_type: "agent" } });
		emit(socket, { event_type: "chat_message", data: { author: "Leub", message: "Thanks", author_type: "user" } });
		await user.click(screen.getByRole("tab", { name: tr("streaming:tabs.chat") }));
		expect(screen.getByText("On it").parentElement).toHaveClass("bg-primary/10");
		expect(screen.getByText("Thanks").parentElement).toHaveClass("bg-muted");
	});

	it("shows the detail of an event picked in the feed", async () => {
		const { socket } = await connected();
		emit(socket, { event_type: "tool_use", data: { tool_name: "Grep" } });
		fireEvent.click(screen.getByText(/"tool_name":"Grep"/));
		expect(screen.getByText(tr("streaming:selectedBadge"))).toBeInTheDocument();
		expect(screen.getByText(/Event Type: tool_use/)).toBeInTheDocument();
	});

	it("ignores a message that is not JSON", async () => {
		const { socket } = await connected();
		act(() => socket.onmessage?.({ data: "not json" }));
		expect(console.error).toHaveBeenCalled();
	});
});

describe("controls", () => {
	it("sends chat messages with Enter or the button, not empty ones", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		const { socket } = await connected();
		await user.click(screen.getByRole("tab", { name: tr("streaming:tabs.chat") }));
		const box = screen.getByPlaceholderText(tr("streaming:chat.placeholder"));
		fireEvent.keyDown(box, { key: "Enter" });
		expect(socket.sent).toHaveLength(1);
		fireEvent.change(box, { target: { value: "Use zod" } });
		fireEvent.keyDown(box, { key: "a" });
		fireEvent.keyDown(box, { key: "Enter" });
		expect(socket.sent.at(-1)).toEqual({ type: "chat_message", message: "Use zod", session_id: "s1" });
		expect(box).toHaveValue("");
	});

	it("pauses and stops the session, then closes", async () => {
		const { socket, onClose } = await connected();
		fireEvent.click(screen.getByTitle(tr("streaming:controls.pause")));
		expect(socket.sent.at(-1)).toEqual({ type: "control", action: "toggle_pause", session_id: "s1" });
		fireEvent.click(screen.getByRole("button", { name: tr("streaming:header.stopSession") }));
		expect(socket.sent.at(-1)).toEqual({ type: "control", action: "stop", session_id: "s1" });
		await act(async () => vi.advanceTimersByTime(1_100));
		expect(onClose).toHaveBeenCalled();
	});

	it("sends nothing before the socket exists", async () => {
		const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
		render(<StreamingSession sessionId="s1" projectPath="/p" />);
		await user.click(screen.getByRole("tab", { name: tr("streaming:tabs.chat") }));
		fireEvent.click(screen.getByRole("button", { name: tr("streaming:header.stopSession") }));
		fireEvent.change(screen.getByPlaceholderText(tr("streaming:chat.placeholder")), { target: { value: "hi" } });
		fireEvent.click(screen.getByRole("button", { name: tr("streaming:chat.send") }));
		expect(FakeSocket.instances).toHaveLength(0);
	});

	it("counts the session duration", async () => {
		await connected();
		await act(async () => vi.advanceTimersByTime(65_000));
		expect(screen.getByText("1:05")).toBeInTheDocument();
	});
});

describe("recording and sharing", () => {
	let createObjectURL: ReturnType<typeof vi.fn>;
	let click: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		createObjectURL = vi.fn(() => "blob:rec");
		Object.assign(URL, { createObjectURL, revokeObjectURL: vi.fn() });
		click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);
	});

	it("downloads the recording of the session", async () => {
		await connected();
		fireEvent.click(screen.getByRole("button", { name: tr("streaming:header.saveRecording") }));
		expect(createObjectURL).toHaveBeenCalled();
		expect(click).toHaveBeenCalled();
	});

	it("shares with the system share sheet when there is one", async () => {
		const share = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "share", { value: share, configurable: true });
		await connected();
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: tr("streaming:header.share") }));
		});
		expect(share).toHaveBeenCalledWith(expect.objectContaining({ title: expect.stringContaining("s1") }));
		Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
	});

	it("copies the session without a share sheet, and downloads it when that fails", async () => {
		Object.defineProperty(navigator, "share", { value: undefined, configurable: true });
		const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("denied"));
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		await connected();
		const share = screen.getByRole("button", { name: tr("streaming:header.share") });
		await act(async () => {
			fireEvent.click(share);
		});
		expect(writeText).toHaveBeenCalledWith(expect.stringContaining('"session_id": "s1"'));
		expect(click).not.toHaveBeenCalled();
		await act(async () => {
			fireEvent.click(share);
		});
		expect(click).toHaveBeenCalled();
	});
});

describe("connection", () => {
	it("retries five times, then offers to reconnect", async () => {
		const { socket } = await connected();
		expect(screen.getByText(tr("streaming:status.live"))).toBeInTheDocument();
		act(() => socket.onerror?.());
		expect(screen.getByText(tr("streaming:status.offline"))).toBeInTheDocument();
		for (let attempt = 0; attempt < 6; attempt++) {
			act(() => (FakeSocket.instances.at(-1) as FakeSocket).close());
			await act(async () => vi.advanceTimersByTime(3_100));
		}
		expect(FakeSocket.instances).toHaveLength(6);
		const reconnect = screen.getByRole("button", { name: tr("streaming:status.reconnect") });
		fireEvent.click(reconnect);
		expect(FakeSocket.instances).toHaveLength(7);
		expect(screen.getByText(tr("streaming:status.connecting"))).toBeInTheDocument();
	});

	it("gives up a connection attempt that hangs", async () => {
		render(<StreamingSession sessionId="s1" projectPath="/p" />);
		await act(async () => vi.advanceTimersByTime(600));
		const socket = FakeSocket.instances[0];
		const close = vi.spyOn(socket, "close");
		await act(async () => vi.advanceTimersByTime(5_100));
		expect(close).toHaveBeenCalled();
	});

	it("closes its socket and ignores late events once unmounted", async () => {
		const { socket, unmount } = await connected();
		const close = vi.spyOn(socket, "close");
		unmount();
		expect(close).toHaveBeenCalled();
		expect(() => {
			socket.onopen?.();
			socket.onmessage?.({ data: "{}" });
			socket.onerror?.();
			socket.onclose?.();
		}).not.toThrow();
	});
});
