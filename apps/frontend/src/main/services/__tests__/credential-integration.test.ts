// @vitest-environment node
/**
 * What the start-up wiring between the usage monitor and the credential
 * manager does: usage events become usage data, a profile change switches the
 * active credential, the Windsurf cache is read once and then polled.
 */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	monitor: null as unknown,
	windsurf: [] as Array<unknown>,
	usage: new Map<string, { usage?: { sessionPercent?: number; weeklyPercent?: number } }>(),
	updateUsageData: vi.fn(),
	setActiveProvider: vi.fn(),
	initialize: vi.fn(async () => undefined) as (() => Promise<void>) | undefined,
}));

vi.mock("../../claude-profile/usage-monitor", () => ({
	getUsageMonitor: () => world.monitor,
}));

vi.mock("../credential-manager", () => ({
	credentialManager: {
		updateUsageData: (provider: string, data: { usage?: { sessionPercent?: number; weeklyPercent?: number } }) => {
			world.usage.set(provider, data);
			world.updateUsageData(provider, data);
		},
		getUsageData: (provider: string) => world.usage.get(provider),
		setActiveProvider: (...args: unknown[]) => world.setActiveProvider(...args),
		get initialize() {
			return world.initialize;
		},
	},
}));

import { initializeCredentialIntegration } from "../credential-integration";

/** A usage monitor whose Windsurf answers come from `world.windsurf`, in order. */
class FakeMonitor extends EventEmitter {
	async getUsageForProvider(provider: string): Promise<unknown> {
		expect(provider).toBe("windsurf");
		const next = world.windsurf.shift();
		if (next instanceof Error) throw next;
		return next;
	}
}

const NOW = Date.parse("2026-12-04T10:00:00Z");

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setInterval", "Date"] });
	vi.setSystemTime(NOW);
	world.monitor = new FakeMonitor();
	world.windsurf = [];
	world.usage.clear();
	world.updateUsageData.mockReset();
	world.setActiveProvider.mockReset();
	world.initialize = vi.fn(async () => undefined);
});

afterEach(() => {
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.restoreAllMocks();
});

describe("usage events", () => {
	it("hands each usage update to the credential manager under its provider", async () => {
		await initializeCredentialIntegration();
		const monitor = world.monitor as FakeMonitor;
		monitor.emit("usage-updated", {
			providerName: "openai",
			profileId: "p1",
			profileName: "Work",
			sessionPercent: 12,
			weeklyPercent: 40,
			sessionUsageValue: 3,
			weeklyUsageValue: 9,
			sessionResetTimestamp: 1,
			weeklyResetTimestamp: 2,
			needsReauthentication: true,
		});
		monitor.emit("usage-updated", { profileId: "p2", sessionPercent: 5 });

		expect(world.updateUsageData).toHaveBeenNthCalledWith(1, "openai", {
			provider: "openai",
			profileId: "p1",
			profileName: "Work",
			usage: {
				sessionPercent: 12,
				weeklyPercent: 40,
				sessionUsageValue: 3,
				weeklyUsageValue: 9,
				sessionResetTimestamp: 1,
				weeklyResetTimestamp: 2,
				needsReauthentication: true,
			},
			timestamp: NOW,
		});
		expect(world.updateUsageData).toHaveBeenNthCalledWith(2, "anthropic", expect.objectContaining({ provider: "anthropic", profileId: "p2" }));
	});

	it("switches to OAuth, to an API profile, or to nothing as the Claude profile changes", async () => {
		await initializeCredentialIntegration();
		const monitor = world.monitor as FakeMonitor;
		monitor.emit("profile-changed", { isAuthenticated: true });
		monitor.emit("profile-changed", { isAuthenticated: false, activeProfileId: "api-1" });
		monitor.emit("profile-changed", { isAuthenticated: false });

		expect(world.setActiveProvider.mock.calls).toEqual([
			["anthropic", "oauth"],
			["anthropic", "api_key", "api-1"],
		]);
	});
});

