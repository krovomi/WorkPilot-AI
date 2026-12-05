/**
 * How Settings › Planner writes a schedule: its days and time or its cron
 * expression, and the next slots of what is being edited.
 */
import type { TFunction } from "i18next";
import type { ScheduleTrigger } from "../../../../shared/types";
import { nextCronSlot, parseCron } from "../../../../shared/utils/cron";
import { formatAppDate } from "../../../lib/date-format";

/** A date and time without seconds. */
export const SHORT: Intl.DateTimeFormatOptions = { dateStyle: "short", timeStyle: "short" };

/** The short name of day `day` of the week (0 is Sunday) in the app's language. */
export function dayName(day: number): string {
	// 2023-01-01 was a Sunday: day `d` of the week is January 1 + d.
	return formatAppDate(new Date(2023, 0, 1 + day), { weekday: "short" });
}

export function scheduleWhen(t: TFunction, trigger: ScheduleTrigger): string {
	return trigger.cron !== undefined
		? t("automations.summary.scheduleCron", { cron: trigger.cron })
		: t("automations.summary.schedule", {
				time: trigger.time,
				days: trigger.days.map(dayName).join(", "),
			});
}

/** The cron expression that fires at `time` (HH:MM) on `days`, or "" without a day. */
export function daysToCron(time: string, days: number[]): string {
	const [hour, minute] = time.split(":").map((part) => Number.parseInt(part, 10));
	if (days.length === 0 || Number.isNaN(hour) || Number.isNaN(minute)) return "";
	return `${minute} ${hour} * * ${[...days].sort((a, b) => a - b).join(",")}`;
}

/** The next `count` slots of a cron expression after `from`; [] when it does not parse or never fires. */
export function nextSlots(cron: string, count: number, from: Date = new Date()): Date[] {
	const schedule = parseCron(cron);
	if (!schedule) return [];
	const slots: Date[] = [];
	let after = from;
	while (slots.length < count) {
		const next = nextCronSlot(schedule, after);
		if (!next) break;
		slots.push(next);
		after = next;
	}
	return slots;
}
