/**
 * The sprint in time: the « Points / Temps » switch of the planning view,
 * what the sprint's cards stand for in the three scenarios (agents alone, a
 * person helped by an AI, a person without AI) with the time the agents
 * would save, how well the agents' ranges held on the last finished tasks,
 * and the line the sprint banner gives (what is left of an active sprint).
 *
 * Points stay the sprint's unit: the gauge, the velocity and « Proposer le
 * sprint » do not change, the times are read beside them. Totals are summed
 * by the engine (log-normal), never bound by bound. Tasks, not people:
 * nothing is split by member.
 *
 * Design: docs/architecture/task-time-ranges.md (lot 3).
 */
import { Bot, Clock3, Hand, Sparkles } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { Sprint, Task } from "../../../shared/types";
import { TIME_SCENARIOS, type TimeScenario } from "../../../shared/types/time-ranges";
import { useTimeEstimates } from "../../hooks/useTimeEstimates";
import { estimatedVsActual, hitRateReading, sprintCardsLeft, sprintTime } from "../../lib/time-reports";
import { cn } from "../../lib/utils";
import { useTaskStore } from "../../stores/task-store";
import { SCENARIO_COLOR, SCENARIO_TEXT } from "../time-ranges/rule-scale";
import { formatTimeRange, formatWorkDuration } from "../time-ranges/time-range-format";
import { TimeTicks, TimeTrack } from "./TimeTrack";

export type PlanningUnit = "points" | "time";

const UNIT_KEY = "workpilot:sprint-planning-unit";

export const SCENARIO_ICON: Record<TimeScenario, typeof Bot> = { agents: Bot, mix: Sparkles, manual: Hand };

function readUnit(): PlanningUnit {
	try {
		return localStorage.getItem(UNIT_KEY) === "time" ? "time" : "points";
	} catch {
		return "points";
	}
}

/** The unit the planning view shows, remembered on this machine. */
export function usePlanningUnit(): [PlanningUnit, (unit: PlanningUnit) => void] {
	const [unit, setUnit] = useState<PlanningUnit>(readUnit);
	const change = (next: PlanningUnit) => {
		setUnit(next);
		try {
			localStorage.setItem(UNIT_KEY, next);
		} catch {
			// A storage that refuses only forgets the choice.
		}
	};
	return [unit, change];
}

/** The « Points / Temps » switch. */
export function PlanningUnitToggle({ unit, onChange }: { unit: PlanningUnit; onChange: (unit: PlanningUnit) => void }) {
	const { t } = useTranslation(["tasks"]);
	return (
		<fieldset
			className="m-0 inline-flex rounded-full border border-border/60 bg-background p-0.5"
			aria-label={t("tasks:kanban.sprints.time.unitLabel")}
			data-testid="sprint-planning-unit"
		>
			{(["points", "time"] as const).map((value) => (
				<button
					key={value}
					type="button"
					aria-pressed={unit === value}
					onClick={() => onChange(value)}
					className={cn(
						"rounded-full px-2.5 py-0.5 text-2xs font-medium transition-colors",
						unit === value ? "bg-primary/15 text-primary" : "text-muted-foreground hover:text-foreground",
					)}
				>
					{t(`tasks:kanban.sprints.time.unit.${value}`)}
				</button>
			))}
		</fieldset>
	);
}

/**
 * The sprint's cards in the three scenarios, on the time ruler, with the
 * time the agents would save and the cards that have no points.
 */
export function SprintTimeTotals({ tasks }: { tasks: readonly Task[] }) {
	const { t, i18n } = useTranslation(["tasks"]);
	const { settings, history } = useTimeEstimates();
	const time = useMemo(() => sprintTime(tasks, history, settings), [tasks, history, settings]);
	const { totals, gain } = time;
	const range = (scenario: TimeScenario) => formatTimeRange(totals[scenario], settings.hoursPerDay, t, i18n.language);

	if (!settings.enabled) {
		return <p className="text-xs text-muted-foreground">{t("tasks:kanban.sprints.time.disabled")}</p>;
	}
	return (
		<div data-testid="sprint-time-totals" className="grid gap-1.5">
			{totals.estimated === 0 ? (
				<p className="text-xs text-muted-foreground">{t("tasks:kanban.sprints.time.noneEstimated")}</p>
			) : (
				<>
					<div className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)] gap-x-3">
						<span />
						<TimeTicks />
					</div>
					{TIME_SCENARIOS.map((scenario) => {
						const Icon = SCENARIO_ICON[scenario];
						return (
							<div
								key={scenario}
								data-scenario={scenario}
								className="grid grid-cols-[minmax(0,13rem)_minmax(0,1fr)] items-center gap-x-3"
							>
								<span className="flex min-w-0 items-baseline gap-1.5 text-xs">
									<Icon className={cn("h-3.5 w-3.5 shrink-0 self-center", SCENARIO_TEXT[scenario])} aria-hidden="true" />
									<span className="truncate font-medium">{t(`tasks:timeRanges.scenario.${scenario}`)}</span>
									<span className={cn("ml-auto whitespace-nowrap font-semibold tabular-nums", SCENARIO_TEXT[scenario])}>
										{range(scenario)}
									</span>
								</span>
								<TimeTrack
									spans={[{ scenario, range: totals[scenario] }]}
									label={t("tasks:kanban.sprints.time.rowLabel", {
										scenario: t(`tasks:timeRanges.scenario.${scenario}`),
										range: range(scenario),
									})}
								/>
							</div>
						);
					})}
					{gain > 0 && (
						<p
							data-testid="sprint-time-gain"
							className="mt-1 flex flex-wrap items-baseline gap-x-2 rounded-lg border border-success/30 bg-success/10 px-2.5 py-1.5 text-xs"
						>
							<span className="text-sm font-semibold text-success">
								{t("tasks:kanban.sprints.time.gain", {
									time: formatWorkDuration(gain, settings.hoursPerDay, t, i18n.language),
								})}
							</span>
							<span className="text-muted-foreground">
								{t("tasks:kanban.sprints.time.gainHint", { count: totals.estimated })}
							</span>
						</p>
					)}
				</>
			)}
			{totals.unestimated > 0 && (
				<p data-testid="sprint-time-unestimated" className="text-2xs text-muted-foreground">
					{t("tasks:kanban.sprints.time.unestimated", { count: totals.unestimated })}
				</p>
			)}
		</div>
	);
}