describe("the Windsurf cache", () => {
	it("stores the cached usage at start, with its reset dates as timestamps", async () => {
		world.windsurf = [
			{
				profileId: "ws",
				profileName: "Windsurf Pro",
				sessionPercent: 10,
				weeklyPercent: 20,
				sessionUsageValue: 1,
				weeklyUsageValue: 2,
				sessionResetTimestamp: "2026-12-05T00:00:00Z",
				weeklyResetTimestamp: "2026-12-10T00:00:00Z",
			},
		];
		await initializeCredentialIntegration();

		expect(world.updateUsageData).toHaveBeenCalledWith("windsurf", {
			provider: "windsurf",
			profileId: "ws",
			profileName: "Windsurf Pro",
			usage: {
				sessionPercent: 10,
				weeklyPercent: 20,
				sessionUsageValue: 1,
				weeklyUsageValue: 2,
				sessionResetTimestamp: Date.parse("2026-12-05T00:00:00Z"),
				weeklyResetTimestamp: Date.parse("2026-12-10T00:00:00Z"),
				needsReauthentication: false,
			},
			timestamp: NOW,
		});
	});

	it("names the local cache when the usage carries no profile or reset date", async () => {
		world.windsurf = [{ sessionPercent: 1, weeklyPercent: 2 }];
		await initializeCredentialIntegration();
		expect(world.updateUsageData).toHaveBeenCalledWith(
			"windsurf",
			expect.objectContaining({
				profileId: "windsurf-local",
				profileName: "Windsurf (Codeium)",
				usage: expect.objectContaining({ sessionResetTimestamp: undefined, weeklyResetTimestamp: undefined }),
			}),
		);
	});

	it("polls every 30 seconds and stores only what changed", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		world.windsurf = [
			undefined, // nothing cached at start
			{ sessionPercent: 10, weeklyPercent: 20 }, // first poll: new
			{ sessionPercent: 10, weeklyPercent: 20 }, // same figures
			{ sessionPercent: 10, weeklyPercent: 25, profileId: "ws", profileName: "Pro", sessionResetTimestamp: "2026-12-05T00:00:00Z", weeklyResetTimestamp: "2026-12-10T00:00:00Z" },
			{ sessionPercent: 11, weeklyPercent: 25 }, // session moved
			undefined, // nothing to read
			new Error("cache locked"),
		];
		await initializeCredentialIntegration();
		expect(world.updateUsageData).not.toHaveBeenCalled();

		for (let poll = 0; poll < 6; poll++) await vi.advanceTimersByTimeAsync(30_000);

		const stored = world.updateUsageData.mock.calls.map(([, data]) => [data.profileId, data.usage.sessionPercent, data.usage.weeklyPercent]);
		expect(stored).toEqual([
			["windsurf-local", 10, 20],
			["ws", 10, 25],
			["windsurf-local", 11, 25],
		]);
		expect(world.updateUsageData.mock.calls[1][1].usage).toMatchObject({
			sessionResetTimestamp: Date.parse("2026-12-05T00:00:00Z"),
			weeklyResetTimestamp: Date.parse("2026-12-10T00:00:00Z"),
		});
		expect(warn).toHaveBeenCalledWith("[CredentialIntegration] Failed to poll Windsurf usage:", expect.any(Error));
	});

	it("stores a polled usage when the manager holds Windsurf data without figures", async () => {
		world.usage.set("windsurf", {});
		world.windsurf = [undefined, { sessionPercent: 0, weeklyPercent: 0 }];
		await initializeCredentialIntegration();
		world.usage.set("windsurf", {});
		await vi.advanceTimersByTimeAsync(30_000);
		expect(world.updateUsageData).toHaveBeenCalledTimes(1);
	});

	it("goes on without polling when the cache cannot be read at start", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		world.windsurf = [new Error("no cache")];
		await initializeCredentialIntegration();
		await vi.advanceTimersByTimeAsync(60_000);
		expect(warn).toHaveBeenCalledWith("[CredentialIntegration] Failed to load Windsurf usage from cache:", expect.any(Error));
		expect(world.updateUsageData).not.toHaveBeenCalled();
	});
});

describe("start-up", () => {
	it("initializes the credential manager", async () => {
		await initializeCredentialIntegration();
		expect(world.initialize).toHaveBeenCalledTimes(1);
	});

	it("goes on with a credential manager that has no initialize step", async () => {
		world.initialize = undefined;
		await expect(initializeCredentialIntegration()).resolves.toBeUndefined();
	});

	it("passes on a failed initialization", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		world.initialize = vi.fn(async () => {
			throw new Error("profiles unreadable");
		});
		await expect(initializeCredentialIntegration()).rejects.toThrow("profiles unreadable");
		expect(error).toHaveBeenCalledWith("[CredentialIntegration] Failed to initialize credential integration:", expect.any(Error));
	});

	it("wires no event without a usage monitor, then fails on the cache read", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		world.monitor = null;
		await initializeCredentialIntegration();
		expect(world.initialize).toHaveBeenCalledTimes(1);
		expect(warn).toHaveBeenCalledWith("[CredentialIntegration] Failed to load Windsurf usage from cache:", expect.any(TypeError));
	});
});
