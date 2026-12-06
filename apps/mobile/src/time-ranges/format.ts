/**
 * How a time range reads: « 25–50 min », « 3–5 h », « 6 h – 1,5 j », with the
 * desktop's rounding (`workDurationParts`, shared/utils/time-ranges.ts):
 * 5 minutes, half an hour, half a working day. And where a time sits on the
 * ruler: a log scale from 5 minutes to three weeks of working days.
 */

import type { TFunction } from "i18next";
import type { TimeRange } from "./types";

export type WorkDurationParts =
	| { unit: "minutes"; minutes: number }
	| { unit: "hours"; hours: number }
	| { unit: "days"; days: number };

export function workDurationParts(minutes: number, hoursPerDay: number): WorkDurationParts {
	if (minutes < 87.5) return { unit: "minutes", minutes: Math.max(5, Math.round(minutes / 5) * 5) };
	const hours = minutes / 60;
	if (hours < hoursPerDay - 0.25) return { unit: "hours", hours: Math.max(1.5, Math.round(hours * 2) / 2) };
	return { unit: "days", days: Math.max(1, Math.round((hours / hoursPerDay) * 2) / 2) };
}

function amountOf(parts: WorkDurationParts): number {
	if (parts.unit === "minutes") return parts.minutes;
	return parts.unit === "hours" ? parts.hours : parts.days;
}

function number(value: number, language: string): string {
	return new Intl.NumberFormat(language, { maximumFractionDigits: 1 }).format(value);
}

export function formatWorkDuration(minutes: number, hoursPerDay: number, t: TFunction, language: string): string {
	const parts = workDurationParts(minutes, hoursPerDay);
	return t(`timeRanges.unit.${parts.unit}`, { value: number(amountOf(parts), language) });
}

/** The unit once when both ends share it, else on each end. */
export function formatTimeRange(range: TimeRange, hoursPerDay: number, t: TFunction, language: string): string {
	const low = workDurationParts(range.low, hoursPerDay);
	const high = workDurationParts(range.high, hoursPerDay);
	if (low.unit === high.unit) {
		const a = amountOf(low);
		const b = amountOf(high);
		if (a === b) return formatWorkDuration(range.low, hoursPerDay, t, language);
		return t(`timeRanges.span.${low.unit}`, { low: number(a, language), high: number(b, language) });
	}
	return t("timeRanges.spanMixed", {
		low: formatWorkDuration(range.low, hoursPerDay, t, language),
		high: formatWorkDuration(range.high, hoursPerDay, t, language),
	});
}

export const RULE_MIN_MINUTES = 5;
/** Three weeks of 7-hour days, as on the desktop. */
export const RULE_MAX_MINUTES = 3 * 5 * 7 * 60;

/** Where `minutes` sits on the ruler, 0 to 100 (%), clamped at both ends. */
export function rulePosition(minutes: number): number {
	if (!(minutes > RULE_MIN_MINUTES)) return 0;
	const at = (Math.log(minutes) - Math.log(RULE_MIN_MINUTES)) / (Math.log(RULE_MAX_MINUTES) - Math.log(RULE_MIN_MINUTES));
	return Math.min(100, Math.max(0, at * 100));
}

/**
 * The scenarios' colours, as on the desktop (Tailwind violet-500, teal-500,
 * orange-500): mid tones that read on every light and dark theme.
 */
export const SCENARIO_COLOR = { agents: "#8b5cf6", mix: "#14b8a6", manual: "#f97316" } as const;

/** The minutes the agents save against a person without AI, from their real time once known. */
export function timeGain(estimate: { agents: { range: TimeRange }; manual: { range: TimeRange } }, actual?: number | null): number {
	return Math.max(0, estimate.manual.range.median - (actual ?? estimate.agents.range.median));
}
