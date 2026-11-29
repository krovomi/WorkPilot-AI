// @vitest-environment node
/** The short lock that keeps two operations from picking the same profile, and the usage velocity per profile. */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getProfileSelectionLock, resetProfileSelectionLock } from "../profile-selection-lock";
import { getVelocityTracker, resetVelocityTracker } from "../velocity-tracker";

const MINUTE = 60_000;

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"] });
	vi.setSystemTime(new Date(2026, 10, 20, 9, 0));
	resetProfileSelectionLock();
	resetVelocityTracker();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("profile selection lock", () => {
	it("lets one operation hold a profile until it releases it", () => {
		const lock = getProfileSelectionLock();
		expect(lock.tryAcquire("p1", "task-a")).toBe(true);
		expect(lock.tryAcquire("p1", "task-b")).toBe(false);
		expect(lock.isLocked("p1")).toBe(true);
		lock.tryAcquire("p2", "task-b");
		expect(lock.getLockedProfileIds()).toEqual(new Set(["p1", "p2"]));
		lock.release("p1");
		expect(lock.isLocked("p1")).toBe(false);
		resetProfileSelectionLock();
		expect(lock.getLockedProfileIds().size).toBe(0);
	});

	it("drops a lock nobody released after thirty seconds", () => {
		const lock = getProfileSelectionLock();
		lock.tryAcquire("p1", "task-a");
		vi.setSystemTime(Date.now() + 30_000);
		expect(lock.isLocked("p1")).toBe(true);
		vi.setSystemTime(Date.now() + 1);
		expect(lock.isLocked("p1")).toBe(false);
		expect(lock.tryAcquire("p1", "task-b")).toBe(true);
	});
});

describe("velocity tracker", () => {
	function record(profileId: string, session: number, weekly: number, afterMs = MINUTE): void {
		vi.setSystemTime(Date.now() + afterMs);
		getVelocityTracker().recordDataPoint(profileId, session, weekly);
	}

	it("ignores readings taken too close together", () => {
		const tracker = getVelocityTracker();
		expect(tracker.getEstimatedTimeToLimit("p", 95, 95)).toEqual({
			sessionMinutesRemaining: null,
			weeklyMinutesRemaining: null,
		});
		record("p", 10, 10, 0);
		record("p", 20, 20, 10_000);
		expect(tracker.getVelocity("p")).toEqual({
			sessionVelocity: 0,
			weeklyVelocity: 0,
			sampleCount: 2,
			confidence: "low",
		});
	});

	it("keeps the ten newest readings and grows confident with more of them", () => {
		const tracker = getVelocityTracker();
		for (let i = 0; i <= 12; i++) record("p", i * 2, i);
		const velocity = tracker.getVelocity("p");
		expect(velocity).toEqual({
			sessionVelocity: 2,
			weeklyVelocity: 1,
			sampleCount: 10,
			confidence: "high",
		});
		// 24 % used at 2 %/min: 71 % left to a 95 % threshold is 35.5 minutes.
		expect(tracker.getEstimatedTimeToLimit("p", 95, 12)).toEqual({
			sessionMinutesRemaining: 35.5,
			weeklyMinutesRemaining: null,
		});
		tracker.clearProfile("p");
		expect(tracker.getVelocity("p").sampleCount).toBe(0);
	});

	it("is less sure with fewer readings, and estimates the weekly limit too", () => {
		const tracker = getVelocityTracker();
		record("p", 10, 50);
		record("p", 10, 51);
		expect(tracker.getVelocity("p").confidence).toBe("low");
		record("p", 10, 52);
		expect(tracker.getVelocity("p")).toMatchObject({ weeklyVelocity: 1, confidence: "medium" });
		expect(tracker.getEstimatedTimeToLimit("p", 95, 90)).toEqual({
			sessionMinutesRemaining: null,
			weeklyMinutesRemaining: 38,
		});
	});

	it("rejects readings that are not a percentage", () => {
		const tracker = getVelocityTracker();
		for (const [s, w] of [
			[Number.NaN, 1],
			[1, Number.POSITIVE_INFINITY],
			[-1, 1],
			[101, 1],
			[1, -1],
			[1, 101],
		]) {
			tracker.recordDataPoint("p", s, w);
		}
		expect(tracker.getVelocity("p").sampleCount).toBe(0);
	});
});
