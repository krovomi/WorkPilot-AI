import { useTranslation } from "react-i18next";
import { TIME_SCENARIOS, type TaskTimeEstimate } from "../../../shared/types/time-ranges";
import { cn } from "../../lib/utils";
import { rulePosition, SCENARIO_COLOR } from "./rule-scale";
import { formatTimeRange, formatWorkDuration } from "./time-range-format";

interface TimeRangeRuleProps {
	estimate: TaskTimeEstimate;
	hoursPerDay: number;
	/** The agents' real time once the task is finished: a dark tick. */
	actualMinutes?: number;
	/** The agents' time so far while they work: a pulsing dot. */
	liveMinutes?: number;
	/** `mini` on a card, `full` in the task detail and the sprint planning. */
	size?: "mini" | "full";
	className?: string;
}

/**
 * The three ranges of a task on one log-scale ruler (`rule-scale.ts`):
 * agents, mix and manual side by side, a range of low reliability drawn
 * paler. Read by screen readers as one sentence.
 */
export function TimeRangeRule({ estimate, hoursPerDay, actualMinutes, liveMinutes, size = "mini", className }: TimeRangeRuleProps) {
	const { t, i18n } = useTranslation(["tasks"]);
	const range = (scenario: (typeof TIME_SCENARIOS)[number]) =>
		formatTimeRange(estimate[scenario].range, hoursPerDay, t, i18n.language);
	const label = t("tasks:timeRanges.ruleLabel", {
		agents: range("agents"),
		mix: range("mix"),
		manual: range("manual"),
	});
	const actual = actualMinutes !== undefined ? formatWorkDuration(actualMinutes, hoursPerDay, t, i18n.language) : undefined;
	return (
		<div
			role="img"
			aria-label={actual ? `${label} ${t("tasks:timeRanges.actualLabel", { actual })}` : label}
			data-testid="time-range-rule"
			className={cn("relative w-full rounded-full bg-muted", size === "mini" ? "h-1.5" : "h-3", className)}
		>
			{TIME_SCENARIOS.map((scenario) => {
				const left = rulePosition(estimate[scenario].range.low);
				const right = rulePosition(estimate[scenario].range.high);
				return (
					<span
						key={scenario}
						data-scenario={scenario}
						className={cn(
							"absolute inset-y-0 rounded-full",
							SCENARIO_COLOR[scenario],
							estimate[scenario].reliability === "low" && "opacity-60",
						)}
						style={{ left: `${left}%`, width: `${Math.max(1, right - left)}%` }}
					/>
				);
			})}
			{actualMinutes !== undefined && (
				<span
					data-testid="time-range-actual"
					className="absolute -inset-y-1 w-0.5 -ml-px rounded-full bg-foreground"
					style={{ left: `${rulePosition(actualMinutes)}%` }}
				/>
			)}
			{liveMinutes !== undefined && (
				<span
					data-testid="time-range-live"
					className="absolute top-1/2 size-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-violet-500 ring-2 ring-violet-500/30 motion-safe:animate-pulse"
					style={{ left: `${rulePosition(liveMinutes)}%` }}
				/>
			)}
		</div>
	);
}
