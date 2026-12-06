import { Hourglass } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Task } from "../../../shared/types";
import { TIME_SCENARIOS, type TimeScenario } from "../../../shared/types/time-ranges";
import { timeGain } from "../../../shared/utils/time-ranges";
import { cn } from "../../lib/utils";
import { DeclaredTimeControl } from "./DeclaredTimeControl";
import { RULE_MAX_MINUTES, RULE_MIN_MINUTES, RULE_TICKS, rulePosition, SCENARIO_COLOR } from "./rule-scale";
import { scenarioBasis } from "./scenario-basis";
import { type TaskTime, useTaskTime } from "./task-time";
import { ScenarioDot, VerdictChip } from "./TaskCardTime";
import { formatTimeRange, formatWorkDuration } from "./time-range-format";

/** The ruler's labels: its two ends and its ticks. */
const LABELS: ReadonlyArray<{ minutes: number; key: string }> = [
	{ minutes: RULE_MIN_MINUTES, key: "tasks:timeEstimate.tick5m" },
	...RULE_TICKS.map((tick) => ({ minutes: tick.minutes, key: `tasks:timeRanges.${tick.key}` })),
	{ minutes: RULE_MAX_MINUTES, key: "tasks:timeEstimate.tick3w" },
];

/** One scenario's track: its span, the gridlines, and for the agents their real or live time. */
function ScenarioTrack({ time, scenario }: { time: TaskTime; scenario: TimeScenario }) {
	const { range, reliability } = time.estimate[scenario];
	const left = rulePosition(range.low);
	const width = Math.max(1, rulePosition(range.high) - left);
	const agents = scenario === "agents";
	return (
		<div className="relative h-2.5 w-full rounded-full bg-muted" aria-hidden="true">
			{RULE_TICKS.map((tick) => (
				<span key={tick.key} className="absolute -inset-y-0.5 w-px bg-border" style={{ left: `${rulePosition(tick.minutes)}%` }} />
			))}
			<span
				className={cn("absolute inset-y-0 rounded-full", SCENARIO_COLOR[scenario], reliability === "low" && "opacity-60")}
				style={{ left: `${left}%`, width: `${width}%` }}
			/>
			{agents && time.actual !== undefined && (
				<span
					data-testid="time-estimate-actual"
					className="absolute -inset-y-1 w-0.5 -ml-px rounded-full bg-foreground"
					style={{ left: `${rulePosition(time.actual)}%` }}
				/>
			)}
			{agents && time.live !== undefined && (
				<span
					data-testid="time-estimate-live"
					className="absolute top-1/2 size-2.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-violet-500 ring-2 ring-violet-500/30 motion-safe:animate-pulse"
					style={{ left: `${rulePosition(time.live)}%` }}
				/>
			)}
		</div>
	);
}

/**
 * « Temps estimé » in the task detail's Overview: before the run, the three
 * ranges on one ruler and what each rests on; once the agents are done,
 * their real time on the same ruler, the verdict and the time saved against
 * a person without AI. Only the agents' (machine) time is measured, never a
 * person's. Renders nothing for a card without points.
 */
export function TaskTimeEstimateCard({ task }: { readonly task: Task }) {
	const { t, i18n } = useTranslation(["tasks"]);
	const time = useTaskTime(task);
	if (!time) return null;
	const { estimate, settings, actual, live } = time;
	const hpd = settings.hoursPerDay;
	const duration = (minutes: number) => formatWorkDuration(minutes, hpd, t, i18n.language);
	const range = (scenario: TimeScenario) => formatTimeRange(estimate[scenario].range, hpd, t, i18n.language);
	const gain = timeGain(estimate, actual);
	const category = task.metadata?.category;

	return (
		<section data-testid="task-time-estimate" aria-labelledby={`time-estimate-${task.id}`} className="rounded-lg border border-border bg-muted/20 p-3">
			<div className="flex flex-wrap items-center gap-2">
				<Hourglass className="h-4 w-4 shrink-0 text-primary" aria-hidden />
				<h3 id={`time-estimate-${task.id}`} className="text-sm font-medium">
					{t(actual !== undefined ? "tasks:timeEstimate.titleDone" : "tasks:timeEstimate.title")}
				</h3>
				<span className="rounded-full bg-muted px-1.5 py-px text-2xs font-semibold tabular-nums text-foreground/80">
					{t("tasks:timeEstimate.points", { count: estimate.points })}
				</span>
				{category && (
					<span className="rounded-full bg-muted px-1.5 py-px text-2xs text-muted-foreground">
						{t(`tasks:form.classification.values.category.${category}`, { defaultValue: category })}
					</span>
				)}
				<VerdictChip time={time} className="ml-auto" />
			</div>

			<div className="relative mt-3 h-4 text-3xs text-muted-foreground" aria-hidden="true">
				{LABELS.map((label, index) => (
					<span
						key={label.key}
						className={cn(
							"absolute top-0 whitespace-nowrap",
							index === 0 ? "" : index === LABELS.length - 1 ? "-translate-x-full" : "-translate-x-1/2",
						)}
						style={{ left: `${rulePosition(label.minutes)}%` }}
					>
						{t(label.key)}
					</span>
				))}
			</div>

			<ul className="space-y-3">
				{TIME_SCENARIOS.map((scenario) => (
					<li key={scenario} data-scenario={scenario} className="space-y-1">
						<div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
							<span className="inline-flex items-center gap-1.5 text-sm font-medium">
								<ScenarioDot scenario={scenario} className="size-2" />
								{t(`tasks:timeRanges.scenario.${scenario}`)}
							</span>
							<span className="text-sm font-semibold tabular-nums">{range(scenario)}</span>
							<span className="text-xs text-muted-foreground">
								{scenarioBasis(estimate, scenario, hpd, t, i18n.language)}
							</span>
						</div>
						<ScenarioTrack time={time} scenario={scenario} />
						{scenario === "agents" && live !== undefined && (
							<p className="text-xs text-foreground/80">{t("tasks:timeEstimate.liveSentence", { time: duration(live) })}</p>
						)}
					</li>
				))}
			</ul>

			{gain > 0 && (
				<div data-testid="time-estimate-gain" className="mt-3 flex flex-wrap items-baseline gap-x-2 gap-y-0.5 rounded-md bg-success/10 px-2.5 py-1.5">
					<span className="text-sm font-semibold text-success">
						{t(actual !== undefined ? "tasks:timeEstimate.gainDone" : "tasks:timeEstimate.gainExpected", { gain: duration(gain) })}
					</span>
					<span className="text-xs text-foreground/80">
						{actual !== undefined
							? t("tasks:timeEstimate.gainDoneDetail", {
									actual: duration(actual),
									manual: range("manual"),
									median: duration(estimate.manual.range.median),
								})
							: t("tasks:timeEstimate.gainExpectedDetail", {
									agents: duration(estimate.agents.range.median),
									manual: duration(estimate.manual.range.median),
								})}
					</span>
				</div>
			)}

			<p className="mt-2 text-2xs text-muted-foreground">{t("tasks:timeEstimate.privacy")}</p>
			<DeclaredTimeControl task={task} />
		</section>
	);
}
