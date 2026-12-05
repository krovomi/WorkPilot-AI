/**
 * The planner's two settings (Settings › Planner): whether the automations'
 * scheduler starts with the app, and how often it looks at the clock for a
 * scheduled rule that is due. Read by `main/automations/scheduler.ts`.
 */

export const CHECK_SECONDS_MIN = 5;
export const CHECK_SECONDS_MAX = 120;
export const CHECK_SECONDS_STEP = 5;
export const DEFAULT_CHECK_SECONDS = 30;

/** The interval as the app reads it: a step of the slider, anything else is the default. */
export function schedulerCheckSeconds(raw: unknown): number {
	if (
		typeof raw === "number" &&
		Number.isInteger(raw) &&
		raw >= CHECK_SECONDS_MIN &&
		raw <= CHECK_SECONDS_MAX &&
		raw % CHECK_SECONDS_STEP === 0
	) {
		return raw;
	}
	return DEFAULT_CHECK_SECONDS;
}

/** On unless the person turned it off. */
export function schedulerAutoStart(raw: unknown): boolean {
	return raw !== false;
}
