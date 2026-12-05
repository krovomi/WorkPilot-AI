// @vitest-environment node
/**
 * Which Claude account the app switches to: the score of each profile, the
 * priority order, thresholds, rate limits and predicted time-to-limit.
 * Profiles are signed in by a stored token, rate-limited by a real event.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
	ClaudeAutoSwitchSettings,
	ClaudeProfile,
} from "../../../shared/types";
import {
	calculateProfileScore,
	getBestAvailableProfile,
	getProfilesSortedByAvailability,
	shouldProactivelySwitch,
} from "../profile-scorer";

const HOUR = 3_600_000;

function profile(
	id: string,
	usage?: { session: number; weekly: number },
	extra: Partial<ClaudeProfile> = {},
): ClaudeProfile {
	return {
		id,
		name: id.toUpperCase(),
		isDefault: false,
		createdAt: new Date(),
		oauthToken: "enc:signed-in",
		usage: usage
			? {
					sessionUsagePercent: usage.session,
					weeklyUsagePercent: usage.weekly,
				}
			: undefined,
		...extra,
	} as ClaudeProfile;
}

function limited(
	p: ClaudeProfile,
	type: "session" | "weekly",
	resetInMs: number,
): ClaudeProfile {
	p.rateLimitEvents = [
		{
			type,
			hitAt: new Date(),
			resetAt: new Date(Date.now() + resetInMs),
			resetTimeString: "later",
		},
	];
	return p;
}

function signedOut(p: ClaudeProfile): ClaudeProfile {
	p.oauthToken = undefined;
	return p;
}

const settings: ClaudeAutoSwitchSettings = {
	enabled: true,
	proactiveSwapEnabled: true,
	sessionThreshold: 95,
	weeklyThreshold: 99,
	autoSwitchOnRateLimit: true,
	autoSwitchOnAuthFailure: false,
	usageCheckInterval: 30_000,
} as ClaudeAutoSwitchSettings;

beforeEach(() => {
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

describe("calculateProfileScore", () => {
	const base = {
		sessionPercent: 0,
		weeklyPercent: 0,
		isRateLimited: false,
		isAuthenticated: true,
	};

	it("gives an idle signed-in profile 130 and sinks a signed-out one", () => {
		expect(calculateProfileScore(base)).toBe(130);
		expect(calculateProfileScore({ ...base, isAuthenticated: false })).toBe(-870);
	});

	it("weighs weekly usage more than session usage", () => {
		expect(calculateProfileScore({ ...base, weeklyPercent: 50 })).toBe(90);
		expect(calculateProfileScore({ ...base, sessionPercent: 50 })).toBe(120);
	});

	it("penalises a weekly limit more than a session limit, less when it resets soon", () => {
		const session = calculateProfileScore({ ...base, isRateLimited: true });
		const weekly = calculateProfileScore({
			...base,
			isRateLimited: true,
			rateLimitType: "weekly",
		});
		expect(session).toBe(-70);
		expect(weekly).toBe(-370);
		const soon = calculateProfileScore({
			...base,
			isRateLimited: true,
			resetAt: new Date(Date.now() + 2 * HOUR),
		});
		const far = calculateProfileScore({
			...base,
			isRateLimited: true,
			resetAt: new Date(Date.now() + 100 * HOUR),
		});
		expect(soon).toBeCloseTo(-22, 0);
		expect(far).toBe(-70);
	});

	it("counts reserved capacity as usage", () => {
		expect(calculateProfileScore({ ...base, reservedCapacityPerHour: 10 })).toBe(120);
		expect(calculateProfileScore({ ...base, reservedCapacityPerHour: 0 })).toBe(130);
	});

	it("penalises fast consumption, unless the velocity is a guess", () => {
		const velocity = {
			sessionVelocity: 2,
			weeklyVelocity: 1,
			sampleCount: 5,
			confidence: "high" as const,
		};
		expect(calculateProfileScore({ ...base, velocity })).toBe(105);
		expect(
			calculateProfileScore({ ...base, velocity: { ...velocity, confidence: "low" } }),
		).toBe(130);
		expect(
			calculateProfileScore({
				...base,
				velocity: { ...velocity, sessionVelocity: -1, weeklyVelocity: 0 },
			}),
		).toBe(130);
	});

	it("penalises a profile predicted to hit its limit soon", () => {
		const at = (s: number | null, w: number | null) =>
			calculateProfileScore({
				...base,
				estimatedTimeToLimit: { sessionMinutesRemaining: s, weeklyMinutesRemaining: w },
			});
		expect(at(null, null)).toBe(130);
		expect(at(5, null)).toBe(80);
		expect(at(20, null)).toBe(110);
		expect(at(45, null)).toBe(130);
		expect(at(null, 10)).toBe(80);
		expect(at(null, 45)).toBe(110);
		expect(at(null, 90)).toBe(130);
	});
});

describe("getBestAvailableProfile", () => {
	it("returns null when every profile is excluded or locked", () => {
		expect(getBestAvailableProfile([], settings)).toBeNull();
		const profiles = [profile("a"), profile("b")];
		expect(
			getBestAvailableProfile(profiles, settings, "a", [], {
				lockedProfileIds: new Set(["b"]),
			}),
		).toBeNull();
	});

	it("follows the user's priority order among available profiles", () => {
		const profiles = [
			profile("a", { session: 0, weekly: 0 }),
			profile("b", { session: 50, weekly: 50 }),
			profile("c", { session: 10, weekly: 10 }),
		];
		expect(
			getBestAvailableProfile(profiles, settings, undefined, ["oauth-b", "oauth-a"])?.id,
		).toBe("b");
		// Profiles outside the list come after, best score first.
		expect(getBestAvailableProfile(profiles, settings, "b", ["oauth-b"])?.id).toBe("a");
	});

	it("skips signed-out, rate-limited and over-threshold profiles", () => {
		const profiles = [
			signedOut(profile("out")),
			limited(profile("limited"), "session", HOUR),
			profile("weekly", { session: 0, weekly: 99 }),
			profile("session", { session: 95, weekly: 0 }),
			profile("ok", { session: 90, weekly: 90 }),
		];
		const order = profiles.map((p) => `oauth-${p.id}`);
		expect(getBestAvailableProfile(profiles, settings, undefined, order)?.id).toBe("ok");
	});

	it("ignores a rate limit that already reset", () => {
		const profiles = [limited(profile("a"), "weekly", -HOUR), profile("b", { session: 50, weekly: 50 })];
		expect(getBestAvailableProfile(profiles, settings, undefined, ["oauth-a"])?.id).toBe("a");
	});

	it("falls back to the least bad profile when it may still work", () => {
		const profiles = [
			profile("over-weekly", { session: 0, weekly: 100 }),
			profile("over-session", { session: 97, weekly: 0 }),
		];
		expect(getBestAvailableProfile(profiles, settings)?.id).toBe("over-session");
	});

	it("returns null when every profile is truly unusable", () => {
		const profiles = [
			signedOut(profile("a")),
			limited(profile("b", { session: 100, weekly: 100 }), "weekly", 200 * HOUR),
		];
		expect(getBestAvailableProfile(profiles, settings)).toBeNull();
	});

	it("uses velocity, time-to-limit and reserved capacity to break ties", () => {
		const profiles = [profile("fast", { session: 10, weekly: 10 }), profile("calm", { session: 10, weekly: 10 })];
		const best = getBestAvailableProfile(profiles, settings, undefined, [], {
			getVelocity: (id) =>
				id === "fast"
					? { sessionVelocity: 3, weeklyVelocity: 1, sampleCount: 9, confidence: "high" }
					: undefined,
			getTimeToLimit: (id) =>
				id === "fast" ? { sessionMinutesRemaining: 4, weeklyMinutesRemaining: null } : undefined,
			getReservedCapacity: (id) => (id === "fast" ? 5 : 0),
		});
		expect(best?.id).toBe("calm");
	});

	it("explains each candidate when DEBUG is on", async () => {
		vi.resetModules();
		vi.stubEnv("DEBUG", "true");
		try {
			const scorer = await import("../profile-scorer");
			const warn = vi.mocked(console.warn);
			warn.mockClear();
			scorer.getBestAvailableProfile(
				[profile("a", { session: 1, weekly: 2 }), profile("b")],
				settings,
				undefined,
				["oauth-a"],
				{
					getVelocity: () => ({
						sessionVelocity: 1,
						weeklyVelocity: 0.5,
						sampleCount: 3,
						confidence: "medium",
					}),
					getReservedCapacity: (id) => (id === "a" ? 3 : 0),
				},
			);
			const logs = JSON.stringify(warn.mock.calls);
			expect(logs).toContain("session=1%, weekly=2%");
			expect(logs).toContain("not in list (Infinity)");
			expect(logs).toContain("Reserved capacity:");
			expect(logs).toContain("1.00%/min");
		} finally {
			vi.unstubAllEnvs();
			vi.resetModules();
		}
	});
});

describe("shouldProactivelySwitch", () => {
	const other = profile("other", { session: 0, weekly: 0 });

	it("does nothing when disabled or when usage is unknown", () => {
		const hot = profile("me", { session: 99, weekly: 99 });
		expect(shouldProactivelySwitch(hot, [hot, other], { ...settings, enabled: false })).toEqual({
			shouldSwitch: false,
		});
		const unknown = profile("me");
		expect(shouldProactivelySwitch(unknown, [unknown, other], settings)).toEqual({
			shouldSwitch: false,
		});
	});

	it("switches at the weekly threshold, then at the session threshold", () => {
		const weekly = profile("me", { session: 0, weekly: 99 });
		const result = shouldProactivelySwitch(weekly, [weekly, other], settings);
		expect(result).toMatchObject({ shouldSwitch: true, suggestedProfile: other });
		expect(result.reason).toContain("Weekly usage at 99%");

		const session = profile("me", { session: 96, weekly: 0 });
		expect(shouldProactivelySwitch(session, [session, other], settings).reason).toContain(
			"Session usage at 96%",
		);
	});

	it("stays when the threshold is reached but nothing better exists", () => {
		const me = profile("me", { session: 96, weekly: 99 });
		const nobody = signedOut(profile("nobody"));
		expect(shouldProactivelySwitch(me, [me, nobody], settings)).toEqual({ shouldSwitch: false });
	});

	it("switches early on a confident prediction of the session or weekly limit", () => {
		const me = profile("me", { session: 50, weekly: 50 });
		const velocity = {
			sessionVelocity: 4.24,
			weeklyVelocity: 0.31,
			sampleCount: 9,
			confidence: "high" as const,
		};
		const session = shouldProactivelySwitch(me, [me, other], settings, [], velocity, {
			sessionMinutesRemaining: 3.4,
			weeklyMinutesRemaining: null,
		});
		expect(session.reason).toBe(
			"Predicted to hit session limit in ~3 min (velocity: 4.2%/min)",
		);
		const weekly = shouldProactivelySwitch(me, [me, other], settings, [], velocity, {
			sessionMinutesRemaining: 60,
			weeklyMinutesRemaining: 12,
		});
		expect(weekly.reason).toBe("Predicted to hit weekly limit in ~12 min (velocity: 0.3%/min)");
	});

	it("ignores a guess, a distant limit, or a prediction with no target", () => {
		const me = profile("me", { session: 50, weekly: 50 });
		const sure = {
			sessionVelocity: 1,
			weeklyVelocity: 1,
			sampleCount: 9,
			confidence: "high" as const,
		};
		const soon = { sessionMinutesRemaining: 1, weeklyMinutesRemaining: 1 };
		expect(
			shouldProactivelySwitch(me, [me, other], settings, [], { ...sure, confidence: "low" }, soon)
				.shouldSwitch,
		).toBe(false);
		expect(shouldProactivelySwitch(me, [me, other], settings, [], sure).shouldSwitch).toBe(false);
		expect(
			shouldProactivelySwitch(me, [me, other], settings, [], sure, {
				sessionMinutesRemaining: 30,
				weeklyMinutesRemaining: 120,
			}).shouldSwitch,
		).toBe(false);
		const nobody = signedOut(profile("nobody"));
		expect(shouldProactivelySwitch(me, [me, nobody], settings, [], sure, soon).shouldSwitch).toBe(
			false,
		);
	});
});

describe("getProfilesSortedByAvailability", () => {
	it("puts signed-in, unlimited, then least-used profiles first", () => {
		const sorted = getProfilesSortedByAvailability([
			signedOut(profile("out")),
			limited(profile("late"), "weekly", 10 * HOUR),
			limited(profile("soon"), "session", HOUR),
			profile("busy", { session: 10, weekly: 60 }),
			profile("idle", { session: 0, weekly: 10 }),
			profile("idle-session", { session: 5, weekly: 10 }),
		]);
		expect(sorted.map((p) => p.id)).toEqual([
			"idle",
			"idle-session",
			"busy",
			"soon",
			"late",
			"out",
		]);
	});
});
