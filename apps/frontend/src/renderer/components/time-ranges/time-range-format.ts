/**
 * How a time range reads: « 25–50 min », « 3–5 h », « 6 h – 1,5 j ».
 * Rounded by `workDurationParts` (5 min, half an hour, half a working day),
 * numbers in the app's language. Shared by every view that shows a range
 * (card, task detail, sprint planning, reports). Design:
 * docs/architecture/task-time-ranges.md.
 */
import type { TFunction } from "i18next";
import type { TimeRange } from "../../../shared/types/time-ranges";
import { type WorkDurationParts, workDurationParts } from "../../../shared/utils/time-ranges";

function amountOf(parts: WorkDurationParts): number {
	if (parts.unit === "minutes") return parts.minutes;
	return parts.unit === "hours" ? parts.hours : parts.days;
}

function number(value: number, language: string): string {
	return new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(value);
}

/** One duration: « 20 min », « 1,5 h », « 2 j ». */
export function formatWorkDuration(minutes: number, hoursPerDay: number, t: TFunction, language: string): string {
	const parts = workDurationParts(minutes, hoursPerDay);
	return t(`tasks:timeRanges.unit.${parts.unit}`, { value: number(amountOf(parts), language) });
}

/** A range: the unit once when both ends share it, else on each end. */
export function formatTimeRange(range: TimeRange, hoursPerDay: number, t: TFunction, language: string): string {
	const low = workDurationParts(range.low, hoursPerDay);
	const high = workDurationParts(range.high, hoursPerDay);
	if (low.unit === high.unit) {
		const a = amountOf(low);
		const b = amountOf(high);
		if (a === b) return formatWorkDuration(range.low, hoursPerDay, t, language);
		return t(`tasks:timeRanges.span.${low.unit}`, { low: number(a, language), high: number(b, language) });
	}
	return t("tasks:timeRanges.spanMixed", {
		low: formatWorkDuration(range.low, hoursPerDay, t, language),
		high: formatWorkDuration(range.high, hoursPerDay, t, language),
	});
}
