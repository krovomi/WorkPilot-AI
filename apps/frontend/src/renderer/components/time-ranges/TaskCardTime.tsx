import { useTranslation } from "react-i18next";
import { TIME_SCENARIOS, type RangeVerdict, type TimeScenario } from "../../../shared/types/time-ranges";
import type { Task } from "../../../shared/types";
import { cn } from "../../lib/utils";
import { SCENARIO_COLOR } from "./rule-scale";
import { type TaskTime, useTaskTime } from "./task-time";
import { TimeRangeRule } from "./TimeRangeRule";
import { formatTimeRange, formatWorkDuration } from "./time-range-format";

/** How a verdict reads: inside the range is good news, above it a warning. */
export const VERDICT_TONE: Record<RangeVerdict, string> = {
	inside: "bg-success/10 text-success",
	below: "bg-info/10 text-info",
	above: "bg-warning/10 text-warning",
};

/** A scenario's colour, as a dot before a figure in the foreground colour (readable on every theme). */
export function ScenarioDot({ scenario, className }: { scenario: TimeScenario; className?: string }) {
	return <span className={cn("inline-block size-1.5 shrink-0 rounded-full", SCENARIO_COLOR[scenario], className)} aria-hidden="true" />;
}

/** The three ranges side by side, a coloured dot before each. */
export function TimeRangeFigures({ time, className }: { time: TaskTime; className?: string }) {
	const { t, i18n } = useTranslation(["tasks"]);
	return (
		<div className={cn("flex flex-wrap items-center gap-x-2.5 gap-y-0.5 tabular-nums", className)}>
			{TIME_SCENARIOS.map((scenario) => (
				<span key={scenario} className="inline-flex items-center gap-1 whitespace-nowrap" data-scenario={scenario}>
					<ScenarioDot scenario={scenario} />
					<span className="sr-only">{t(`tasks:timeRanges.scenario.${scenario}`)}</span>
					{formatTimeRange(time.estimate[scenario].range, time.settings.hoursPerDay, t, i18n.language)}
				</span>
			))}
		</div>
	);
}

/** « 20 min · dans la fourchette », once the agents are done. */
export function VerdictChip({ time, className }: { time: TaskTime; className?: string }) {
	const { t, i18n } = useTranslation(["tasks"]);
	if (time.actual === undefined || !time.verdict) return null;
	return (
		<span
			data-testid="time-range-verdict"
			data-verdict={time.verdict}
			className={cn("inline-flex items-center rounded-full px-1.5 py-px text-2xs font-medium", VERDICT_TONE[time.verdict], className)}
		>
			{t(`tasks:timeEstimate.verdictChip.${time.verdict}`, {
				actual: formatWorkDuration(time.actual, time.settings.hoursPerDay, t, i18n.language),
			})}
		</span>
	);
}

/**
 * The time ruler under an estimated Kanban card: the three ranges on one
 * log scale, the agents' real time as a tick once finished, a pulsing dot
 * while they work, then the figures. Nothing for a card without points; the
 * hover preview (`TaskTimePreview`) spells the ranges out.
 */
export function TaskCardTime({ task }: { readonly task: Task }) {
	const { t, i18n } = useTranslation(["tasks"]);
	const time = useTaskTime(task);
	if (!time) return null;
	const { estimate, settings, actual, live } = time;
	return (
		<div data-testid="task-card-time" className="mt-2 space-y-1">
			<TimeRangeRule estimate={estimate} hoursPerDay={settings.hoursPerDay} actualMinutes={actual} liveMinutes={live} />
			<TimeRangeFigures time={time} className="text-2xs text-foreground/80" />
			{(live !== undefined || time.verdict) && (
				<div className="flex flex-wrap items-center gap-1.5">
					{live !== undefined && (
						<span data-testid="time-range-live-chip" className="inline-flex items-center gap-1 rounded-full bg-muted px-1.5 py-px text-2xs text-foreground/80">
							<ScenarioDot scenario="agents" className="motion-safe:animate-pulse" />
							{t("tasks:timeEstimate.liveChip", {
								time: formatWorkDuration(live, settings.hoursPerDay, t, i18n.language),
							})}
						</span>
					)}
					<VerdictChip time={time} />
				</div>
			)}
		</div>
	);
}
