import { useTranslation } from "react-i18next";
import type { Task } from "../../../shared/types";
import { TIME_SCENARIOS } from "../../../shared/types/time-ranges";
import { scenarioBasis } from "./scenario-basis";
import { useTaskTime } from "./task-time";
import { ScenarioDot, VerdictChip } from "./TaskCardTime";
import { formatTimeRange } from "./time-range-format";

/**
 * The card's hover preview (`kanban/TaskCardPreview.tsx`): the three ranges
 * spelled out, each with what it rests on and how far to trust it, and the
 * agents' real time against their range once they are done.
 */
export function TaskTimePreview({ task }: { readonly task: Task }) {
	const { t, i18n } = useTranslation(["tasks"]);
	const time = useTaskTime(task);
	if (!time) return null;
	const { estimate, settings } = time;
	return (
		<div data-testid="task-time-preview" className="space-y-1.5 border-t border-border pt-2">
			<div className="flex items-center justify-between gap-2">
				<p className="font-medium text-foreground">{t("tasks:timeEstimate.title")}</p>
				<VerdictChip time={time} />
			</div>
			<ul className="space-y-1">
				{TIME_SCENARIOS.map((scenario) => (
					<li key={scenario} data-scenario={scenario}>
						<div className="flex items-center gap-1.5">
							<ScenarioDot scenario={scenario} />
							<span className="text-foreground/80">{t(`tasks:timeRanges.scenario.${scenario}`)}</span>
							<span className="ml-auto font-semibold tabular-nums text-foreground">
								{formatTimeRange(estimate[scenario].range, settings.hoursPerDay, t, i18n.language)}
							</span>
						</div>
						<p className="pl-3 text-2xs leading-snug text-muted-foreground">
							{scenarioBasis(estimate, scenario, settings.hoursPerDay, t, i18n.language)}
						</p>
					</li>
				))}
			</ul>
		</div>
	);
}
