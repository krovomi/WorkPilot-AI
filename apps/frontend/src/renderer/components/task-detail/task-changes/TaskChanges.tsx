/**
 * The task panel's « Changements » tab, Cockpit layout: the files of the
 * future PR (by folder, by subtask, or drawn as a graph), the opened file's
 * diff, and the agent's activity, all following the live reads of
 * `task-changes-store.ts` (lot L1, docs/architecture/task-changes-live.md).
 *
 * Moments: before the first written file (points to the working documents),
 * while the agent writes (« En direct », « Suivre l'agent »), waiting for
 * review, PR open, and merged (the subtasks' record when no diff is left).
 * Every list comes from git, whatever the project's language or the AI
 * provider that writes.
 */
import {
	AlertCircle,
	Check,
	ExternalLink,
	FileText,
	FolderTree,
	GitPullRequest,
	ListTree,
	Loader2,
	Network,
	Plus,
	X,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type { SupportedIDE, Task } from "../../../../shared/types";
import { changesFingerprint } from "../../../../shared/utils/task-changes";
import { formatAppTime } from "../../../lib/date-format";
import { cn } from "../../../lib/utils";
import { useSettingsStore } from "../../../stores/settings-store";
import { Button } from "../../ui/button";
import { ScrollArea } from "../../ui/scroll-area";
import { TaskChangeGraph } from "../TaskChangeGraph";
import { ChangeDiffPane } from "./ChangeDiffPane";
import type { ChangesFocusRequest } from "./changes-focus";
import { ChangesActivity } from "./ChangesActivity";
import { ChangesTree } from "./ChangesTree";
import {
	type ChangesPhase,
	type ChangeViewEntry,
	changesEntries,
	changesPhase,
	groupBySubtask,
} from "./changes-view-model";
import { useTaskChanges } from "./use-task-changes";

export type ChangesView = "folders" | "subtasks" | "graph";

interface TaskChangesProps {
	task: Task;
	/** The task's project: a merged task's recorded files are read there. */
	projectPath?: string;
	isRunning: boolean;
	/** Switch the panel to another tab: the working documents, the review. */
	onOpenTab: (tab: "files" | "overview") => void;
	/** « Documents de travail » is shown (offered before the first file). */
	canOpenWorkingDocs?: boolean;
	/** The task waits for a review (« Voir la revue »). */
	canOpenReview?: boolean;
	/** Where another part of the panel asked the tab to open (changes-focus.ts). */
	focus?: ChangesFocusRequest | null;
}

const VIEWS: { id: ChangesView; icon: typeof FolderTree }[] = [
	{ id: "folders", icon: FolderTree },
	{ id: "subtasks", icon: ListTree },
	{ id: "graph", icon: Network },
];

export function TaskChanges({
	task,
	projectPath,
	isRunning,
	onOpenTab,
	canOpenWorkingDocs = false,
	canOpenReview = false,
	focus = null,
}: TaskChangesProps) {
	const { t } = useTranslation(["tasks"]);
	const preferredIDE = useSettingsStore((s) => s.settings.preferredIDE);
	const subtasks = task.subtasks ?? [];
	const { snapshot, error: watchError } = useTaskChanges(task.id, subtasks);

	const merged = task.status === "done";
	const { entries, recorded } = useMemo(
		() => changesEntries(snapshot, subtasks, merged),
		[snapshot, subtasks, merged],
	);
	const phase = changesPhase({ status: task.status, isRunning, fileCount: entries.length });

	// A subtask asked by the panel: only the files it wrote, until cleared.
	const [subtaskFilter, setSubtaskFilter] = useState<string | null>(null);
	const filterSection = useMemo(
		() =>
			subtaskFilter === null
				? null
				: (groupBySubtask(entries, subtasks).find((section) => section.subtaskId === subtaskFilter) ?? {
						subtaskId: subtaskFilter,
						number: subtasks.findIndex((s) => s.id === subtaskFilter) + 1 || null,
						title: subtasks.find((s) => s.id === subtaskFilter)?.title ?? "",
						status: null,
						files: [],
					}),
		[entries, subtasks, subtaskFilter],
	);
	const shown = filterSection ? filterSection.files : entries;
	const live = phase === "live";

	const [view, setView] = useState<ChangesView>(subtasks.length > 0 ? "subtasks" : "folders");
	const [selectedPath, setSelectedPath] = useState<string | null>(null);
	const [follow, setFollow] = useState(true);
	// A file asked by the panel, opened as soon as a read lists it.
	const wantedPath = useRef<string | null>(null);

	// Each request once, by its sequence number.
	const appliedSeq = useRef(0);
	useEffect(() => {
		if (!focus || focus.seq === appliedSeq.current) return;
		appliedSeq.current = focus.seq;
		setSubtaskFilter(focus.subtaskId ?? null);
		if (focus.path) {
			setFollow(false);
			wantedPath.current = focus.path;
		}
	}, [focus]);

	// The worktree's folder, for « Ouvrir le worktree » and a recorded file's read.
	const [worktreePath, setWorktreePath] = useState<string | null>(null);
	const worktreeExists = snapshot?.exists ?? false;
	useEffect(() => {
		let cancelled = false;
		// Read again when the worktree appears (first write) or goes (merged).
		if (!worktreeExists) setWorktreePath(null);
		globalThis.electronAPI
			.getWorktreeStatus(task.id)
			.then((result) => {
				// A worktree without a path has nothing to open.
				const path = result.data?.exists ? result.data.worktreePath : undefined;
				if (!cancelled) setWorktreePath(path ?? null);
			})
			// No status: nothing to open, the list still shows.
			.catch(() => undefined);
		return () => {
			cancelled = true;
		};
	}, [task.id, worktreeExists]);

	const paths = useMemo(() => new Set(shown.map((e) => e.path)), [shown]);
	const writingPath =
		live && snapshot?.lastChangedPath && paths.has(snapshot.lastChangedPath)
			? snapshot.lastChangedPath
			: null;

	// Follow the agent while it writes; else keep the pick, or open the first file.
	useEffect(() => {
		const wanted = wantedPath.current;
		if (wanted && paths.has(wanted)) {
			wantedPath.current = null;
			setSelectedPath(wanted);
			return;
		}
		if (live && follow && writingPath) {
			setSelectedPath(writingPath);
			return;
		}
		setSelectedPath((current) =>
			current && paths.has(current) ? current : (shown[0]?.path ?? null),
		);
	}, [live, follow, writingPath, paths, shown]);

	const pick = useCallback((path: string) => {
		setFollow(false);
		setSelectedPath(path);
	}, []);

	const selected = shown.find((e) => e.path === selectedPath) ?? null;
	const fingerprint = useMemo(() => changesFingerprint(snapshot?.files ?? []), [snapshot]);

	// Offered only with an IDE set and a folder to open.
	const openInIDE = useCallback(
		(target: string) => {
			globalThis.electronAPI.worktreeOpenInIDE(target, preferredIDE as SupportedIDE).catch((err: unknown) => {
				console.error("Failed to open in IDE:", err);
			});
		},
		[preferredIDE],
	);
	const ideTarget = worktreePath ?? (recorded ? (projectPath ?? null) : null);

	const failure = snapshot?.error ?? watchError;
	if (!snapshot && failure === undefined) {
		return (
			<div className="flex h-full items-center justify-center gap-2 text-sm text-muted-foreground">
				<Loader2 className="h-4 w-4 animate-spin" aria-hidden />
				{t("tasks:changes.loading")}
			</div>
		);
	}

	return (
		<div className="flex h-full flex-col">
			<ChangesBar
				task={task}
				phase={phase}
				entries={entries}
				updatedAt={snapshot?.updatedAt}
				baseBranch={snapshot?.baseBranch ?? task.metadata?.baseBranch ?? null}
				view={phase === "waiting" || entries.length === 0 ? null : view}
				onView={setView}
				onOpenWorktree={worktreePath && preferredIDE ? () => openInIDE(worktreePath) : undefined}
				onOpenReview={canOpenReview ? () => onOpenTab("overview") : undefined}
			/>
			{failure !== undefined && failure !== null && entries.length === 0 ? (
				<FailureNotice detail={failure} />
			) : phase === "waiting" || entries.length === 0 ? (
				<NothingYet
					phase={phase}
					running={isRunning}
					onOpenWorkingDocs={canOpenWorkingDocs ? () => onOpenTab("files") : undefined}
				/>
			) : view === "graph" ? (
				<div className="min-h-0 flex-1">
					<TaskChangeGraph task={task} refreshKey={fingerprint} />
				</div>
			) : (
				<div className="flex min-h-0 flex-1">
					<ScrollArea className="w-72 shrink-0 border-r border-border">
						{snapshot?.truncated && (
							<p className="px-4 pt-3 text-2xs text-warning">{t("tasks:changes.truncated")}</p>
						)}
						{recorded && (
							<p className="px-4 pt-3 text-2xs text-muted-foreground">{t("tasks:changes.fromSubtasks")}</p>
						)}
						{filterSection && (
							<SubtaskFilterChip
								number={filterSection.number}
								title={filterSection.title}
								empty={filterSection.files.length === 0}
								onClear={() => setSubtaskFilter(null)}
							/>
						)}
						<ChangesTree
							entries={shown}
							grouping={filterSection ? "folders" : view}
							subtasks={subtasks}
							selectedPath={selectedPath}
							writingPath={writingPath}
							onSelect={pick}
						/>
					</ScrollArea>
					<div className="min-w-0 flex-1">
						{selected && (
							<ChangeDiffPane
								taskId={task.id}
								entry={selected}
								readRoot={worktreePath ?? projectPath ?? null}
								version={entryVersion(selected)}
								follow={live ? { on: follow, toggle: () => setFollow((on) => !on) } : undefined}
								onOpenInIDE={ideTarget && preferredIDE ? () => openInIDE(ideTarget) : undefined}
							/>
						)}
					</div>
					<div className="hidden lg:block">
						<ChangesActivity taskId={task.id} live={live} onSelect={pick} listed={paths} />
					</div>
				</div>
			)}
		</div>
	);
}

function SubtaskFilterChip({
	number,
	title,
	empty,
	onClear,
}: {
	number: number | null;
	title: string;
	empty: boolean;
	onClear: () => void;
}) {
	const { t } = useTranslation(["tasks"]);
	return (
		<div className="px-3 pt-3">
			<div className="flex items-center gap-1.5 rounded-md border border-primary/40 bg-primary/10 py-1 pr-1 pl-2 text-2xs text-foreground">
				<ListTree className="h-3 w-3 shrink-0 text-primary" aria-hidden />
				<span className="min-w-0 flex-1 truncate" title={title}>
					{number === null
						? t("tasks:changes.filter.subtaskUnnumbered", { title })
						: t("tasks:changes.filter.subtask", { number, title })}
				</span>
				<button
					type="button"
					onClick={onClear}
					aria-label={t("tasks:changes.filter.clear")}
					title={t("tasks:changes.filter.clear")}
					className="grid h-5 w-5 shrink-0 place-items-center rounded text-muted-foreground hover:bg-secondary hover:text-foreground"
				>
					<X className="h-3 w-3" aria-hidden />
				</button>
			</div>
			{empty && <p className="mt-2 px-1 text-2xs text-muted-foreground">{t("tasks:changes.filter.empty")}</p>}
		</div>
	);
}

function entryVersion(entry: ChangeViewEntry): string {
	return [entry.status, entry.additions, entry.deletions, entry.uncommitted, entry.oldPath].join("|");
}

const PILL: Record<ChangesPhase, string> = {
	waiting: "bg-muted text-muted-foreground",
	live: "bg-success/15 text-success",
	review: "bg-warning/15 text-warning",
	prOpen: "bg-info/15 text-info",
	merged: "bg-primary/15 text-primary",
};

function ChangesBar({
	task,
	phase,
	entries,
	updatedAt,
	baseBranch,
	view,
	onView,
	onOpenWorktree,
	onOpenReview,
}: {
	task: Task;
	phase: ChangesPhase;
	entries: ChangeViewEntry[];
	updatedAt?: string;
	baseBranch: string | null;
	view: ChangesView | null;
	onView: (view: ChangesView) => void;
	onOpenWorktree?: () => void;
	onOpenReview?: () => void;
}) {
	const { t } = useTranslation(["tasks"]);
	const additions = entries.reduce((sum, e) => sum + (e.additions ?? 0), 0);
	const deletions = entries.reduce((sum, e) => sum + (e.deletions ?? 0), 0);
	const uncommitted = entries.filter((e) => e.uncommitted).length;
	const prUrl = task.prUrl ?? task.metadata?.prUrl;
	const counted = entries.some((e) => e.additions !== undefined);

	return (
		<div className="flex shrink-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-border px-4 py-2.5">
			<span
				className={cn(
					"inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-2xs font-semibold",
					PILL[phase],
				)}
			>
				{phase === "live" && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-success" aria-hidden />}
				{phase === "merged" && <Check className="h-3 w-3" aria-hidden />}
				{phase === "prOpen" && <GitPullRequest className="h-3 w-3" aria-hidden />}
				{t(`tasks:changes.phase.${phase}`)}
			</span>
			{phase === "waiting" ? (
				<span className="text-xs text-muted-foreground">
					{task.status === "in_progress" ? t("tasks:changes.waitingRunning") : t("tasks:changes.waitingIdle")}
				</span>
			) : (
				<span className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
					{phase === "merged" && baseBranch && (
						<span>{t("tasks:changes.mergedInto", { branch: baseBranch })}</span>
					)}
					{prUrl && (
						<button
							type="button"
							onClick={() => void globalThis.electronAPI.openExternal(prUrl)}
							className="inline-flex items-center gap-1 text-foreground hover:underline"
						>
							{t("tasks:changes.openPr")}
							<ExternalLink className="h-3 w-3" aria-hidden />
						</button>
					)}
					<span className="font-medium text-foreground">
						{t("tasks:changes.fileCount", { count: entries.length })}
					</span>
					{counted && (
						<span className="font-mono">
							<span className="text-success">{`+${additions}`}</span>{" "}
							<span className="text-destructive">{`−${deletions}`}</span>
						</span>
					)}
					{uncommitted > 0 && <span>{t("tasks:changes.uncommitted", { count: uncommitted })}</span>}
					{updatedAt && phase === "live" && (
						<span>
							{t("tasks:changes.updatedAt", {
								time: formatAppTime(updatedAt, { hour: "2-digit", minute: "2-digit", second: "2-digit" }),
							})}
						</span>
					)}
				</span>
			)}
			<span className="ml-auto flex flex-wrap items-center gap-2">
				{view && (
					<fieldset
						aria-label={t("tasks:changes.view.label")}
						className="m-0 inline-flex gap-0.5 rounded-md border border-border bg-secondary/30 p-0.5"
					>
						{VIEWS.map(({ id, icon: Icon }) => (
							<button
								key={id}
								type="button"
								aria-pressed={view === id}
								onClick={() => onView(id)}
								className={cn(
									"inline-flex items-center gap-1 rounded px-2 py-0.5 text-2xs transition-colors",
									view === id
										? "bg-card font-semibold text-foreground shadow-sm ring-1 ring-border"
										: "text-muted-foreground hover:text-foreground",
								)}
							>
								<Icon className="h-3 w-3" aria-hidden />
								{t(`tasks:changes.view.${id}`)}
							</button>
						))}
					</fieldset>
				)}
				{onOpenWorktree && (
					<Button variant="outline" size="sm" className="h-7 gap-1.5 text-xs" onClick={onOpenWorktree}>
						<ExternalLink className="h-3.5 w-3.5" aria-hidden />
						{t("tasks:changes.openWorktree")}
					</Button>
				)}
				{onOpenReview && (
					<Button size="sm" className="h-7 text-xs" onClick={onOpenReview}>
						{t("tasks:changes.openReview")}
					</Button>
				)}
			</span>
		</div>
	);
}

function NothingYet({
	phase,
	running,
	onOpenWorkingDocs,
}: {
	phase: ChangesPhase;
	running: boolean;
	onOpenWorkingDocs?: () => void;
}) {
	const { t } = useTranslation(["tasks"]);
	const merged = phase === "merged";
	return (
		<div className="flex flex-1 items-center justify-center p-6">
			<div className="max-w-md text-center">
				<div className="relative mx-auto mb-5 h-16 w-20">
					<div className="absolute top-0 left-1 h-14 w-14 rounded-lg border border-border bg-card p-2.5">
						<div className="mb-1.5 h-1 w-8 rounded bg-muted-foreground/30" />
						<div className="mb-1.5 h-1 w-9 rounded bg-success/60" />
						<div className="h-1 w-6 rounded bg-destructive/60" />
					</div>
					<div className="absolute right-0 bottom-0 grid h-8 w-8 place-items-center rounded-full border border-primary/60 bg-primary/20 text-primary">
						<Plus className="h-4 w-4" aria-hidden />
					</div>
				</div>
				<p className="mb-3 font-semibold text-foreground">
					{merged ? t("tasks:changes.empty.mergedTitle") : t("tasks:changes.empty.title")}
				</p>
				<p className="mb-5 text-sm text-muted-foreground">
					{merged
						? t("tasks:changes.empty.mergedBody")
						: running
							? t("tasks:changes.empty.bodyRunning")
							: t("tasks:changes.empty.bodyIdle")}
				</p>
				{onOpenWorkingDocs && !merged && (
					<Button variant="outline" size="sm" className="gap-1.5" onClick={onOpenWorkingDocs}>
						<FileText className="h-3.5 w-3.5" aria-hidden />
						{t("tasks:changes.empty.openWorkingDocs")}
					</Button>
				)}
			</div>
		</div>
	);
}

function FailureNotice({ detail }: { detail: string }) {
	const { t } = useTranslation(["tasks"]);
	return (
		<div className="flex flex-1 items-center justify-center p-6">
			<div className="max-w-md text-center">
				<AlertCircle className="mx-auto mb-2 h-7 w-7 text-destructive" aria-hidden />
				<p className="text-sm text-destructive">{t("tasks:changes.error")}</p>
				{detail && <p className="mt-1 break-all text-2xs text-muted-foreground">{detail}</p>}
			</div>
		</div>
	);
}
