/**
 * Usage window labels and reset times: a label the backend sends as a key is
 * translated (or replaced by the default when the key is unknown), an older
 * English label is mapped, anything else gets the localized default; a reset
 * time reads in hours under a day and in days beyond, and nothing for a past,
 * missing or invalid date.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { formatTimeRemaining, localizeUsageWindowLabel } from "../format-time";

const known: Record<string, string> = {
	"common:usage.sessionDefault": "Session",
	"common:usage.window5Hour": "5-hour window (fr)",
};
const t = (key: string, params?: Record<string, unknown>) =>
	params ? `${key} ${JSON.stringify(params)}` : (known[key] ?? key);

describe("usage window labels", () => {
	it("translates a key the backend sends, or uses the default for an unknown key", () => {
		expect(localizeUsageWindowLabel("common:usage.window5Hour", t)).toBe("5-hour window (fr)");
		expect(localizeUsageWindowLabel("common:usage.nope", t)).toBe("Session");
		expect(localizeUsageWindowLabel(undefined, t)).toBe("Session");
	});

	it("maps an older English label, keeping it when its key has no text", () => {
		expect(localizeUsageWindowLabel("5-hour window", t)).toBe("5-hour window (fr)");
		expect(localizeUsageWindowLabel("Weekly quota", t)).toBe("Weekly quota");
	});

	it("never shows a raw label it does not know", () => {
		expect(localizeUsageWindowLabel("Some new window", t, "common:usage.sessionDefault")).toBe("Session");
	});
});

describe("time before a reset", () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date("2026-11-29T12:00:00Z"));
	});
	afterEach(() => vi.useRealTimers());

	it("is nothing for a missing, invalid or past date", () => {
		expect(formatTimeRemaining(undefined, t)).toBeUndefined();
		expect(formatTimeRemaining("not a date", t)).toBeUndefined();
		expect(formatTimeRemaining("2026-11-29T11:00:00Z", t)).toBeUndefined();
	});

	it("reads in hours under a day and in days beyond, with the keys given", () => {
		expect(formatTimeRemaining("2026-11-29T14:30:00Z", t)).toBe('common:usage.resetsInHours {"hours":2,"minutes":30}');
		expect(formatTimeRemaining("2026-12-02T17:00:00Z", t)).toBe('common:usage.resetsInDays {"days":3,"hours":5}');
		expect(formatTimeRemaining("2026-12-02T17:00:00Z", t, { daysKey: "x:days" })).toBe('x:days {"days":3,"hours":5}');
	});
});
