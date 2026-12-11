/**
 * The cron grammar of the scheduled automations, on the cases the server's
 * tests run too (`cron-cases.json`): what parses, which minutes match, the
 * latest slot of the day and the next one.
 */
import { describe, expect, it } from "vitest";
import {
	type CronSchedule,
	lastCronSlotToday,
	nextCronSlot,
	normalizeCron,
	parseCron,
} from "../cron";
import cases from "./cron-cases.json";

const at = (local: string) => new Date(local);
const minute = (date: Date | null) =>
	date === null
		? null
		: `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}T${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;

const parsed = (text: string): CronSchedule => {
	const cron = parseCron(text);
	if (!cron) throw new Error(`invalid cron ${text}`);
	return cron;
};

describe("parseCron", () => {
	it.each(cases.valid)("accepts $cron", (item) => {
		const cron = parsed(item.cron);
		// A minute is a slot when the latest slot at or before it is itself.
		const isSlot = (time: string) => minute(lastCronSlotToday(cron, at(time))) === minute(at(time));
		for (const time of item.matches) expect(isSlot(time), time).toBe(true);
		for (const time of item.misses) expect(isSlot(time), time).toBe(false);
		if ("normal" in item) expect(normalizeCron(item.cron)).toBe(item.normal);
	});

	it.each(cases.invalid)("refuses %j", (text) => {
		expect(parseCron(text)).toBeNull();
	});

	it("refuses what is not a string", () => {
		expect(parseCron(undefined)).toBeNull();
		expect(parseCron(5)).toBeNull();
	});
});

describe("slots", () => {
	it.each(cases.next)("$cron after $after is $next", (item) => {
		expect(minute(nextCronSlot(parsed(item.cron), at(item.after)))).toBe(item.next);
	});

	it.each(cases.lastToday)("$cron at $now: latest slot $slot", (item) => {
		expect(minute(lastCronSlotToday(parsed(item.cron), at(item.now)))).toBe(item.slot);
	});
});
