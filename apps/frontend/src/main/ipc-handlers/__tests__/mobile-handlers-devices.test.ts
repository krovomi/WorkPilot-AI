/**
 * @vitest-environment node
 *
 * A launch or a capture runs on a device the main process listed, on a
 * platform it knows, with the main's copy of the device (rule S6).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import type { MobileDevice, MobilePlan } from "../../../shared/types/mobile";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	plan: null as MobilePlan | null,
	devices: null as MobilePlan | null,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler),
	},
}));

vi.mock("../../mobile-profile", () => ({ getMobileProfile: vi.fn() }));

const service = vi.hoisted(() => ({
	detect: vi.fn(async () => state.plan),
	refreshDevices: vi.fn(async () => state.devices),
	launch: vi.fn(async () => ({ success: true })),
	captureScreenshot: vi.fn(async () => "data:image/png;base64,AA"),
	stop: vi.fn(),
	getState: vi.fn(() => ({})),
	getPlan: vi.fn(() => null),
	on: vi.fn(),
}));
vi.mock("../../mobile-service", () => ({ mobileService: service }));

const { registerMobileHandlers } = await import("../mobile-handlers");
const { forgetDevices } = await import("../../mobile-known-devices");
registerMobileHandlers(() => null);

function device(overrides: Partial<MobileDevice>): MobileDevice {
	return {
		id: "Pixel_8",
		name: "Pixel 8",
		platform: "android",
		kind: "emulator",
		state: "shutdown",
		runtime: "",
		isBooted: false,
		...overrides,
	};
}

const pixel = device({});
const iphone = device({
	id: "0A1B-UDID",
	name: "iPhone 16",
	platform: "ios",
	kind: "simulator",
	runtime: "iOS 18.2",
});

function call(channel: string, payload: unknown) {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return handler({}, payload) as Promise<{ success: boolean; error?: string }>;
}

beforeEach(() => {
	forgetDevices();
	vi.clearAllMocks();
	state.plan = { success: true, isMobile: true, devices: [pixel, iphone] };
	state.devices = null;
});

describe("mobile launch and capture", () => {
	it("launch with the main's copy of a listed device", async () => {
		await call(IPC_CHANNELS.MOBILE_DETECT, { projectDir: "/p" });

		const sent = { ...pixel, isBooted: true, id: "Pixel_8" };
		expect(await call(IPC_CHANNELS.MOBILE_LAUNCH, { projectDir: "/p", platform: "android", device: sent })).toEqual({ success: true });
		expect(service.launch).toHaveBeenCalledWith("/p", "android", pixel);

		await call(IPC_CHANNELS.MOBILE_SCREENSHOT, { platform: "ios", device: { id: iphone.id } });
		expect(service.captureScreenshot).toHaveBeenCalledWith("ios", iphone);
	});

	it.each([
		["a platform it does not know", { platform: "windows", device: pixel }],
		["a device of another platform", { platform: "ios", device: pixel }],
		["a device it never listed", { platform: "android", device: device({ id: "-no-snapshot-load" }) }],
		["a device without an id", { platform: "android", device: { name: "Pixel 8" } }],
		["no device", { platform: "android", device: null }],
	])("refuses %s", async (_label, payload) => {
		await call(IPC_CHANNELS.MOBILE_DETECT, { projectDir: "/p" });

		const launch = await call(IPC_CHANNELS.MOBILE_LAUNCH, { projectDir: "/p", ...payload });
		const capture = await call(IPC_CHANNELS.MOBILE_SCREENSHOT, payload);

		expect(launch.success).toBe(false);
		expect(capture.success).toBe(false);
		expect(service.launch).not.toHaveBeenCalled();
		expect(service.captureScreenshot).not.toHaveBeenCalled();
	});

	it("knows no device before a list, nor after a failed one", async () => {
		state.plan = { success: false, isMobile: false, error: "Backend not found" };
		await call(IPC_CHANNELS.MOBILE_DETECT, { projectDir: "/p" });

		expect((await call(IPC_CHANNELS.MOBILE_SCREENSHOT, { platform: "android", device: pixel })).success).toBe(false);
	});

	it("refreshes the devices of the platforms asked only, and drops unknown ones", async () => {
		await call(IPC_CHANNELS.MOBILE_DETECT, { projectDir: "/p" });
		const booted = device({ id: "emulator-5554", isBooted: true });
		state.devices = { success: true, isMobile: true, devices: [booted, device({ id: "x", platform: "ios" })] };

		await call(IPC_CHANNELS.MOBILE_DEVICES, { projectDir: "/p", platforms: ["android", "windows"] });

		expect(service.refreshDevices).toHaveBeenCalledWith("/p", ["android"]);
		expect((await call(IPC_CHANNELS.MOBILE_SCREENSHOT, { platform: "android", device: pixel })).success).toBe(false);
		expect((await call(IPC_CHANNELS.MOBILE_SCREENSHOT, { platform: "android", device: booted })).success).toBe(true);
		expect((await call(IPC_CHANNELS.MOBILE_SCREENSHOT, { platform: "ios", device: iphone })).success).toBe(true);
		expect((await call(IPC_CHANNELS.MOBILE_SCREENSHOT, { platform: "ios", device: { id: "x" } })).success).toBe(false);
	});

	it("lists every platform when none is asked", async () => {
		state.devices = { success: true, isMobile: true, devices: [pixel] };

		await call(IPC_CHANNELS.MOBILE_DEVICES, { projectDir: "/p" });

		expect(service.refreshDevices).toHaveBeenCalledWith("/p", undefined);
		expect((await call(IPC_CHANNELS.MOBILE_SCREENSHOT, { platform: "android", device: pixel })).success).toBe(true);
	});
});
