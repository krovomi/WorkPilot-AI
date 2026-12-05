// @vitest-environment node
/** Reading Claude's /usage output and its "resets …" times, and the rate limit record built on them. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeProfile } from "../../../shared/types";
import {
	clearRateLimitEvents,
	isProfileRateLimited,
	recordRateLimitEvent,
} from "../rate-limit-manager";
import { classifyRateLimitType, parseResetTime, parseUsageOutput } from "../usage-parser";

// Friday 20 November 2026, 14:30 local time.
const NOW = new Date(2026, 10, 20, 14, 30);

beforeEach(() => {
	vi.useFakeTimers();
	vi.setSystemTime(NOW);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("parseResetTime", () => {
	it("reads a date with a time", () => {
		expect(parseResetTime("Dec 17 at 6am (Europe/Oslo)")).toEqual(new Date(2026, 11, 17, 6, 0));
		expect(parseResetTime("Nov 21, 10:59am")).toEqual(new Date(2026, 10, 21, 10, 59));
		expect(parseResetTime("Nov 21 12:15pm")).toEqual(new Date(2026, 10, 21, 12, 15));
	});

	it("moves a past date to next year", () => {
		expect(parseResetTime("Jan 3 at 12am")).toEqual(new Date(2027, 0, 3, 0, 0));
	});

	it("keeps the current month for an unknown month name", () => {
		expect(parseResetTime("Foo 25")).toEqual(new Date(2026, 10, 25, 0, 0));
	});

	it("reads a time today, or tomorrow when it already passed", () => {
		expect(parseResetTime("11:59pm (America/Sao_Paulo)")).toEqual(new Date(2026, 10, 20, 23, 59));
		expect(parseResetTime("9am")).toEqual(new Date(2026, 10, 21, 9, 0));
	});

	it("guesses five hours for a session, a week for a weekly limit", () => {
		expect(parseResetTime("soon").getTime() - NOW.getTime()).toBe(5 * 3_600_000);
		expect(parseResetTime("next week").getTime() - NOW.getTime()).toBe(7 * 24 * 3_600_000);
	});
});

describe("classifyRateLimitType", () => {
	it("calls a reset with a date or 'week' weekly, otherwise session", () => {
		expect(classifyRateLimitType("Dec 17 at 6am")).toBe("weekly");
		expect(classifyRateLimitType("next week")).toBe("weekly");
		expect(classifyRateLimitType("11:59pm")).toBe("session");
	});
});

describe("parseUsageOutput", () => {
	it("reads session, weekly and Opus usage", () => {
		const output = [
			"Current session ████▌ 9% used",
			"Resets 11:59pm (America/Sao_Paulo)",
			"Current week (all models) 79% used",
			"Resets Nov 1, 10:59am",
			"Current week (Opus) 3% used",
		].join("\n");
		expect(parseUsageOutput(output)).toEqual({
			sessionUsagePercent: 9,
			sessionResetTime: "11:59pm (America/Sao_Paulo)",
			weeklyUsagePercent: 79,
			weeklyResetTime: "Nov 1, 10:59am",
			opusUsagePercent: 3,
			lastUpdated: NOW,
		});
	});

	it("leaves zeros for sections without a percentage or of an unknown kind", () => {
		const usage = parseUsageOutput("Current session no data\nCurrent month 50% used");
		expect(usage.sessionUsagePercent).toBe(0);
		expect(usage.weeklyUsagePercent).toBe(0);
		expect(usage.opusUsagePercent).toBeUndefined();
		expect(parseUsageOutput("Current session 4% used").sessionResetTime).toBe("");
	});
});

describe("rate limit events", () => {
	function profile(): ClaudeProfile {
		return { id: "p", name: "P", isDefault: false, createdAt: NOW } as ClaudeProfile;
	}

	it("records the newest event first and keeps ten", () => {
		const p = profile();
		for (let i = 0; i < 12; i++) recordRateLimitEvent(p, `${(i % 11) + 1}pm`);
		const latest = recordRateLimitEvent(p, "Dec 17 at 6am");
		expect(latest).toMatchObject({ type: "weekly", resetTimeString: "Dec 17 at 6am" });
		expect(p.rateLimitEvents).toHaveLength(10);
		expect(p.rateLimitEvents?.[0]).toBe(latest);
	});

	it("is limited until the latest reset passes, then not", () => {
		const p = profile();
		expect(isProfileRateLimited(p)).toEqual({ limited: false });
		recordRateLimitEvent(p, "4pm");
		expect(isProfileRateLimited(p)).toEqual({
			limited: true,
			type: "session",
			resetAt: new Date(2026, 10, 20, 16, 0),
		});
		vi.setSystemTime(new Date(2026, 10, 20, 16, 1));
		expect(isProfileRateLimited(p)).toEqual({ limited: false });
		clearRateLimitEvents(p);
		expect(p.rateLimitEvents).toEqual([]);
	});
});
