/**
 * The reports' two time tabs, read from the task time ranges:
 *
 * - « Estimé contre réel »: the last finished tasks, each with the agents'
 *   range it would have had before it ran and the time the agents really
 *   took, and how often the ranges held (about 60 % when they are right);
 * - « Temps gagné »: week by week, the agents' measured time against what a
 *   person without AI would take (the median of its range), and the gap.
 *
 * Tasks, not people: nothing is split by member (GDPR). Figures from
 * `lib/time-reports.ts`. Design: docs/architecture/task-time-ranges.md.
 */
import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import type { Task } from "../../../../shared/types";
import { useTimeEstimates } from "../../../hooks/useTimeEstimates";
import { estimatedVsActual, hitRateReading, TARGET_HIT_RATE, timeSaved } from "../../../lib/time-reports";
import { cn } from "../../../lib/utils";
import { formatTimeRange, formatWorkDuration } from "../../time-ranges/time-range-format";
import { TimeTicks, TimeTrack } from "../TimeTrack";
import { BarChart, FigureTable, shortDay, type Tone } from "./ReportCharts";

const VERDICT_STYLE = {
	below: "bg-info/15 text-info",
	inside: "bg-success/15 text-success",
	above: "bg-warning/15 text-warning",
} as const;

function Empty({ children }: { children: string }) {
	return <p className="py-10 text-center text-sm text-muted-foreground">{children}</p>;
}

export function EstimatesReport({ tasks }: { tasks: Task[] }) {
	const { t, i18n } = useTranslation(["tasks"]);
	const { settings } = useTimeEstimates();
	const checks = useMemo(() => estimatedVsActual(tasks, settings), [tasks, settings]);
	if (checks.length === 0) return <Empty>{t("tasks:kanban.reports.estimates.empty")}</Empty>;
	const hours = settings.hoursPerDay;
	const inside = checks.filter((check) => check.verdict === "inside").length;
	const percent = Math.round((inside / checks.length) * 100);
	const reading = hitRateReading(inside, checks.length) ?? "few";
	return (
		<div className="space-y-3" data-testid="report-estimates">
			<p className="flex flex-wrap items-baseline gap-x-2 text-sm">
				<span className="text-2xl font-semibold tabular-nums">
					{t("tasks:kanban.sprints.time.trust.percent", { percent })}
				</span>
				<span>{t("tasks:kanban.reports.estimates.summary", { count: checks.length })}</span>
				<span className="text-muted-foreground">
					{t("tasks:kanban.reports.estimates.target", { percent: Math.round(TARGET_HIT_RATE * 100) })}
				</span>
			</p>
			<p className="text-xs text-muted-foreground">{t(`tasks:kanban.sprints.time.trust.reading.${reading}`)}</p>
			<div className="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] gap-x-3">
				<span />
				<TimeTicks />
				<span className="w-24" />
			</div>
			<ul className="max-h-[40vh] space-y-1.5 overflow-y-auto pr-1">
				{checks.map((check) => {
					const range = formatTimeRange(check.range, hours, t, i18n.language);
					const actual = formatWorkDuration(check.actual, hours, t, i18n.language);
					return (
						<li
							key={check.task.id}
							data-verdict={check.verdict}
							className="grid grid-cols-[minmax(0,14rem)_minmax(0,1fr)_auto] items-center gap-x-3 text-xs"
						>
							<span className="grid min-w-0">
								<span className="truncate font-medium" title={check.task.title}>
									{check.task.title}
								</span>
								<span className="truncate text-2xs text-muted-foreground">
									{t("tasks:kanban.reports.estimates.row", { range, actual })}
								</span>
							</span>
							<TimeTrack
								spans={[{ scenario: "agents", range: check.range }]}
								actualMinutes={check.actual}
								label={t("tasks:kanban.reports.estimates.row", { range, actual })}
							/>
							<span
								className={cn(
									"w-24 rounded-full px-2 py-0.5 text-center text-2xs font-semibold",
									VERDICT_STYLE[check.verdict],
								)}
							>
								{t(`tasks:kanban.reports.estimates.verdict.${check.verdict}`)}
							</span>
						</li>
					);
				})}
			</ul>
			<p className="flex flex-wrap items-center gap-x-4 gap-y-1 text-2xs text-muted-foreground">
				<span className="inline-flex items-center gap-1.5">
					<span className="h-2 w-4 rounded-full bg-violet-500" aria-hidden="true" />
					{t("tasks:kanban.reports.estimates.legendRange")}
				</span>
				<span className="inline-flex items-center gap-1.5">
					<span className="h-3 w-0.5 rounded-full bg-foreground" aria-hidden="true" />
					{t("tasks:kanban.reports.estimates.legendActual")}
				</span>
			</p>
		</div>
	);
}

/** Hours with one decimal, for the chart's scale. */
const asHours = (minutes: number) => Math.round(minutes / 6) / 10;

export function SavedReport({ tasks, now }: { tasks: Task[]; now: number }) {
	const { t, i18n } = useTranslation(["tasks"]);
	const { settings, history } = useTimeEstimates();
	const saved = useMemo(() => timeSaved(tasks, history, settings, now), [tasks, history, settings, now]);
	if (saved.total.tasks === 0) return <Empty>{t("tasks:kanban.reports.saved.empty")}</Empty>;
	const hours = settings.hoursPerDay;
	const duration = (minutes: number) =>
		minutes > 0 ? formatWorkDuration(minutes, hours, t, i18n.language) : t("tasks:timeRanges.unit.minutes", { value: 0 });
	const title = t("tasks:kanban.reports.saved.chart");
	const series: { key: string; label: string; tone: Tone }[] = [
		{ key: "agents", label: t("tasks:kanban.reports.saved.agents"), tone: "agents" },
		{ key: "manual", label: t("tasks:kanban.reports.saved.manual"), tone: "manual" },
	];
	return (
		<div className="space-y-3" data-testid="report-saved">
			<p className="flex flex-wrap items-baseline gap-x-2 rounded-lg border border-success/30 bg-success/10 px-3 py-2 text-sm">
				<span className="text-lg font-semibold text-success">
					{t("tasks:kanban.sprints.time.gain", { time: duration(saved.total.gain) })}
				</span>
				<span className="text-muted-foreground">
					{t("tasks:kanban.reports.saved.summary", {
						count: saved.total.tasks,
						weeks: saved.weeks.length,
						agents: duration(saved.total.agents),
						manual: duration(saved.total.manual),
					})}
				</span>
			</p>
			<BarChart
				title={title}
				series={series}
				groups={saved.weeks.map((week) => ({
					key: week.week,
					label: shortDay(week.week),
					values: week.tasks ? [asHours(week.agents), asHours(week.manual)] : [null, null],
				}))}
			/>
			<p className="text-2xs text-muted-foreground">{t("tasks:kanban.reports.saved.hint")}</p>
			<FigureTable
				caption={title}
				head={[
					t("tasks:kanban.reports.throughput.week"),
					t("tasks:kanban.reports.cards"),
					...series.map((item) => item.label),
					t("tasks:kanban.reports.saved.gain"),
				]}
				rows={saved.weeks.map((week) => [
					shortDay(week.week),
					week.tasks,
					week.tasks ? duration(week.agents) : "—",
					week.tasks ? duration(week.manual) : "—",
					week.tasks ? duration(week.gain) : "—",
				])}
			/>
		</div>
	);
}
