import { describe, expect, it } from "vitest";
import {
	buildFlagMetadata,
	buildUnflagMetadata,
	MAX_FLAG_REASON,
} from "./task-flag";

describe("task flag", () => {
	it("flags with the date and a trimmed, bounded reason", () => {
		const now = new Date("2026-11-22T10:00:00.000Z");
		expect(buildFlagMetadata("  waiting for the client  ", now)).toEqual({
			flagged: true,
			flaggedAt: "2026-11-22T10:00:00.000Z",
			flaggedReason: "waiting for the client",
		});
		expect(buildFlagMetadata("x".repeat(MAX_FLAG_REASON + 10), now).flaggedReason).toHaveLength(
			MAX_FLAG_REASON,
		);
		expect(buildFlagMetadata().flaggedReason).toBeUndefined();
	});

	it("lifts the flag and clears why", () => {
		expect(buildUnflagMetadata()).toEqual({
			flagged: false,
			flaggedReason: undefined,
			flaggedAt: undefined,
		});
	});

});
