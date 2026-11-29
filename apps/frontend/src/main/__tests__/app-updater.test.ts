import { EventEmitter } from "node:events";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../shared/constants";

const h = vi.hoisted(() => {
	const listeners = new Map<string, Array<(...a: unknown[]) => void>>();
	const updater = {
		on(name: string, fn: (...a: unknown[]) => void) {
			listeners.set(name, [...(listeners.get(name) ?? []), fn]);
			return updater;
		},
		emit(name: string, ...args: unknown[]) {
			for (const fn of listeners.get(name) ?? []) fn(...args);
		},
		removeAllListeners() {
			listeners.clear();
		},
		autoDownload: false,
		autoInstallOnAppQuit: false,
		channel: "" as string,
		allowPrerelease: false,
		allowDowngrade: false,
		logger: null as unknown,
		currentVersion: { version: "1.6.1" },
		checkForUpdates: vi.fn(),
		downloadUpdate: vi.fn(),
		quitAndInstall: vi.fn(),
	};
	return {
		updater,
		app: { isPackaged: true, getAppPath: vi.fn(() => "/Apps/W.app/Contents/Resources/app.asar") },
		netRequest: vi.fn(),
		isMacOS: vi.fn(() => false),
		accessSync: vi.fn(),
	};
});

vi.mock("electron-updater", () => ({ autoUpdater: h.updater }));
vi.mock("electron", () => ({ app: h.app, net: { request: h.netRequest } }));
vi.mock("../platform", () => ({ isMacOS: h.isMacOS }));
vi.mock("node:fs", async (orig) => ({
	...(await orig<typeof import("node:fs")>()),
	accessSync: h.accessSync,
}));

type Updater = typeof import("../app-updater");

function fakeWindow() {
	return { webContents: { send: vi.fn() } };
}

/** A fake `net.request` answering with one status and body (or an error). */
function answerWith(
	reply: { status?: number; body?: string; error?: Error; never?: boolean },
) {
	h.netRequest.mockImplementation(() => {
		const req = Object.assign(new EventEmitter(), {
			setHeader: vi.fn(),
			end: () => {
				if (reply.never) return;
				queueMicrotask(() => {
					if (reply.error) {
						req.emit("error", reply.error);
						return;
					}
					const res = Object.assign(new EventEmitter(), {
						statusCode: reply.status ?? 200,
					});
					req.emit("response", res);
					res.emit("data", Buffer.from(reply.body ?? "", "utf-8"));
					res.emit("end");
				});
			},
		});
		return req;
	});
}

async function load(debug = false): Promise<Updater> {
	vi.resetModules();
	if (debug) vi.stubEnv("DEBUG_UPDATER", "true");
	else vi.stubEnv("DEBUG_UPDATER", "");
	return import("../app-updater");
}

