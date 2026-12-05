/**
 * Which Claude account a run uses once limits are known: the swap to another
 * account when the active one is limited or full, the environment handed to
 * the run, and the limit, billing and error details sent to the UI.
 */
import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

interface Profile {
	id: string;
	name: string;
	usage?: { weeklyUsagePercent?: number };
}

const h = vi.hoisted(() => ({
	profiles: {} as Record<string, { id: string; name: string; usage?: { weeklyUsagePercent?: number } }>,
	active: "a",
	limited: new Set<string>(),
	best: null as string | null,
	envs: {} as Record<string, Record<string, string>>,
	recordFails: false,
	recorded: [] as [string, string][],
	locked: new Set<string>(),
	released: [] as string[],
	monitor: null as unknown,
	monitorMissing: false,
}));

vi.mock("../claude-profile-manager", () => ({
	getClaudeProfileManager: () => ({
		getActiveProfile: () => h.profiles[h.active],
		getProfile: (id: string) => h.profiles[id],
		setActiveProfile: (id: string) => {
			h.active = id;
		},
		isProfileRateLimited: (id: string) =>
			h.limited.has(id) ? { limited: true, type: "session", resetAt: "soon" } : { limited: false },
		getBestAvailableProfile: (excluding: string) => (h.best && h.best !== excluding ? h.profiles[h.best] : null),
		getProfileEnv: (id: string) => h.envs[id] ?? {},
		getActiveProfileEnv: () => ({ CLAUDE_CONFIG_DIR: `/profiles/${h.active}` }),
		recordRateLimitEvent: (id: string, reset: string) => {
			if (h.recordFails) throw new Error("profiles file locked");
			h.recorded.push([id, reset]);
		},
	}),
}));

vi.mock("../claude-profile/profile-selection-lock", () => ({
	getProfileSelectionLock: () => ({
		tryAcquire: (id: string) => !h.locked.has(id),
		release: (id: string) => h.released.push(id),
	}),
}));

vi.mock("../claude-profile/usage-monitor", () => ({
	getUsageMonitor: () => {
		if (h.monitorMissing) throw new Error("usage monitor not started");
		return h.monitor;
	},
}));

import {
	createSDKRateLimitInfo,
	detectBillingFailure,
	detectRateLimit,
	ensureCleanProfileEnv,
	getBestAvailableProfileEnv,
	getProfileEnv,
} from "../rate-limit-detector";

class Monitor extends EventEmitter {
	answer: () => Promise<unknown> = async () => null;
	getAllProfilesUsage(force: boolean) {
		expect(force).toBe(true);
		return this.answer();
	}
}

let monitor: Monitor;
const settle = () => new Promise((resolve) => setImmediate(resolve));

function profile(id: string, name: string, weeklyUsagePercent?: number): Profile {
	const p: Profile = { id, name, usage: weeklyUsagePercent === undefined ? undefined : { weeklyUsagePercent } };
	h.profiles[id] = p;
	return p;
}

beforeEach(() => {
	h.profiles = {};
	profile("a", "Work");
	profile("b", "Personal");
	h.active = "a";
	h.limited = new Set();
	h.best = null;
	h.envs = {
		a: { CLAUDE_CONFIG_DIR: "/profiles/a", CLAUDE_CODE_OAUTH_TOKEN: "sk-test-0000-fake-oauth" },
		b: { CLAUDE_CONFIG_DIR: "/profiles/b" },
	};
	h.recordFails = false;
	h.recorded = [];
	h.locked = new Set();
	h.released = [];
	monitor = new Monitor();
	h.monitor = monitor;
	h.monitorMissing = false;
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.stubEnv("DEBUG", undefined);
});

