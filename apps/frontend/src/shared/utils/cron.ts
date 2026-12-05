/**
 * Five-field cron expressions for the scheduled automations (the « Planner »
 * page): `minute hour day-of-month month day-of-week`, in local time.
 *
 * Each field takes `*`, a number, a range `a-b`, a step `*\/n`, `a-b/n` or
 * `a/n`, and comma lists of those. Day of week runs 0-7, Sunday being 0 or 7.
 * No names (`MON`, `JAN`) and no `@daily`: one spelling, the one the page
 * teaches. As in every cron since Vixie's, when both the day of month and the
 * day of week are restricted, a day matching either one is a match.
 *
 * The server checks the same grammar (`shared_features/automations/cron.py`);
 * `cron-cases.json` holds the cases both test suites run.
 */

export const CRON_MAX_LENGTH = 100;

interface FieldSpec {
	min: number;
	max: number;
}

const FIELDS: readonly FieldSpec[] = [
	{ min: 0, max: 59 },
	{ min: 0, max: 23 },
	{ min: 1, max: 31 },
	{ min: 1, max: 12 },
	{ min: 0, max: 7 },
];

const NUMBER = /^\d{1,2}$/;

export interface CronSchedule {
	minutes: ReadonlySet<number>;
	hours: ReadonlySet<number>;
	daysOfMonth: ReadonlySet<number>;
	months: ReadonlySet<number>;
	/** 0 = Sunday … 6 = Saturday (a 7 is folded into 0). */
	daysOfWeek: ReadonlySet<number>;
	/** Whether the field was `*` (or `*` with a step of 1): unrestricted. */
	anyDayOfMonth: boolean;
	anyDayOfWeek: boolean;
}

function parseNumber(text: string, spec: FieldSpec): number | null {
	if (!NUMBER.test(text)) return null;
	const value = Number(text);
	return value >= spec.min && value <= spec.max ? value : null;
}

function parseField(text: string, spec: FieldSpec): Set<number> | null {
	const values = new Set<number>();
	for (const part of text.split(",")) {
		const [range, stepText, extra] = part.split("/");
		if (extra !== undefined) return null;
		let step = 1;
		if (stepText !== undefined) {
			if (!NUMBER.test(stepText) || Number(stepText) < 1) return null;
			step = Number(stepText);
		}
		let start: number;
		let end: number;
		if (range === "*") {
			start = spec.min;
			end = spec.max;
		} else if (range.includes("-")) {
			const [from, to, more] = range.split("-");
			if (more !== undefined) return null;
			const a = parseNumber(from, spec);
			const b = parseNumber(to, spec);
			if (a === null || b === null || a > b) return null;
			start = a;
			end = b;
		} else {
			const a = parseNumber(range, spec);
			if (a === null) return null;
			start = a;
			// `5/15` is "from 5, every 15"; a bare `5` is 5 alone.
			end = stepText === undefined ? a : spec.max;
		}
		for (let value = start; value <= end; value += step) values.add(value);
	}
	return values;
}

/** The parsed expression, or null when it is not one this grammar accepts. */
export function parseCron(expression: unknown): CronSchedule | null {
	if (typeof expression !== "string") return null;
	const text = expression.trim();
	if (!text || text.length > CRON_MAX_LENGTH) return null;
	const parts = text.split(/\s+/);
	if (parts.length !== FIELDS.length) return null;
	const sets: Set<number>[] = [];
	for (let index = 0; index < FIELDS.length; index++) {
		const set = parseField(parts[index], FIELDS[index]);
		if (!set) return null;
		sets.push(set);
	}
	const [minutes, hours, daysOfMonth, months, rawDays] = sets;
	const daysOfWeek = new Set([...rawDays].map((day) => day % 7));
	const unrestricted = (field: string) => field === "*" || field === "*/1";
	return {
		minutes,
		hours,
		daysOfMonth,
		months,
		daysOfWeek,
		anyDayOfMonth: unrestricted(parts[2]),
		anyDayOfWeek: unrestricted(parts[4]),
	};
}

/** The expression in its normal spelling: trimmed, single spaces. */
export function normalizeCron(expression: string): string {
	return expression.trim().split(/\s+/).join(" ");
}

/** Whether the local calendar day of `date` is one of the schedule's days. */
export function cronMatchesDay(cron: CronSchedule, date: Date): boolean {
	if (!cron.months.has(date.getMonth() + 1)) return false;
	const dom = cron.daysOfMonth.has(date.getDate());
	const dow = cron.daysOfWeek.has(date.getDay());
	if (cron.anyDayOfMonth && cron.anyDayOfWeek) return true;
	if (cron.anyDayOfMonth) return dow;
	if (cron.anyDayOfWeek) return dom;
	return dom || dow;
}

/** Whether the local minute of `date` is a slot of the schedule. */
export function cronMatches(cron: CronSchedule, date: Date): boolean {
	return (
		cron.minutes.has(date.getMinutes()) &&
		cron.hours.has(date.getHours()) &&
		cronMatchesDay(cron, date)
	);
}

function sorted(set: ReadonlySet<number>): number[] {
	return [...set].sort((a, b) => a - b);
}

/**
 * The latest slot at or before `now`, on the same local day; null when the
 * day has none yet. A missed day is not made up: that is what the rule says
 * it does when the app was closed.
 */
export function lastCronSlotToday(cron: CronSchedule, now: Date): Date | null {
	if (!cronMatchesDay(cron, now)) return null;
	const hours = sorted(cron.hours).reverse();
	const minutes = sorted(cron.minutes).reverse();
	for (const hour of hours) {
		if (hour > now.getHours()) continue;
		for (const minute of minutes) {
			if (hour === now.getHours() && minute > now.getMinutes()) continue;
			const slot = new Date(now);
			slot.setHours(hour, minute, 0, 0);
			return slot;
		}
	}
	return null;
}

/** Days a search looks ahead before deciding the schedule never fires (31 February). */
const SEARCH_DAYS = 366 * 5;

/** The first slot strictly after `after`; null when there is none in five years. */
export function nextCronSlot(cron: CronSchedule, after: Date): Date | null {
	const hours = sorted(cron.hours);
	const minutes = sorted(cron.minutes);
	const day = new Date(after);
	day.setHours(0, 0, 0, 0);
	for (let offset = 0; offset < SEARCH_DAYS; offset++) {
		if (offset > 0) day.setDate(day.getDate() + 1);
		if (!cronMatchesDay(cron, day)) continue;
		for (const hour of hours) {
			for (const minute of minutes) {
				const slot = new Date(day);
				slot.setHours(hour, minute, 0, 0);
				if (slot.getTime() > after.getTime()) return slot;
			}
		}
	}
	return null;
}