describe("app-updater", () => {
	let warn: ReturnType<typeof vi.spyOn>;
	let error: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		h.updater.removeAllListeners();
		h.updater.checkForUpdates.mockReset();
		h.updater.downloadUpdate.mockReset();
		h.updater.quitAndInstall.mockReset();
		h.updater.currentVersion = { version: "1.6.1" };
		h.updater.allowDowngrade = false;
		h.updater.logger = null;
		h.app.isPackaged = true;
		h.isMacOS.mockReturnValue(false);
		h.accessSync.mockReset();
		h.netRequest.mockReset();
		warn = vi.spyOn(console, "warn").mockImplementation(() => {});
		error = vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		vi.useRealTimers();
		vi.unstubAllEnvs();
		warn.mockRestore();
		error.mockRestore();
	});

	it("turns on automatic download and install when loaded", async () => {
		await load();
		expect(h.updater.autoDownload).toBe(true);
		expect(h.updater.autoInstallOnAppQuit).toBe(true);
		expect(h.updater.logger).toBeNull();
	});

	it("routes the updater's own log to the console in debug mode", async () => {
		await load(true);
		const logger = h.updater.logger as Record<string, (m: string) => void>;
		logger.info("i");
		logger.warn("w");
		logger.debug("d");
		logger.error("e");
		expect(warn).toHaveBeenCalledWith("[app-updater:debug]", "i");
		expect(warn).toHaveBeenCalledWith("[app-updater:debug]", "d");
		expect(error).toHaveBeenCalledWith("[app-updater:debug]", "e");
	});

	it("sets the channel and whether pre-releases count", async () => {
		const u = await load();
		u.setUpdateChannel("beta");
		expect(h.updater.channel).toBe("beta");
		expect(h.updater.allowPrerelease).toBe(true);
		u.setUpdateChannel("latest");
		expect(h.updater.allowPrerelease).toBe(false);
	});

	describe("initializeAppUpdater", () => {
		it("forwards updater events to the window and remembers a downloaded update", async () => {
			vi.useFakeTimers();
			const u = await load();
			const win = fakeWindow();
			h.updater.checkForUpdates.mockResolvedValue(null);
			u.initializeAppUpdater(win as never, true);
			expect(h.updater.channel).toBe("beta");

			h.updater.emit("update-available", {
				version: "1.7.0",
				releaseNotes: "notes",
				releaseDate: "2026-11-30",
			});
			expect(win.webContents.send).toHaveBeenCalledWith(
				IPC_CHANNELS.APP_UPDATE_AVAILABLE,
				{ version: "1.7.0", releaseNotes: "notes", releaseDate: "2026-11-30" },
			);

			h.updater.emit("update-downloaded", {
				version: "1.7.0",
				releaseNotes: [
					{ version: "1.7.0", note: "big" },
					{ version: "", note: "untitled" },
					{ version: "1.6.9", note: null },
				],
				releaseDate: "2026-11-30",
			});
			const downloaded = {
				version: "1.7.0",
				releaseNotes: "## 1.7.0\nbig\n\nuntitled",
				releaseDate: "2026-11-30",
			};
			expect(win.webContents.send).toHaveBeenCalledWith(
				IPC_CHANNELS.APP_UPDATE_DOWNLOADED,
				downloaded,
			);
			expect(u.getDownloadedUpdateInfo()).toEqual(downloaded);

			h.updater.emit("download-progress", {
				percent: 42.123,
				bytesPerSecond: 10,
				transferred: 4,
				total: 10,
			});
			expect(win.webContents.send).toHaveBeenCalledWith(
				IPC_CHANNELS.APP_UPDATE_PROGRESS,
				{ percent: 42.123, bytesPerSecond: 10, transferred: 4, total: 10 },
			);

			h.updater.emit("error", new Error("offline"));
			expect(win.webContents.send).toHaveBeenCalledWith(
				IPC_CHANNELS.APP_UPDATE_ERROR,
				{ message: "offline" },
			);

			h.updater.emit("update-not-available", { version: "1.6.1" });
			h.updater.emit("checking-for-update");

			// A channel change forgets the downloaded update of the other channel.
			u.setUpdateChannel("latest");
			expect(u.getDownloadedUpdateInfo()).toBeNull();

			// Initial check after 3 s, then every 4 hours.
			expect(h.updater.checkForUpdates).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(3000);
			expect(h.updater.checkForUpdates).toHaveBeenCalledTimes(1);
			await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000);
			expect(h.updater.checkForUpdates).toHaveBeenCalledTimes(2);

			u.stopPeriodicUpdates();
			u.stopPeriodicUpdates();
			await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000);
			expect(h.updater.checkForUpdates).toHaveBeenCalledTimes(2);
		});

		it("formats empty or missing release notes as nothing", async () => {
			const u = await load();
			const win = fakeWindow();
			vi.useFakeTimers();
			u.initializeAppUpdater(win as never);
			for (const releaseNotes of [null, [], [{ version: "1", note: null }], 42]) {
				h.updater.emit("update-available", { version: "2", releaseNotes });
			}
			const notes = win.webContents.send.mock.calls.map(
				(c: unknown[]) => (c[1] as { releaseNotes?: string }).releaseNotes,
			);
			expect(notes).toEqual([undefined, undefined, undefined, undefined]);
			u.stopPeriodicUpdates();
		});

		it("logs a failed scheduled check without throwing, with details in debug mode", async () => {
			vi.useFakeTimers();
			const u = await load(true);
			h.updater.checkForUpdates.mockRejectedValue(new Error("dns"));
			u.initializeAppUpdater(fakeWindow() as never);
			h.updater.emit("update-not-available", { version: "1.6.1" });
			await vi.advanceTimersByTimeAsync(3000);
			await vi.advanceTimersByTimeAsync(4 * 60 * 60 * 1000);
			expect(error).toHaveBeenCalledWith(
				"[app-updater] ❌ Initial update check failed:",
				"dns",
			);
			expect(error).toHaveBeenCalledWith(
				"[app-updater] ❌ Periodic update check failed:",
				"dns",
			);
			expect(error).toHaveBeenCalledWith(
				"[app-updater:debug] Full error:",
				expect.any(Error),
			);
			u.stopPeriodicUpdates();
		});

		it("drops events when no window was given", async () => {
			vi.useFakeTimers();
			const u = await load();
			u.initializeAppUpdater(null as never);
			for (const [name, payload] of [
				["update-available", { version: "2" }],
				["update-downloaded", { version: "2" }],
				["download-progress", { percent: 1 }],
				["error", new Error("x")],
			] as const) {
				expect(() => h.updater.emit(name, payload)).not.toThrow();
			}
			expect(u.quitAndInstall()).toBe(true);
			u.stopPeriodicUpdates();
		});
	});

	describe("checkForUpdates", () => {
		it("does nothing in a development build", async () => {
			h.app.isPackaged = false;
			const u = await load();
			expect(await u.checkForUpdates()).toBeNull();
			expect(h.updater.checkForUpdates).not.toHaveBeenCalled();
		});

		it("still asks in a development build with DEBUG_UPDATER", async () => {
			h.app.isPackaged = false;
			const u = await load(true);
			h.updater.checkForUpdates.mockResolvedValue(null);
			expect(await u.checkForUpdates()).toBeNull();
			expect(h.updater.checkForUpdates).toHaveBeenCalled();
		});

		it("offers a newer version only", async () => {
			const u = await load();
			h.updater.checkForUpdates.mockResolvedValue({
				updateInfo: { version: "1.7.0", releaseNotes: "n", releaseDate: "d" },
			});
			expect(await u.checkForUpdates()).toEqual({
				version: "1.7.0",
				releaseNotes: "n",
				releaseDate: "d",
			});
			h.updater.checkForUpdates.mockResolvedValue({
				updateInfo: { version: "1.6.0" },
			});
			expect(await u.checkForUpdates()).toBeNull();
		});

		it("rethrows a failed check", async () => {
			const u = await load();
			h.updater.checkForUpdates.mockRejectedValue(new Error("boom"));
			await expect(u.checkForUpdates()).rejects.toThrow("boom");
		});
	});

	it("downloads on demand and rethrows a failure", async () => {
		const u = await load();
		h.updater.downloadUpdate.mockResolvedValueOnce(undefined);
		await u.downloadUpdate();
		h.updater.downloadUpdate.mockRejectedValueOnce(new Error("disk"));
		await expect(u.downloadUpdate()).rejects.toThrow("disk");
	});

	describe("quitAndInstall", () => {
		it("installs off macOS without checking the volume", async () => {
			const u = await load();
			expect(u.quitAndInstall()).toBe(true);
			expect(h.updater.quitAndInstall).toHaveBeenCalledWith(false, true);
			expect(h.accessSync).not.toHaveBeenCalled();
		});

		it("installs on macOS from a writable folder or when only permissions refuse", async () => {
			h.isMacOS.mockReturnValue(true);
			const u = await load();
			expect(u.quitAndInstall()).toBe(true);
			// The write test is made on the bundle folder above Contents/.
			expect(h.accessSync).toHaveBeenCalledWith(
				path.resolve("/Apps/W.app"),
				expect.any(Number),
			);

			h.accessSync.mockImplementation(() => {
				throw Object.assign(new Error("denied"), { code: "EACCES" });
			});
			expect(u.quitAndInstall()).toBe(true);

			h.accessSync.mockImplementation(() => {
				throw "not an error";
			});
			expect(u.quitAndInstall()).toBe(true);
		});

		it("refuses on a read-only disk image and tells the window", async () => {
			h.isMacOS.mockReturnValue(true);
			h.accessSync.mockImplementation(() => {
				throw Object.assign(new Error("ro"), { code: "EROFS" });
			});
			const u = await load();
			expect(u.quitAndInstall()).toBe(false);
			vi.useFakeTimers();
			const win = fakeWindow();
			u.initializeAppUpdater(win as never);
			u.stopPeriodicUpdates();
			expect(u.quitAndInstall()).toBe(false);
			expect(win.webContents.send).toHaveBeenCalledWith(
				IPC_CHANNELS.APP_UPDATE_READONLY_VOLUME,
				{ appPath: "/Apps/W.app/Contents/Resources/app.asar" },
			);
			expect(h.updater.quitAndInstall).not.toHaveBeenCalled();
		});
	});

	it("reports the current version and spots pre-releases", async () => {
		const u = await load();
		expect(u.getCurrentVersion()).toBe("1.6.1");
		expect(u.isPrerelease("1.7.0-beta.2")).toBe(true);
		expect(u.isPrerelease("1.7.0-next")).toBe(true);
		expect(u.isPrerelease("1.7.0")).toBe(false);
	});

	describe("checkForStableDowngrade", () => {
		const releases = JSON.stringify([
			{ tag_name: "v1.8.0-beta.1", prerelease: true, draft: false },
			{ tag_name: "v1.8.0", prerelease: false, draft: true },
			{
				tag_name: "v1.7.\u0007\u00002",
				prerelease: false,
				draft: false,
				body: "stable notes",
				published_at: "2026-11-20",
			},
		]);

		it("does not look when the current version is stable", async () => {
			const u = await load();
			expect(await u.checkForStableDowngrade()).toBeNull();
			expect(h.netRequest).not.toHaveBeenCalled();
		});

		it("returns the newest stable, non-draft release", async () => {
			h.updater.currentVersion = { version: "1.8.0-beta.1" };
			answerWith({ body: releases });
			const u = await load();
			expect(await u.checkForStableDowngrade()).toEqual({
				version: "1.7.\u0007\u00002",
				releaseNotes: "stable notes",
				releaseDate: "2026-11-20",
			});
			const [{ url, method }] = h.netRequest.mock.calls[0];
			expect(url).toBe("https://api.github.com/repos/krovomi/WorkPilot-AI/releases");
			expect(method).toBe("GET");
			// Control characters never reach the log.
			expect(warn).toHaveBeenCalledWith(
				"[app-updater] Found latest stable release:",
				"1.7.2",
			);
		});

		it.each([
			["a refusal", { status: 403 }, "HTTP 403"],
			["a missing repository", { status: 404 }, "HTTP 404"],
			["a server error", { status: 500 }, "HTTP 500"],
			["a nonsense status", { status: 9999 }, "HTTP unknown"],
		])("returns nothing on %s", async (_label, reply, logged) => {
			h.updater.currentVersion = { version: "1.8.0-rc.1" };
			answerWith(reply);
			const u = await load();
			expect(await u.checkForStableDowngrade()).toBeNull();
			expect(error).toHaveBeenCalledWith(`[app-updater] GitHub API error: ${logged}`);
		});

		it.each([
			["not a list", "{}"],
			["not JSON", "<html>"],
			["no stable release", JSON.stringify([{ tag_name: "v2-beta.1", prerelease: true }])],
		])("returns nothing when the answer is %s", async (_label, body) => {
			h.updater.currentVersion = { version: "1.8.0-rc.1" };
			answerWith({ body });
			const u = await load();
			expect(await u.checkForStableDowngrade()).toBeNull();
		});

		it("returns nothing when the request fails", async () => {
			h.updater.currentVersion = { version: "1.8.0-rc.1" };
			answerWith({ error: new Error("ECONNRESET") });
			const u = await load();
			expect(await u.checkForStableDowngrade()).toBeNull();
			expect(error).toHaveBeenCalledWith(
				"[app-updater] Failed to fetch releases:",
				"ECONNRESET",
			);
		});

		it("gives up after 10 s without an answer", async () => {
			vi.useFakeTimers();
			h.updater.currentVersion = { version: "1.8.0-rc.1" };
			answerWith({ never: true });
			const u = await load();
			const pending = u.checkForStableDowngrade();
			await vi.advanceTimersByTimeAsync(10_000);
			expect(await pending).toBeNull();
		});
	});

	describe("setUpdateChannelWithDowngradeCheck", () => {
		it("only switches the channel without a downgrade request", async () => {
			const u = await load();
			expect(await u.setUpdateChannelWithDowngradeCheck("beta")).toBeNull();
			expect(await u.setUpdateChannelWithDowngradeCheck("latest")).toBeNull();
			expect(h.netRequest).not.toHaveBeenCalled();
		});

		it("offers the stable version to the window when leaving beta", async () => {
			h.updater.currentVersion = { version: "1.8.0-beta.3" };
			answerWith({
				body: JSON.stringify([{ tag_name: "v1.7.0", prerelease: false, draft: false }]),
			});
			const u = await load();
			// Without a window the offer is only returned.
			expect(await u.setUpdateChannelWithDowngradeCheck("latest", true)).toEqual(
				expect.objectContaining({ version: "1.7.0" }),
			);
			vi.useFakeTimers();
			const win = fakeWindow();
			u.initializeAppUpdater(win as never, true);
			u.stopPeriodicUpdates();
			vi.useRealTimers();
			const offer = await u.setUpdateChannelWithDowngradeCheck("latest", true);
			expect(win.webContents.send).toHaveBeenCalledWith(
				IPC_CHANNELS.APP_UPDATE_STABLE_DOWNGRADE,
				offer,
			);
		});

		it("sends nothing when no stable version exists", async () => {
			h.updater.currentVersion = { version: "1.8.0-beta.3" };
			answerWith({ body: "[]" });
			const u = await load();
			vi.useFakeTimers();
			const win = fakeWindow();
			u.initializeAppUpdater(win as never, true);
			u.stopPeriodicUpdates();
			vi.useRealTimers();
			expect(await u.setUpdateChannelWithDowngradeCheck("latest", true)).toBeNull();
			expect(win.webContents.send).not.toHaveBeenCalled();
		});
	});

	describe("downloadStableVersion", () => {
		it("allows a downgrade only for this download", async () => {
			const u = await load();
			h.updater.checkForUpdates.mockImplementation(async () => {
				expect(h.updater.allowDowngrade).toBe(true);
				expect(h.updater.channel).toBe("latest");
				return { updateInfo: { version: "1.7.0" } };
			});
			await u.downloadStableVersion();
			expect(h.updater.downloadUpdate).toHaveBeenCalled();
			expect(h.updater.allowDowngrade).toBe(false);
		});

		it("fails when no stable version is found, and resets the downgrade flag", async () => {
			const u = await load();
			h.updater.checkForUpdates.mockResolvedValue(null);
			await expect(u.downloadStableVersion()).rejects.toThrow(
				"No stable version available for download",
			);
			expect(h.updater.allowDowngrade).toBe(false);
		});
	});
});
