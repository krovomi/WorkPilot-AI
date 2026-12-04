/**
 * Visual-to-Code history channels: each one answers the history module's
 * value as `{ success, data }`, or its error, never a throw across the bridge.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => {
	const fn = (name: string) => vi.fn((...args: unknown[]): unknown => ({ [name]: args }));
	return {
		handlers: new Map<string, Handler>(),
		history: {
			appendVersion: fn("appendVersion"),
			deleteHistory: fn("deleteHistory"),
			deleteVersion: fn("deleteVersion"),
			getVersion: fn("getVersion"),
			labelVersion: fn("labelVersion"),
			listVersions: fn("listVersions"),
		},
	};
});
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../visual-to-code-history", () => h.history);

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerVisualToCodeHistoryHandlers } from "../visual-to-code-history-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
const channels: [string, unknown[], keyof typeof h.history][] = [
	[C.VISUAL_TO_CODE_HISTORY_LIST, ["arch-1"], "listVersions"],
	[C.VISUAL_TO_CODE_HISTORY_GET, ["arch-1", "v2"], "getVersion"],
	[C.VISUAL_TO_CODE_HISTORY_APPEND, ["arch-1", { nodes: [] }], "appendVersion"],
	[C.VISUAL_TO_CODE_HISTORY_LABEL, ["arch-1", "v2", "release"], "labelVersion"],
	[C.VISUAL_TO_CODE_HISTORY_DELETE_VERSION, ["arch-1", "v2"], "deleteVersion"],
];

beforeEach(() => {
	h.handlers.clear();
	registerVisualToCodeHistoryHandlers();
});

describe("visual-to-code history channels", () => {
	it("answer the history module's value", async () => {
		for (const [channel, args, name] of channels) {
			await expect(call(channel, ...args)).resolves.toEqual({ success: true, data: { [name]: args } });
		}
		await expect(call(C.VISUAL_TO_CODE_HISTORY_DELETE_ALL, "arch-1")).resolves.toEqual({ success: true });
		expect(h.history.deleteHistory).toHaveBeenCalledWith("arch-1");
	});

	it("answer the module's error instead of throwing", async () => {
		const all: [string, unknown[], keyof typeof h.history][] = [
			...channels,
			[C.VISUAL_TO_CODE_HISTORY_DELETE_ALL, ["arch-1"], "deleteHistory"],
		];
		for (const [channel, args, name] of all) {
			h.history[name].mockImplementationOnce(() => {
				throw new Error(`${name} failed`);
			});
			await expect(call(channel, ...args)).resolves.toEqual({ success: false, error: `${name} failed` });
			h.history[name].mockImplementationOnce(() => {
				throw "odd";
			});
			await expect(call(channel, ...args)).resolves.toEqual({ success: false, error: "Unknown error" });
		}
	});
});