afterEach(() => {
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

describe("the account a run uses", () => {
	it("stays the active one when it is neither limited nor full, with its own token", () => {
		profile("a", "Work", 80);
		expect(getBestAvailableProfileEnv()).toEqual({
			env: h.envs.a,
			profileId: "a",
			profileName: "Work",
			wasSwapped: false,
		});
		expect(console.warn).toHaveBeenCalledWith("[RateLimitDetector] Agent process env:", {
			profileId: "a",
			profileName: "Work",
			CLAUDE_CONFIG_DIR: "/profiles/a",
			hasOAuthToken: true,
			tokenFingerprint: "sk-test-...auth",
		});
	});

	it("switches to the best other account when the active one is rate limited, and refreshes the usage shown", async () => {
		h.limited.add("a");
		h.best = "b";
		const usage = {
			fetchedAt: "now",
			allProfiles: [
				{ profileId: "a", profileName: "Work", isActive: false },
				{
					profileId: "b",
					profileName: "Personal",
					profileEmail: "p@example.com",
					isActive: true,
					sessionPercent: 10,
					weeklyPercent: 20,
					sessionResetTimestamp: 1,
					weeklyResetTimestamp: 2,
					needsReauthentication: false,
				},
			],
		};
		monitor.answer = async () => usage;
		const events: [string, unknown][] = [];
		monitor.on("usage-updated", (u) => events.push(["usage-updated", u]));
		monitor.on("all-profiles-usage-updated", (u) => events.push(["all", u]));

		expect(getBestAvailableProfileEnv()).toEqual({
			env: { CLAUDE_CONFIG_DIR: "/profiles/b", CLAUDE_CODE_OAUTH_TOKEN: "" },
			profileId: "b",
			profileName: "Personal",
			wasSwapped: true,
			swapReason: "rate_limited",
			originalProfile: { id: "a", name: "Work" },
		});
		expect(h.active).toBe("b");
		expect(h.released).toEqual(["b"]);

		await settle();
		expect(events).toEqual([
			[
				"usage-updated",
				{
					profileId: "b",
					profileName: "Personal",
					profileEmail: "p@example.com",
					sessionPercent: 10,
					weeklyPercent: 20,
					sessionResetTimestamp: 1,
					weeklyResetTimestamp: 2,
					fetchedAt: "now",
					needsReauthentication: false,
				},
			],
			["all", usage],
		]);
	});

	it("switches when the active account has used its whole week, logging the steps in debug", async () => {
		vi.stubEnv("DEBUG", "true");
		profile("a", "Work", 100);
		h.best = "b";
		monitor.answer = async () => ({ fetchedAt: "now", allProfiles: [] });
		const events: string[] = [];
		monitor.on("usage-updated", () => events.push("usage-updated"));
		monitor.on("all-profiles-usage-updated", () => events.push("all"));

		expect(getBestAvailableProfileEnv()).toMatchObject({ profileId: "b", swapReason: "at_capacity" });
		expect(console.warn).toHaveBeenCalledWith("[RateLimitDetector] Active profile needs swap:", expect.objectContaining({ weeklyUsage: 100 }));
		expect(console.warn).toHaveBeenCalledWith("[RateLimitDetector] Using alternative profile:", expect.objectContaining({ reason: "at_capacity" }));
		await settle();
		expect(events).toEqual(["all"]);
	});

	it("still switches when the usage cannot be refreshed", async () => {
		h.limited.add("a");
		h.best = "b";
		monitor.answer = async () => {
			throw new Error("offline");
		};
		expect(getBestAvailableProfileEnv().wasSwapped).toBe(true);
		await settle();
		expect(console.warn).toHaveBeenCalledWith("[RateLimitDetector] Failed to refresh usage after swap:", expect.any(Error));

		h.active = "a";
		monitor.answer = async () => null;
		const emitted = vi.spyOn(monitor, "emit");
		expect(getBestAvailableProfileEnv().wasSwapped).toBe(true);
		await settle();
		expect(emitted).not.toHaveBeenCalled();

		h.active = "a";
		h.monitorMissing = true;
		expect(getBestAvailableProfileEnv().wasSwapped).toBe(true);
		expect(console.warn).toHaveBeenCalledWith("[RateLimitDetector] Could not trigger usage refresh:", expect.any(Error));
	});

	it("keeps the limited account when no other is free, or another run is taking it", () => {
		vi.stubEnv("DEBUG", "true");
		h.limited.add("a");
		h.envs.a = { CLAUDE_CONFIG_DIR: "/profiles/a" };
		expect(getBestAvailableProfileEnv()).toEqual({
			env: { CLAUDE_CONFIG_DIR: "/profiles/a", CLAUDE_CODE_OAUTH_TOKEN: "" },
			profileId: "a",
			profileName: "Work",
			wasSwapped: false,
		});
		expect(console.warn).toHaveBeenCalledWith(
			"[RateLimitDetector] No alternative profile available, using rate-limited/at-capacity profile",
		);
		expect(console.warn).toHaveBeenCalledWith(
			"[RateLimitDetector] Agent process env:",
			expect.objectContaining({ hasOAuthToken: false, tokenFingerprint: "(none)" }),
		);

		h.best = "b";
		h.locked.add("b");
		expect(getBestAvailableProfileEnv().profileId).toBe("a");
		expect(h.active).toBe("a");
	});

	it("is read for a given account or the active one", () => {
		expect(getProfileEnv("b")).toEqual({ CLAUDE_CONFIG_DIR: "/profiles/b" });
		expect(getProfileEnv()).toEqual({ CLAUDE_CONFIG_DIR: "/profiles/a" });
	});
});

describe("the environment of a run", () => {
	it("drops an inherited token only when the account folder comes without one", () => {
		expect(ensureCleanProfileEnv({ CLAUDE_CONFIG_DIR: "/p" })).toEqual({ CLAUDE_CONFIG_DIR: "/p", CLAUDE_CODE_OAUTH_TOKEN: "" });
		const withToken = { CLAUDE_CONFIG_DIR: "/p", CLAUDE_CODE_OAUTH_TOKEN: "sk-test-0000" };
		expect(ensureCleanProfileEnv(withToken)).toBe(withToken);
		expect(ensureCleanProfileEnv({})).toEqual({});
	});
});

describe("a rate limit", () => {
	it("is recorded for the active account, and found even when recording fails", () => {
		h.best = "b";
		const long = `Limit reached · resets 3pm (Europe/Paris)\n${"x".repeat(600)}`;
		const detection = detectRateLimit(long);
		expect(detection).toMatchObject({ isRateLimited: true, resetTime: "3pm (Europe/Paris)", profileId: "a", suggestedProfile: { id: "b", name: "Personal" } });
		expect(detection.originalError).toHaveLength(500 + "... (truncated)".length);
		expect(h.recorded).toEqual([["a", "3pm (Europe/Paris)"]]);

		h.recordFails = true;
		expect(detectRateLimit("Limit reached · resets 3pm", "b").profileId).toBe("b");
		expect(console.error).toHaveBeenCalledWith("[RateLimitDetector] Failed to record rate limit event:", expect.any(Error));
	});

	it("is described to the UI with its account, the suggested one and the context", () => {
		const detection = detectRateLimit("Limit reached · resets Dec 17 at 6am");
		const info = createSDKRateLimitInfo("roadmap", detection, { projectId: "p1", taskId: "t1" });
		expect(info).toMatchObject({
			source: "roadmap",
			projectId: "p1",
			taskId: "t1",
			resetTime: "Dec 17 at 6am",
			limitType: "weekly",
			profileId: "a",
			profileName: "Work",
		});
		expect(info.detectedAt).toBeInstanceOf(Date);

		expect(createSDKRateLimitInfo("other", { isRateLimited: true })).toMatchObject({ profileId: "a", profileName: "Work" });
		expect(createSDKRateLimitInfo("task", { isRateLimited: true, profileId: "b" })).toMatchObject({ profileId: "b", profileName: "Personal" });
	});
});

describe("a billing failure", () => {
	it("is not one when the output is an authentication error", () => {
		expect(detectBillingFailure("API Error: 401 and insufficient credits")).toEqual({ isBillingFailure: false });
	});

	it("gets a general message when its kind is not recognised", () => {
		expect(detectBillingFailure("monthly usage quota exceeded", "b")).toMatchObject({
			isBillingFailure: true,
			profileId: "b",
			failureType: "unknown",
			message: expect.stringContaining("A billing issue was detected"),
		});
	});
});
