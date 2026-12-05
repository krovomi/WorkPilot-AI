/** The planner's settings as the app reads them: a slider step, else the default; on unless turned off. */
import { describe, expect, it } from "vitest";
import { DEFAULT_CHECK_SECONDS, schedulerAutoStart, schedulerCheckSeconds } from "../scheduler-settings";

describe("planner settings", () => {
	it("keeps an interval of the slider and falls back to the default otherwise", () => {
		expect(schedulerCheckSeconds(5)).toBe(5);
		expect(schedulerCheckSeconds(120)).toBe(120);
		for (const bad of [undefined, "30", 0, 7, 125, 2.5, -5]) {
			expect(schedulerCheckSeconds(bad)).toBe(DEFAULT_CHECK_SECONDS);
		}
	});

	it("starts with the app unless the person turned it off", () => {
		expect(schedulerAutoStart(undefined)).toBe(true);
		expect(schedulerAutoStart(true)).toBe(true);
		expect(schedulerAutoStart(false)).toBe(false);
	});
});
