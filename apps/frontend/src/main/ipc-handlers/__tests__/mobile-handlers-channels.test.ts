/**
 * Mobile channels: detection and the mobile profile answer success or the
 * error; one launch runs at a time, and stop frees the slot; a capture that
 * got no frame says so; the service's events reach the main window while it
 * is open.
 */
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileDevice } from "../../../shared/types/mobile";
import { fakeWindow } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	getMobileProfile: vi.fn(async (id: unknown): Promise<unknown> => ({ project: id })),
	service: null as unknown as EventEmitter & Record<string, ReturnType<typeof vi.fn>>,
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../mobile-profile", () => ({ getMobileProfile: h.getMobileProfile }));
vi.mock("../../mobile-service", async () => {
	const { EventEmitter } = await import("node:events");
	h.service = Object.assign(new EventEmitter(), {
		detect: vi.fn(),
		launch: vi.fn(),
		captureScreenshot: vi.fn(),
		stop: vi.fn(),
	}) as unknown as typeof h.service;
	return { mobileService: h.service };
});

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { forgetDevices } from "../../mobile-known-devices";
import { registerMobileHandlers } from "../mobile-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, payload?: unknown) => h.handlers.get(channel)?.({}, payload);
const pixel: MobileDevice = {
	id: "Pixel_8",
	name: "Pixel 8",
	platform: "android",
	kind: "emulator",
	state: "shutdown",
	runtime: "",
	isBooted: false,
};
const target = { projectDir: "/work/app", platform: "android", device: { id: "Pixel_8" } };
let win: ReturnType<typeof fakeWindow> | null;

beforeEach(async () => {
	h.handlers.clear();
	h.service.removeAllListeners();
	for (const fn of [h.service.detect, h.service.launch, h.service.captureScreenshot, h.service.stop]) fn.mockReset();
	forgetDevices();
	win = fakeWindow();
	registerMobileHandlers(() => win as never);
	h.service.detect.mockResolvedValue({ success: true, isMobile: true, devices: [pixel] });
	await call(C.MOBILE_DETECT, { projectDir: "/work/app" });
});

describe("detection and profile", () => {
	it("answer the plan and the profile, or their error", async () => {
		await expect(call(C.MOBILE_PROFILE, { projectId: "p1" })).resolves.toEqual({
			success: true,
			data: { project: "p1" },
		});
		h.service.detect.mockRejectedValueOnce(new Error("no SDK"));
		await expect(call(C.MOBILE_DETECT, { projectDir: "/p" })).resolves.toEqual({ success: false, error: "no SDK" });
		h.service.detect.mockRejectedValueOnce("adb gone");
		await expect(call(C.MOBILE_DETECT, { projectDir: "/p" })).resolves.toEqual({ success: false, error: "adb gone" });
		h.getMobileProfile.mockRejectedValueOnce(new Error("unknown project"));
		await expect(call(C.MOBILE_PROFILE, { projectId: "x" })).resolves.toEqual({
			success: false,
			error: "unknown project",
		});
		h.getMobileProfile.mockRejectedValueOnce(7);
		await expect(call(C.MOBILE_PROFILE, { projectId: "x" })).resolves.toEqual({ success: false, error: "7" });
	});
});

describe("launch, capture and stop", () => {
	it("run one launch at a time, the slot freed when it ends, fails or is stopped", async () => {
		let finish: (v: unknown) => void = () => undefined;
		h.service.launch.mockImplementationOnce(() => new Promise((resolve) => (finish = resolve)));
		const first = call(C.MOBILE_LAUNCH, target);
		await expect(call(C.MOBILE_LAUNCH, target)).resolves.toEqual({
			success: false,
			error: "A launch is already in progress.",
		});
		finish({ success: true });
		await expect(first).resolves.toEqual({ success: true });
		h.service.launch.mockRejectedValueOnce(new Error("gradle failed"));
		await expect(call(C.MOBILE_LAUNCH, target)).resolves.toEqual({ success: false, error: "gradle failed" });
		h.service.launch.mockRejectedValueOnce("killed");
		await expect(call(C.MOBILE_LAUNCH, target)).resolves.toEqual({ success: false, error: "killed" });
		h.service.launch.mockImplementationOnce(() => new Promise(() => undefined));
		void call(C.MOBILE_LAUNCH, target);
		await expect(call(C.MOBILE_STOP)).resolves.toEqual({ success: true });
		expect(h.service.stop).toHaveBeenCalled();
		h.service.launch.mockResolvedValueOnce({ success: true });
		await expect(call(C.MOBILE_LAUNCH, target)).resolves.toEqual({ success: true });
	});

	it("say when a capture got no frame", async () => {
		h.service.captureScreenshot.mockResolvedValueOnce("data:image/png;base64,AA");
		await expect(call(C.MOBILE_SCREENSHOT, target)).resolves.toEqual({
			success: true,
			data: "data:image/png;base64,AA",
		});
		h.service.captureScreenshot.mockResolvedValueOnce(null);
		await expect(call(C.MOBILE_SCREENSHOT, target)).resolves.toMatchObject({
			success: false,
			error: expect.stringContaining("No frame could be captured"),
		});
	});
});

describe("service events", () => {
	it("reach the open window on their own channel, and are dropped without one", () => {
		const events: [string, string, unknown[]][] = [
			["plan", C.MOBILE_PLAN_EVENT, [{ isMobile: true }]],
			["phase", C.MOBILE_PHASE_EVENT, ["building"]],
			["status", C.MOBILE_STATUS_EVENT, ["Installing"]],
			["output", C.MOBILE_OUTPUT_EVENT, ["> gradle"]],
			["screenshot", C.MOBILE_SCREENSHOT_EVENT, ["data:image/png;base64,AA"]],
			["error", C.MOBILE_ERROR_EVENT, ["boom"]],
			["stopped", C.MOBILE_STOPPED_EVENT, []],
		];
		for (const [event, , args] of events) h.service.emit(event, ...args);
		expect(win?.sent).toEqual(events.map(([, channel, args]) => [channel, ...args]));
		const sent = win?.sent;
		win = null;
		h.service.emit("status", "x");
		win = fakeWindow();
		win.destroyed = true;
		h.service.emit("status", "x");
		expect(sent).toHaveLength(events.length);
		expect(win.sent).toEqual([]);
	});
});
