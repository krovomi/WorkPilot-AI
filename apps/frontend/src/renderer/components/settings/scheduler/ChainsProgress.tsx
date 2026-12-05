/**
 * Settings › Planner, the latest run of each chained task: its cards in
 * order, done, running, waiting for the previous one, or gone from the board.
 */
import { Link2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { ChainStepState } from "../../../../shared/types";
import { formatAppDateTime } from "../../../lib/date-format";
import { SHORT } from "./schedule-text";
import { cn } from "../../../lib/utils";
import type { ScheduleRow } from "./useSchedules";

const STEP_STYLE: Record<ChainStepState, string> = {
	done: "bg-success/15 text-success line-through",
	running: "bg-primary/15 text-primary font-medium",
	waiting: "bg-accent text-muted-foreground",
	missing: "bg-destructive/10 text-destructive",
};

interface ChainsProgressProps {
	readonly rows: readonly ScheduleRow[];
}

export function ChainsProgress({ rows }: ChainsProgressProps) {
	const { t } = useTranslation("settings");
	const chains = rows.flatMap((row) => {
		const chain = row.state.chains?.[row.rule.id];
		return chain ? [{ row, chain }] : [];
	});

	return (
		<section className="space-y-3" aria-labelledby="planner-chains-title">
			<div>
				<h4 id="planner-chains-title" className="flex items-center gap-2 text-sm font-semibold">
					<Link2 className="h-4 w-4 text-primary" />
					{t("planner.chains.title")}
				</h4>
				<p className="text-xs text-muted-foreground">{t("planner.chains.description")}</p>
			</div>
			{chains.length === 0 ? (
				<p className="rounded-md border border-dashed border-border bg-muted/20 p-4 text-center text-xs text-muted-foreground">
					{t("planner.chains.empty")}
				</p>
			) : (
				<ul className="space-y-3">
					{chains.map(({ row, chain }) => (
						<li key={`${row.project.id}:${row.rule.id}`} className="rounded-md border border-border p-3">
							<p className="mb-2 text-xs">
								<span className="font-semibold text-foreground">{row.rule.name}</span>
								<span className="text-muted-foreground">
									{" · "}
									{row.project.name}
									{" · "}
									{t("planner.chains.startedAt", { at: formatAppDateTime(chain.at, SHORT) })}
								</span>
							</p>
							<ol className="flex flex-wrap items-center gap-1.5">
								{chain.steps.map((step, index) => (
									<li key={step.specId} className="flex items-center gap-1.5">
										<span
											className={cn("rounded px-2 py-0.5 text-3xs", STEP_STYLE[step.state])}
											title={t(`planner.chains.state.${step.state}`)}
										>
											<span className="sr-only">{t(`planner.chains.state.${step.state}`)}</span>
											{step.title}
										</span>
										{index < chain.steps.length - 1 && (
											<span aria-hidden="true" className="text-xs text-muted-foreground">
												→
											</span>
										)}
									</li>
								))}
							</ol>
						</li>
					))}
				</ul>
			)}
		</section>
	);
}
