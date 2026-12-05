/**
 * Settings › Planner, the table of every project's scheduled tasks: when
 * each runs, its state, its last and next run as the automations report them,
 * and its switch, edit and delete buttons.
 */
import { Pencil, Trash2 } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { AutomationReason } from "../../../../shared/types";
import { formatAppDateTime } from "../../../lib/date-format";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { Switch } from "../../ui/switch";
import { daysWhen, SHORT } from "./schedule-text";
import type { ScheduleRow } from "./useSchedules";

/** Reasons whose raw message says more than the translated line. */
const RAW_DETAIL = new Set<AutomationReason>(["source_failed", "card_failed", "not_started"]);

interface ScheduleListProps {
	readonly rows: readonly ScheduleRow[];
	readonly editing: boolean;
	readonly onToggle: (row: ScheduleRow, enabled: boolean) => void;
	readonly onEdit: (row: ScheduleRow) => void;
	readonly onDelete: (row: ScheduleRow) => void;
}

function rowStatus(row: ScheduleRow): "paused" | "error" | "active" {
	if (!row.rule.enabled) return "paused";
	return row.state.statuses[row.rule.id]?.lastError ? "error" : "active";
}

const STATUS_STYLE = {
	active: "bg-success/15 text-success",
	paused: "bg-warning/15 text-warning",
	error: "bg-destructive/15 text-destructive",
} as const;

export function ScheduleList({ rows, editing, onToggle, onEdit, onDelete }: ScheduleListProps) {
	const { t } = useTranslation("settings");

	return (
		<div className="overflow-x-auto rounded-md border border-border">
			<table className="w-full text-xs">
				<thead>
					<tr className="border-b border-border bg-muted/40 text-left text-muted-foreground">
						<th className="px-3 py-2 font-medium">{t("planner.list.columns.task")}</th>
						<th className="px-3 py-2 font-medium">{t("planner.list.columns.when")}</th>
						<th className="px-3 py-2 font-medium">{t("planner.list.columns.status")}</th>
						<th className="px-3 py-2 font-medium">{t("planner.list.columns.runs")}</th>
						<th className="px-3 py-2 text-right font-medium">
							<span className="sr-only">{t("planner.list.columns.actions")}</span>
						</th>
					</tr>
				</thead>
				<tbody>
					{rows.map((row) => {
						const { rule, state, project } = row;
						const status = state.statuses[rule.id];
						const next = state.nextRuns?.[rule.id];
						const kind = rowStatus(row);
						const chained = rule.trigger.chain?.length ?? 0;
						return (
							<tr key={`${project.id}:${rule.id}`} className="border-b border-border align-top last:border-0">
								<td className="px-3 py-2">
									<div className="font-medium text-foreground">{rule.name}</div>
									<div className="text-muted-foreground">
										{project.name}
										{state.runsOn === "server" && (
											<span className="ml-1.5 rounded bg-accent px-1.5 py-0.5 text-3xs">
												{t("planner.list.server")}
											</span>
										)}
									</div>
								</td>
								<td className="px-3 py-2">
									<div>
										{rule.trigger.cron !== undefined ? (
											<code className="whitespace-nowrap">{rule.trigger.cron}</code>
										) : (
											daysWhen(t, rule.trigger.time, rule.trigger.days)
										)}
									</div>
									<div className="text-muted-foreground">
										{chained > 0 && (
											<>
												{t("planner.list.chain", { count: chained + 1 })}
												{" · "}
											</>
										)}
										{rule.draft ? t("planner.list.drafts") : t("planner.list.starts")}
									</div>
								</td>
								<td className="px-3 py-2">
									<span className={cn("rounded-full px-2 py-0.5 text-3xs font-medium", STATUS_STYLE[kind])}>
										{t(`planner.list.status.${kind}`)}
									</span>
									{kind === "error" && status?.lastError && (
										<p className="mt-1 text-destructive">
											{t(`automations.reasons.${status.lastError}`)}
											{status.lastErrorDetail && RAW_DETAIL.has(status.lastError) && (
												<span className="text-muted-foreground"> ({status.lastErrorDetail})</span>
											)}
										</p>
									)}
								</td>
								<td className="px-3 py-2 text-muted-foreground">
									<div>
										{next
											? t("planner.list.nextRun", { at: formatAppDateTime(next, SHORT) })
											: t("planner.list.noNextRun")}
									</div>
									<div>
										{status?.lastRunAt
											? t("planner.list.lastRun", { at: formatAppDateTime(status.lastRunAt, SHORT) })
											: t("planner.list.never")}
									</div>
								</td>
								<td className="px-3 py-2">
									<div className="flex items-center justify-end gap-1">
										<Switch
											checked={rule.enabled}
											aria-label={t("automations.enable", { name: rule.name })}
											onCheckedChange={(on) => onToggle(row, on)}
										/>
										<Button
											type="button"
											size="icon"
											variant="ghost"
											aria-label={t("automations.edit", { name: rule.name })}
											disabled={editing}
											onClick={() => onEdit(row)}
										>
											<Pencil className="h-4 w-4" />
										</Button>
										<Button
											type="button"
											size="icon"
											variant="ghost"
											aria-label={t("automations.delete", { name: rule.name })}
											onClick={() => onDelete(row)}
										>
											<Trash2 className="h-4 w-4" />
										</Button>
									</div>
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}
