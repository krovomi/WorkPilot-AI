import { useTranslation } from "react-i18next";
import type { Task } from "../../../shared/types";
import { timeSummary, useTaskTime } from "./task-time";
import { ScenarioDot } from "./TaskCardTime";
import { TimeRangeRule } from "./TimeRangeRule";
import { formatTimeRange } from "./time-range-format";

/**
 * The « Temps estimé » column of the board's list (`kanban/BoardList.tsx`): a
 * short ruler and the agents' range; the three ranges in the tooltip and for
 * screen readers. A dash for a card without points.
 */
export function TimeRangeCell({ task }: { readonly task: Task }) {
	const { t, i18n } = useTranslation(["tasks"]);
	const time = useTaskTime(task);
	if (!time) return <span aria-hidden="true">—</span>;
	return (
		<span className="flex items-center gap-2" title={timeSummary(time, t, i18n.language)} data-testid="time-range-cell">
			<TimeRangeRule
				estimate={time.estimate}
				hoursPerDay={time.settings.hoursPerDay}
				actualMinutes={time.actual}
				liveMinutes={time.live}
				className="w-24 shrink-0"
			/>
			<span className="inline-flex items-center gap-1 whitespace-nowrap text-foreground/80">
				<ScenarioDot scenario="agents" />
				{formatTimeRange(time.estimate.agents.range, time.settings.hoursPerDay, t, i18n.language)}
			</span>
		</span>
	);
}
