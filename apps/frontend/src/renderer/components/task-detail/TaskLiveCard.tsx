import { FileDiff, MessageSquare, Radio, ScrollText } from "lucide-react";
import { useTranslation } from "react-i18next";
import type { Task } from "../../../shared/types";
import { useFormatRelativeTime } from "../../hooks/useFormatRelativeTime";
import { cn } from "../../lib/utils";
import { executionPhaseLabelKey } from "../PhaseProgressIndicator";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import type { OpenChanges } from "./task-changes/changes-focus";
import { useTaskChanges } from "./task-changes/use-task-changes";

export interface TaskLiveCardProps {
	readonly task: Task;
	/** What the agent works on now: the subtask in progress, else its last message. */
	readonly activity?: string | null;
	/** Opens the Logs tab of the panel. */
	readonly onOpenLogs?: () => void;
	/** Opens the Subtasks tab, where the person can write to the agent. */
	readonly onOpenSubtasks?: () => void;
	/** Opens the « Changements » tab, on a file when one is given. */
	readonly onOpenChanges?: OpenChanges;
}

/** Phases where the run waits instead of working. */
const WAITING_PHASES = new Set(["rate_limit_paused", "auth_failure_paused"]);

/**
 * « En ce moment » : what a running task is doing, at the top of Avancement.
 *
 * During a run every other card of the tab is silent (review, CI, PR come
 * later; goal and Best-of-N are set before a run), so the tab opened by
 * default showed the task sheet over an empty pane. The run's live state was
 * only in the header bar, the Subtasks tab and the Logs tab: this card says it
 * where the person lands, and leads to those tabs.
 *
 * Renders nothing when the task is not running.
 */
export function TaskLiveCard({
	task,
	activity,
	onOpenLogs,
	onOpenSubtasks,
	onOpenChanges,
}: TaskLiveCardProps) {
	const { t } = useTranslation(["tasks"]);
	const formatRelativeTime = useFormatRelativeTime();

	if (task.status !== "in_progress") return null;

	const progress = task.executionProgress;
	const phase = progress?.phase ?? "idle";
	const waiting = WAITING_PHASES.has(phase);
	const phaseLabel =
		phase === "idle" ? t("tasks:panel.live.starting") : t(executionPhaseLabelKey(phase));
	const total = task.subtasks.length;
	const done = task.subtasks.filter(
		(s) => s.status === "completed" || s.status === "blocked",
	).length;
	const since = progress?.startedAt ? formatRelativeTime(progress.startedAt) : null;

	return (
		<div className="rounded-lg border border-info/30 bg-info/5 p-3">
			<div className="flex flex-wrap items-center gap-2">
				<Radio
					className={cn("h-4 w-4 shrink-0", waiting ? "text-warning" : "text-info animate-pulse")}
					aria-hidden
				/>
				<span className="text-sm font-medium">{t("tasks:panel.live.title")}</span>
				<Badge variant={waiting ? "warning" : "info"} className="text-3xs">
					{phaseLabel}
				</Badge>
				{since && (
					<span className="text-xs text-muted-foreground">
						{t("tasks:panel.live.since", { when: since })}
					</span>
				)}
			</div>

			<p className="mt-2 text-sm break-words">
				{activity ?? <span className="text-muted-foreground">{t("tasks:panel.live.noActivity")}</span>}
			</p>

			{total > 0 && (
				<p className="mt-1 text-xs text-muted-foreground">
					{t("tasks:panel.live.subtasks", { done, total })}
				</p>
			)}

			{onOpenChanges && <LiveChanges task={task} onOpenChanges={onOpenChanges} />}

			{(onOpenLogs || onOpenSubtasks || onOpenChanges) && (
				<div className="mt-3 flex flex-wrap gap-2">
					{onOpenChanges && (
						<Button size="sm" variant="outline" onClick={() => onOpenChanges()}>
							<FileDiff className="mr-1 h-3.5 w-3.5" aria-hidden />
							{t("tasks:panel.live.openChanges")}
						</Button>
					)}
					{onOpenLogs && (
						<Button size="sm" variant="outline" onClick={onOpenLogs}>
							<ScrollText className="mr-1 h-3.5 w-3.5" aria-hidden />
							{t("tasks:panel.live.openLogs")}
						</Button>
					)}
					{onOpenSubtasks && (
						<Button size="sm" variant="ghost" onClick={onOpenSubtasks}>
							<MessageSquare className="mr-1 h-3.5 w-3.5" aria-hidden />
							{t("tasks:panel.live.steer")}
						</Button>
					)}
				</div>
			)}
		</div>
	);
}

/**
 * The future PR as the agent writes it: how many files, the lines, and the
 * file written last, which opens in « Changements ». Mounted only while the
 * task runs, so the watch lives as long as the card shows.
 */
function LiveChanges({ task, onOpenChanges }: { task: Task; onOpenChanges: OpenChanges }) {
	const { t } = useTranslation(["tasks"]);
	const { snapshot } = useTaskChanges(task.id, task.subtasks);
	if (!snapshot?.exists || snapshot.files.length === 0) return null;
	const last = snapshot.lastChangedPath;
	return (
		<p className="mt-1 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
			<span>{t("tasks:panel.live.files", { count: snapshot.files.length })}</span>
			<span className="font-mono">
				<span className="text-success">{`+${snapshot.additions}`}</span>{" "}
				<span className="text-destructive">{`−${snapshot.deletions}`}</span>
			</span>
			{last && (
				<button
					type="button"
					onClick={() => onOpenChanges({ path: last })}
					title={last}
					className="min-w-0 max-w-full truncate text-left hover:text-foreground hover:underline"
				>
					{t("tasks:panel.live.lastFile", { path: last })}
				</button>
			)}
		</p>
	);
}
