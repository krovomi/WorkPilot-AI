/**
 * The ruler every time range is drawn on: a log scale from 5 minutes to three
 * weeks of working days, so ten minutes and three days fit on one line. The
 * agents (violet), mix (teal) and manual (orange) spans sit side by side; the
 * gap between violet and orange is what the AI saves.
 */
import type { TimeScenario } from "../../../shared/types/time-ranges";

export const RULE_MIN_MINUTES = 5;
/** Three weeks of 7-hour days. */
export const RULE_MAX_MINUTES = 3 * 5 * 7 * 60;

/** Where `minutes` sits on the ruler, 0 to 100 (%), clamped at both ends. */
export function rulePosition(minutes: number): number {
	if (!(minutes > RULE_MIN_MINUTES)) return 0;
	const at = (Math.log(minutes) - Math.log(RULE_MIN_MINUTES)) / (Math.log(RULE_MAX_MINUTES) - Math.log(RULE_MIN_MINUTES));
	return Math.min(100, Math.max(0, at * 100));
}

/** The ruler's ticks: minutes and the i18n key of their label. */
export const RULE_TICKS: ReadonlyArray<{ minutes: number; key: string }> = [
	{ minutes: 15, key: "tick15m" },
	{ minutes: 60, key: "tick1h" },
	{ minutes: 7 * 60, key: "tick1d" },
	{ minutes: 5 * 7 * 60, key: "tick1w" },
];

/**
 * Fixed mid-tone colours that read on every light and dark theme (Tailwind's
 * `dark:` follows the OS, not the app theme, so it is not used).
 */
export const SCENARIO_COLOR: Record<TimeScenario, string> = {
	agents: "bg-violet-500",
	mix: "bg-teal-500",
	manual: "bg-orange-500",
};

export const SCENARIO_TEXT: Record<TimeScenario, string> = {
	agents: "text-violet-500",
	mix: "text-teal-500",
	manual: "text-orange-500",
};