/** « Les fourchettes tiennent-elles ? »: the agents' ranges against the real time of the last tasks. */
export function SprintTimeTrust() {
	const { t } = useTranslation(["tasks"]);
	const tasks = useTaskStore((s) => s.tasks);
	const { settings } = useTimeEstimates();
	const checks = useMemo(() => estimatedVsActual(tasks, settings), [tasks, settings]);
	if (!settings.enabled) return null;
	const inside = checks.filter((check) => check.verdict === "inside").length;
	const percent = checks.length ? Math.round((inside / checks.length) * 100) : null;
	const reading = hitRateReading(inside, checks.length);
	return (
		<section data-testid="sprint-time-trust" className="grid max-w-[18rem] content-start gap-1.5 self-start">
			<h4 className="text-xs font-semibold">{t("tasks:kanban.sprints.time.trust.title")}</h4>
			{percent === null ? (
				<p className="text-2xs text-muted-foreground">{t("tasks:kanban.sprints.time.trust.none")}</p>
			) : (
				<>
					<p className="flex flex-wrap items-baseline gap-x-2">
						<span className="text-xl font-semibold tabular-nums">{t("tasks:kanban.sprints.time.trust.percent", { percent })}</span>
						<span className="text-2xs text-muted-foreground">
							{t("tasks:kanban.sprints.time.trust.of", { count: checks.length })}
						</span>
					</p>
					<span
						className="flex flex-wrap gap-1"
						role="img"
						aria-label={t("tasks:kanban.sprints.time.trust.dots", { inside, count: checks.length })}
					>
						{/* Latest first, as the reports list them. */}
						{checks.map((check) => (
							<i
								key={check.task.id}
								title={check.task.title}
								className={cn("block size-2 rounded-full", check.verdict === "inside" ? "bg-success" : "bg-warning")}
							/>
						))}
					</span>
					<p className="text-2xs text-muted-foreground">
						{t(`tasks:kanban.sprints.time.trust.reading.${reading ?? "few"}`)}
					</p>
				</>
			)}
		</section>
	);
}

/**
 * The banner's line: the time a planned sprint stands for, or what is left of
 * an active one, as three small spans and their ranges. Nothing without an
 * estimated card or with the ranges turned off.
 */
export function SprintBannerTime({ sprint }: { sprint: Sprint }) {
	const { t, i18n } = useTranslation(["tasks"]);
	const tasks = useTaskStore((s) => s.tasks);
	const { settings, history } = useTimeEstimates();
	const cards = useMemo(
		() =>
			sprint.state === "active"
				? sprintCardsLeft(tasks, sprint.id)
				: tasks.filter((task) => task.metadata?.sprintId === sprint.id),
		[tasks, sprint.id, sprint.state],
	);
	const { totals } = useMemo(() => sprintTime(cards, history, settings), [cards, history, settings]);
	if (!settings.enabled || totals.estimated === 0) return null;
	const range = (scenario: TimeScenario) => formatTimeRange(totals[scenario], settings.hoursPerDay, t, i18n.language);
	const lead = sprint.state === "active" ? t("tasks:kanban.sprints.time.banner.left") : t("tasks:kanban.sprints.time.banner.all");
	const label = t("tasks:kanban.sprints.time.banner.label", {
		lead,
		agents: range("agents"),
		mix: range("mix"),
		manual: range("manual"),
	});
	return (
		<span data-testid="kanban-sprint-time" className="inline-flex items-center gap-2 text-xs" title={label}>
			<Clock3 className="h-3.5 w-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
			<span className="text-muted-foreground">{lead}</span>
			<span className="sr-only">{label}</span>
			<span className="inline-flex items-center gap-2" aria-hidden="true">
				{TIME_SCENARIOS.map((scenario) => (
					<span key={scenario} className="inline-flex items-center gap-1 whitespace-nowrap tabular-nums">
						<span className={cn("h-1.5 w-3 rounded-full", SCENARIO_COLOR[scenario])} />
						<span className="text-muted-foreground">{t(`tasks:kanban.sprints.time.short.${scenario}`)}</span>
						<span className={cn("font-semibold", SCENARIO_TEXT[scenario])}>{range(scenario)}</span>
					</span>
				))}
			</span>
		</span>
	);
}
