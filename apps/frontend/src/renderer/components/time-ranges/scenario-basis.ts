/**
 * What a range rests on, in one line: « mesuré sur les tâches du même type
 * de ce projet (9 tâches) · fiabilité moyenne ». The agents' line also says
 * the person's review of the pull request, counted apart.
 */
import type { TFunction } from "i18next";
import type { TaskTimeEstimate, TimeScenario } from "../../../shared/types/time-ranges";
import { formatTimeRange } from "./time-range-format";

export function scenarioBasis(
	estimate: TaskTimeEstimate,
	scenario: TimeScenario,
	hoursPerDay: number,
	t: TFunction,
	language: string,
): string {
	const { source, samples, reliability } = estimate[scenario];
	const from = t(`tasks:timeRanges.source.${source}`);
	const line = t("tasks:timeEstimate.basis", {
		source: samples > 0 ? t("tasks:timeEstimate.sourceWithSamples", { source: from, count: samples }) : from,
		reliability: t(`tasks:timeRanges.reliability.${reliability}`),
	});
	if (scenario !== "agents") return line;
	return t("tasks:timeEstimate.withReview", {
		basis: line,
		review: formatTimeRange(estimate.agents.review, hoursPerDay, t, language),
	});
}
