/**
 * The right rail of the « Changements » tab: what the agent just did, newest
 * first — a file created, changed, deleted, renamed or put back, a subtask
 * finished — as the live reads revealed it since the panel opened.
 */
import { useTranslation } from "react-i18next";
import { formatAppTime } from "../../../lib/date-format";
import { cn } from "../../../lib/utils";
import { useTaskChangesActivityStore } from "../../../stores/task-changes-activity-store";
import { ScrollArea } from "../../ui/scroll-area";
import { type ActivityEvent, splitPath } from "./changes-view-model";

const EMPTY: ActivityEvent[] = [];

interface ChangesActivityProps {
	taskId: string;
	live: boolean;
	/** Open a file of the list from its event. */
	onSelect: (path: string) => void;
	/** Paths the list still holds: an event about another one is not a link. */
	listed: Set<string>;
}

export function ChangesActivity({ taskId, live, onSelect, listed }: ChangesActivityProps) {
	const { t } = useTranslation(["tasks"]);
	const events = useTaskChangesActivityStore((s) => s.byTask[taskId] ?? EMPTY);

	return (
		<aside
			aria-label={t("tasks:changes.activity.title")}
			className="flex h-full w-60 shrink-0 flex-col border-l border-border"
		>
			<div className="flex items-center justify-between px-3 pt-3 pb-2">
				<span className="text-2xs font-semibold text-muted-foreground">
					{t("tasks:changes.activity.title")}
				</span>
				{live && (
					<span className="text-3xs font-medium text-success">
						{t("tasks:changes.activity.live")}
					</span>
				)}
			</div>
			<ScrollArea className="flex-1">
				{events.length === 0 ? (
					<p className="px-3 py-2 text-2xs text-muted-foreground">
						{live ? t("tasks:changes.activity.emptyLive") : t("tasks:changes.activity.empty")}
					</p>
				) : (
					<ol className="space-y-2.5 px-3 pb-3">
						{events.map((event, index) => (
							<ActivityRow
								key={event.id}
								event={event}
								newest={index === 0 && live}
								link={event.kind !== "subtaskDone" && listed.has(event.label)}
								onSelect={onSelect}
							/>
						))}
					</ol>
				)}
			</ScrollArea>
		</aside>
	);
}

function ActivityRow({
	event,
	newest,
	link,
	onSelect,
}: {
	event: ActivityEvent;
	newest: boolean;
	link: boolean;
	onSelect: (path: string) => void;
}) {
	const { t } = useTranslation(["tasks"]);
	const subject =
		event.kind === "subtaskDone" ? event.label : splitPath(event.label).name;
	const counts = [
		event.additions ? `+${event.additions}` : "",
		event.deletions ? `−${event.deletions}` : "",
	]
		.filter(Boolean)
		.join(" ");
	return (
		<li className="flex gap-2 text-2xs leading-snug">
			<span className="w-10 shrink-0 tabular-nums text-muted-foreground">
				{formatAppTime(event.at, { hour: "2-digit", minute: "2-digit" })}
			</span>
			<span className="min-w-0 flex-1 break-words text-muted-foreground">
				{newest && (
					<span className="mr-1 inline-block h-1.5 w-1.5 rounded-full bg-success align-middle" aria-hidden />
				)}
				<span className={cn(event.kind === "subtaskDone" && "font-medium text-primary")}>
					{t(`tasks:changes.activity.kind.${event.kind}`)}
				</span>{" "}
				{link ? (
					<button
						type="button"
						title={event.label}
						onClick={() => onSelect(event.label)}
						className="font-semibold text-foreground hover:underline focus:outline-none focus-visible:underline"
					>
						{subject}
					</button>
				) : (
					<span className="font-semibold text-foreground" title={event.label}>
						{subject}
					</span>
				)}
				{counts && <span className="ml-1 font-mono">{counts}</span>}
			</span>
		</li>
	);
}
