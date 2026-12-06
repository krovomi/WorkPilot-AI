/**
 * The time ruler of the sprint planning and the reports: the log scale of
 * the task time ranges (`time-ranges/rule-scale.ts`, 5 minutes to three
 * weeks) with its graduations, and one track that holds any number of
 * spans and the agents' real time. The card's own ruler is
 * `time-ranges/TimeRangeRule.tsx`; this one draws totals and checks.
 *
 * Design: docs/architecture/task-time-ranges.md (lot 3).
 */
import { useTranslation } from "react-i18next";
import type { TimeRange, TimeScenario } from "../../../shared/types/time-ranges";
import { cn } from "../../lib/utils";
import { RULE_TICKS, rulePosition, SCENARIO_COLOR } from "../time-ranges/rule-scale";

/** The graduations above a set of tracks: 15 min, 1 h, 1 d, 1 wk. */
export function TimeTicks({ className }: { className?: string }) {
	const { t } = useTranslation(["tasks"]);
	return (
		<div className={cn("relative h-3.5 text-2xs text-muted-foreground", className)} aria-hidden="true">
			{RULE_TICKS.map((tick) => (
				<span
					key={tick.key}
					className="absolute -translate-x-1/2 whitespace-nowrap tabular-nums"
					style={{ left: `${rulePosition(tick.minutes)}%` }}
				>
					{t(`tasks:timeRanges.${tick.key}`)}
				</span>
			))}
		</div>
	);
}

export interface TrackSpan {
	scenario: TimeScenario;
	range: TimeRange;
}

interface TimeTrackProps {
	spans: readonly TrackSpan[];
	/** A real time: a dark tick across the track. */
	actualMinutes?: number;
	/** Read by screen readers in place of the drawing. */
	label: string;
	className?: string;
}

/** One track of the ruler: faint graduation lines, the spans, the real time. */
export function TimeTrack({ spans, actualMinutes, label, className }: TimeTrackProps) {
	return (
		<div role="img" aria-label={label} className={cn("relative h-2.5 w-full rounded-full bg-muted", className)}>
			{RULE_TICKS.map((tick) => (
				<span
					key={tick.key}
					aria-hidden="true"
					className="absolute -inset-y-0.5 w-px bg-border"
					style={{ left: `${rulePosition(tick.minutes)}%` }}
				/>
			))}
			{spans.map((span) => {
				const left = rulePosition(span.range.low);
				const right = rulePosition(span.range.high);
				return (
					<span
						key={span.scenario}
						data-scenario={span.scenario}
						className={cn("absolute inset-y-0 rounded-full", SCENARIO_COLOR[span.scenario])}
						style={{ left: `${left}%`, width: `${Math.max(1.5, right - left)}%` }}
					/>
				);
			})}
			{actualMinutes !== undefined && (
				<span
					data-testid="time-track-actual"
					className="absolute -inset-y-1 w-0.5 -ml-px rounded-full bg-foreground"
					style={{ left: `${rulePosition(actualMinutes)}%` }}
				/>
			)}
		</div>
	);
}
