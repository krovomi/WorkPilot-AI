/**
 * @vitest-environment node
 *
 * Live Companion IPC (live-companion-handlers.ts): the renderer's ids, project
 * folder and config are checked before the service sees them, a service
 * failure is answered rather than thrown, and the service's events reach the
 * window until the cleanup.
 */

import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";

const service = vi.hoisted(() => ({ value: null as unknown }));

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
vi.mock("../../live-companion-service", () => ({
	get liveCompanionService() {
		return service.value;
	},
}));
vi.mock("../utils", () => ({ safeSendToRenderer: vi.fn() }));

import { ipcMain } from "electron";
import { IPC_CHANNELS } from "../../../shared/constants";
import { registerLiveCompanionHandlers } from "../live-companion-handlers";
import { safeSendToRenderer } from "../utils";

class FakeService extends EventEmitter {
	start = vi.fn(async (_dir: string) => true);
	stop = vi.fn();
	getState = vi.fn(() => ({ status: "watching", last_error: null as { message: string } | null }));
	getSuggestions = vi.fn((_dir?: string) => [] as unknown[]);
	dismissSuggestion = vi.fn((_id: string) => true);
	applySuggestion = vi.fn((_id: string) => true);
	getTakeovers = vi.fn((_dir?: string) => [] as unknown[]);
	acceptTakeover = vi.fn((_id: string) => true);
	declineTakeover = vi.fn((_id: string) => false);
	getConfig = vi.fn(() => ({ enabled: true }));
	updateConfig = vi.fn((updates: Record<string, unknown>) => ({ enabled: true, ...updates }));
}

type Handler = (event: unknown, ...args: unknown[]) => Promise<Record<string, unknown>>;

function handler(channel: string): Handler {
	const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel);
	if (!call) throw new Error(`no handler for ${channel}`);
	return call[1] as Handler;
}

function boom(): never {
	throw new Error("service down");
}

let fake: FakeService;
let cleanup: () => void;

beforeEach(() => {
	fake = new FakeService();
	service.value = fake;
	vi.mocked(ipcMain.handle).mockClear();
	vi.mocked(safeSendToRenderer).mockClear();
	cleanup = registerLiveCompanionHandlers(() => null);
});

describe("lifecycle", () => {
	it("starts on a project folder only, and says why a start failed", async () => {
		const start = handler(IPC_CHANNELS.LIVE_COMPANION_START);
		expect(await start({}, "")).toEqual({ success: false, error: "invalid project" });
		expect(await start({}, "/p")).toEqual({ success: true });
		fake.start.mockResolvedValueOnce(false);
		fake.getState.mockReturnValueOnce({ status: "error", last_error: { message: "no watcher" } });
		expect(await start({}, "/p")).toEqual({ success: false, error: "no watcher" });
		fake.start.mockRejectedValueOnce(new Error("EMFILE"));
		expect(await start({}, "/p")).toEqual({ success: false, error: "EMFILE" });
	});

	it("stops, and reads its state", async () => {
		expect(await handler(IPC_CHANNELS.LIVE_COMPANION_STOP)({})).toEqual({ success: true });
		fake.stop.mockImplementationOnce(boom);
		expect(await handler(IPC_CHANNELS.LIVE_COMPANION_STOP)({})).toEqual({ success: false, error: "service down" });
		expect((await handler(IPC_CHANNELS.LIVE_COMPANION_GET_STATE)({})).data).toMatchObject({ status: "watching" });
	});
});

describe("suggestions and takeovers", () => {
	it("lists them for a folder, or for every one when none is named", async () => {
		await handler(IPC_CHANNELS.LIVE_COMPANION_GET_SUGGESTIONS)({}, "/p");
		await handler(IPC_CHANNELS.LIVE_COMPANION_GET_SUGGESTIONS)({}, 7);
		expect(fake.getSuggestions.mock.calls).toEqual([["/p"], [undefined]]);
		await handler(IPC_CHANNELS.LIVE_COMPANION_GET_TAKEOVERS)({}, "");
		expect(fake.getTakeovers).toHaveBeenCalledWith(undefined);
		fake.getSuggestions.mockImplementationOnce(boom);
		fake.getTakeovers.mockImplementationOnce(boom);
		expect((await handler(IPC_CHANNELS.LIVE_COMPANION_GET_SUGGESTIONS)({})).success).toBe(false);
		expect((await handler(IPC_CHANNELS.LIVE_COMPANION_GET_TAKEOVERS)({})).success).toBe(false);
	});

	it.each([
		[IPC_CHANNELS.LIVE_COMPANION_DISMISS_SUGGESTION, "dismissSuggestion"],
		[IPC_CHANNELS.LIVE_COMPANION_APPLY_SUGGESTION, "applySuggestion"],
		[IPC_CHANNELS.LIVE_COMPANION_ACCEPT_TAKEOVER, "acceptTakeover"],
		[IPC_CHANNELS.LIVE_COMPANION_DECLINE_TAKEOVER, "declineTakeover"],
	] as const)("%s acts on an id main made, never on another value", async (channel, method) => {
		const act = handler(channel);
		expect(await act({}, "../x")).toEqual({ success: false, error: "invalid id" });
		expect(await act({}, 3)).toEqual({ success: false, error: "invalid id" });
		expect(fake[method]).not.toHaveBeenCalled();
		const answer = await act({}, "sug_1");
		expect(answer).toEqual({ success: fake[method].mock.results[0].value });
		expect(fake[method]).toHaveBeenCalledWith("sug_1");
		fake[method].mockImplementationOnce(boom);
		expect(await act({}, "sug_1")).toEqual({ success: false, error: "service down" });
	});
});

describe("config", () => {
	it("reads it and updates it from an object only", async () => {
		expect(await handler(IPC_CHANNELS.LIVE_COMPANION_GET_CONFIG)({})).toEqual({ success: true, data: { enabled: true } });
		const update = handler(IPC_CHANNELS.LIVE_COMPANION_UPDATE_CONFIG);
		for (const bad of [null, "x", [1]]) {
			expect(await update({}, bad)).toEqual({ success: false, error: "invalid config" });
		}
		expect(await update({}, { enabled: false })).toEqual({ success: true, data: { enabled: false } });
		fake.updateConfig.mockImplementationOnce(boom);
		expect(await update({}, {})).toEqual({ success: false, error: "service down" });
	});
});

describe("events", () => {
	it("forwards each service event to the window until the cleanup", () => {
		fake.emit("state-changed", { status: "idle" });
		fake.emit("suggestion", { id: "s" });
		fake.emit("takeover-proposal", { id: "t" });
		fake.emit("file-change", { path: "a.ts" });
		expect(vi.mocked(safeSendToRenderer).mock.calls.map((call) => call[1])).toEqual([
			IPC_CHANNELS.LIVE_COMPANION_STATE_CHANGED,
			IPC_CHANNELS.LIVE_COMPANION_SUGGESTION,
			IPC_CHANNELS.LIVE_COMPANION_TAKEOVER_PROPOSAL,
			IPC_CHANNELS.LIVE_COMPANION_FILE_CHANGE,
		]);
		cleanup();
		fake.emit("suggestion", { id: "late" });
		expect(safeSendToRenderer).toHaveBeenCalledTimes(4);
		expect(fake.listenerCount("file-change")).toBe(0);
	});
});
