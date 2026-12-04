/**
 * App update channels: each one answers the updater's value, or its error
 * (a message of its own when the error is not an Error); the version
 * channel lets its error through.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	updater: {
		checkForUpdates: vi.fn(async (): Promise<unknown> => ({ version: "2.0.0" })),
		downloadStableVersion: vi.fn(async () => undefined),
		downloadUpdate: vi.fn(async () => undefined),
		getCurrentVersion: vi.fn(() => "1.6.1"),
		getDownloadedUpdateInfo: vi.fn((): unknown => null),
		quitAndInstall: vi.fn(() => true),
	},
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../app-updater", () => h.updater);
vi.mock("../../../shared/utils/debug-logger", () => ({ debugLog: vi.fn() }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerAppUpdateHandlers } from "../app-update-handlers";

const C = IPC_CHANNELS;
const call = (channel: string) => h.handlers.get(channel)?.({});

beforeEach(() => {
	h.handlers.clear();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	registerAppUpdateHandlers();
});

describe("app update channels", () => {
	it("answer the updater's value", async () => {
		await expect(call(C.APP_UPDATE_CHECK)).resolves.toEqual({ success: true, data: { version: "2.0.0" } });
		await expect(call(C.APP_UPDATE_DOWNLOAD)).resolves.toEqual({ success: true });
		await expect(call(C.APP_UPDATE_DOWNLOAD_STABLE)).resolves.toEqual({ success: true });
		await expect(call(C.APP_UPDATE_INSTALL)).resolves.toEqual({ success: true });
		await expect(call(C.APP_UPDATE_GET_VERSION)).resolves.toBe("1.6.1");
		await expect(call(C.APP_UPDATE_GET_DOWNLOADED)).resolves.toEqual({ success: true, data: null });
		expect(h.updater.quitAndInstall).toHaveBeenCalled();
	});

	it("answer the updater's error, or a message of their own", async () => {
		const cases: [string, ReturnType<typeof vi.fn>, string][] = [
			[C.APP_UPDATE_CHECK, h.updater.checkForUpdates, "Failed to check for updates"],
			[C.APP_UPDATE_DOWNLOAD, h.updater.downloadUpdate, "Failed to download update"],
			[C.APP_UPDATE_DOWNLOAD_STABLE, h.updater.downloadStableVersion, "Failed to download stable version"],
			[C.APP_UPDATE_INSTALL, h.updater.quitAndInstall, "Failed to install update"],
			[C.APP_UPDATE_GET_DOWNLOADED, h.updater.getDownloadedUpdateInfo, "Failed to get downloaded update info"],
		];
		for (const [channel, fn, fallback] of cases) {
			fn.mockImplementationOnce(() => {
				throw new Error("offline");
			});
			await expect(call(channel)).resolves.toEqual({ success: false, error: "offline" });
			fn.mockImplementationOnce(() => {
				throw { status: 500 };
			});
			await expect(call(channel)).resolves.toEqual({ success: false, error: fallback });
		}
		h.updater.getCurrentVersion.mockImplementationOnce(() => {
			throw new Error("no package");
		});
		await expect(call(C.APP_UPDATE_GET_VERSION)).rejects.toThrow("no package");
	});
});
