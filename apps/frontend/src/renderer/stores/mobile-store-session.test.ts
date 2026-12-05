/**
 * A mobile session through main: detect the project, launch on the selected
 * device, refresh its screenshot, stop it; and the main process events, bound
 * once however many views mount a consumer.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { MobileDevice } from "../../shared/types/mobile";
import {
	detectMobileProject,
	launchMobileApp,
	refreshMobileScreenshot,
	setupMobileListeners,
	stopMobileSession,
	useMobileStore,
} from "./mobile-store";

const pixel: MobileDevice = {
	id: "avd-1",
	name: "Pixel 8",
	platform: "android",
	kind: "emulator",
	state: "booted",
	runtime: "",
	isBooted: true,
};
const plan = {
	success: true,
	isMobile: true,
	stack: { platforms: ["android"] },
	platforms: { android: { ok: true } },
	devices: [pixel],
} as never;

type Handler = (value?: unknown) => void;
const handlers: Record<string, Handler> = {};
let unsubscribed: string[] = [];
const names = [
	"onMobilePlan",
	"onMobilePhase",
	"onMobileStatus",
	"onMobileOutput",
	"onMobileScreenshot",
	"onMobileError",
	"onMobileStopped",
];
let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useMobileStore.getState();

beforeEach(() => {
	api = {
		detectMobileProject: vi.fn(),
		launchMobileApp: vi.fn(),
		captureMobileScreenshot: vi.fn(),
		stopMobileSession: vi.fn().mockResolvedValue(undefined),
	};
	for (const name of names) {
		api[name] = vi.fn((cb: Handler) => {
			handlers[name] = cb;
			return () => unsubscribed.push(name);
		});
	}
	unsubscribed = [];
	vi.stubGlobal("electronAPI", api);
	store().reset();
});

afterEach(() => vi.unstubAllGlobals());

describe("detection", () => {
	it("keeps the plan and the device it preselects", async () => {
		api.detectMobileProject.mockResolvedValue({ success: true, data: plan });
		const run = detectMobileProject("/repo");
		expect(store().phase).toBe("detecting");
		await run;
		expect(api.detectMobileProject).toHaveBeenCalledWith("/repo");
		expect(store()).toMatchObject({ phase: "idle", platform: "android", device: pixel, error: null });
	});

	it("shows the problem the plan reports", async () => {
		api.detectMobileProject.mockResolvedValue({
			success: true,
			data: { ...(plan as object), error: "No SDK" },
		});
		await detectMobileProject("/repo");
		expect(store()).toMatchObject({ error: "No SDK", phase: "idle" });
	});

	it("shows why detection failed, or that it failed", async () => {
		api.detectMobileProject.mockResolvedValueOnce({ success: false, error: "no access" });
		await detectMobileProject("/repo");
		expect(store().error).toBe("no access");
		api.detectMobileProject.mockResolvedValueOnce({ success: true });
		await detectMobileProject("/repo");
		expect(store()).toMatchObject({ error: "Detection failed", plan: null, phase: "idle" });
	});
});

describe("choosing", () => {
	it("has no device to offer before a plan, or from a plan without devices", () => {
		store().selectPlatform("ios");
		expect(store()).toMatchObject({ platform: "ios", device: null });
		store().setPlan({ ...(plan as object), devices: undefined } as never);
		expect(store()).toMatchObject({ platform: "ios", device: null });
	});
});

describe("the session", () => {
	it("launches nothing until a platform and a device are chosen", async () => {
		await launchMobileApp("/repo");
		await refreshMobileScreenshot();
		expect(api.launchMobileApp).not.toHaveBeenCalled();
		expect(api.captureMobileScreenshot).not.toHaveBeenCalled();
	});

	it("launches on the chosen device, and shows a refusal", async () => {
		store().setPlan(plan);
		api.launchMobileApp.mockResolvedValueOnce({ success: true });
		await launchMobileApp("/repo");
		expect(api.launchMobileApp).toHaveBeenCalledWith("/repo", "android", pixel);
		expect(store().error).toBeNull();

		api.launchMobileApp.mockResolvedValueOnce({ success: false, error: "Gradle failed" });
		await launchMobileApp("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "Gradle failed" });

		api.launchMobileApp.mockResolvedValueOnce({ success: false });
		await launchMobileApp("/repo");
		expect(store().error).toBe("Launch failed");
	});

	it("shows the new screenshot, or why there is none", async () => {
		store().setPlan(plan);
		api.captureMobileScreenshot.mockResolvedValueOnce({ success: true, data: "data:image/png;base64,AA" });
		await refreshMobileScreenshot();
		expect(api.captureMobileScreenshot).toHaveBeenCalledWith("android", pixel);
		expect(store().screenshot).toBe("data:image/png;base64,AA");

		api.captureMobileScreenshot.mockResolvedValueOnce({ success: false, error: "device offline" });
		await refreshMobileScreenshot();
		expect(store()).toMatchObject({ error: "device offline", screenshot: "data:image/png;base64,AA" });

		store().setError(null);
		api.captureMobileScreenshot.mockResolvedValueOnce({ success: false });
		await refreshMobileScreenshot();
		expect(store().error).toBeNull();
	});

	it("stops the session", async () => {
		store().setPhase("running");
		await stopMobileSession();
		expect(api.stopMobileSession).toHaveBeenCalledOnce();
		expect(store().phase).toBe("stopped");
	});
});

describe("listeners", () => {
	it("binds once for two consumers and unbinds with the last", () => {
		const offA = setupMobileListeners();
		const offB = setupMobileListeners();
		expect(api.onMobilePlan).toHaveBeenCalledOnce();
		offA();
		expect(unsubscribed).toEqual([]);
		offB();
		expect(unsubscribed.sort()).toEqual([...names].sort());
		offB();
		expect(unsubscribed).toHaveLength(names.length);
		// Bound again after a full teardown.
		const offC = setupMobileListeners();
		expect(api.onMobilePlan).toHaveBeenCalledTimes(2);
		offC();
	});

	it("follows the main process events", () => {
		const off = setupMobileListeners();
		handlers.onMobilePlan(plan);
		expect(store().device).toEqual(pixel);
		handlers.onMobilePhase("running");
		expect(store().phase).toBe("running");
		handlers.onMobileStatus("Installing APK");
		expect(store().status).toBe("Installing APK");
		handlers.onMobileOutput("BUILD SUCCESSFUL");
		expect(store().output).toBe("BUILD SUCCESSFUL");
		handlers.onMobileScreenshot("data:image/png;base64,BB");
		expect(store().screenshot).toBe("data:image/png;base64,BB");
		handlers.onMobileError("adb lost");
		expect(store().error).toBe("adb lost");
		handlers.onMobileStopped();
		expect(store().phase).toBe("stopped");
		off();
	});
});
