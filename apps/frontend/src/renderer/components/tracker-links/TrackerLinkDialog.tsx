/**
 * Link a card to a ticket of one of the project's trackers, or change its
 * ticket: the key typed (or the ticket's address pasted) is read from the
 * tracker first, so the person sees the ticket before linking it. Linking
 * can write one comment on the ticket naming the card, shown here as it will
 * read. Design: docs/architecture/tracker-links.md.
 */
import { AlertTriangle, Link2, Loader2 } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	cardTrackerLinks,
	normalizeTrackerKey,
	type TrackerKind,
	type TrackerTicket,
	trackerKeyLabel,
	trackerKeyOf,
} from "../../../shared/tracker-links";
import type { Task } from "../../../shared/types";
import { toast } from "../../hooks/use-toast";
import { trackerLinkErrorText } from "../../lib/tracker-link-errors";
import { cn } from "../../lib/utils";
import { useProjectStore } from "../../stores/project-store";
import { useTaskStore } from "../../stores/task-store";
import { Button } from "../ui/button";
import { Checkbox } from "../ui/checkbox";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "../ui/dialog";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { TrackerLogo } from "./tracker-logo";

interface TrackerLinkDialogProps {
	readonly task: Task;
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	/** The tracker to start on (changing its ticket); else the first the project has. */
	readonly tracker?: TrackerKind | null;
}

export function TrackerLinkDialog({ task, open, onOpenChange, tracker: initialTracker }: TrackerLinkDialogProps) {
	if (!open) return null;
	return <TrackerLinkForm task={task} onOpenChange={onOpenChange} initialTracker={initialTracker ?? null} />;
}

function TrackerLinkForm({
	task,
	onOpenChange,
	initialTracker,
}: {
	readonly task: Task;
	readonly onOpenChange: (open: boolean) => void;
	readonly initialTracker: TrackerKind | null;
}) {
	const { t } = useTranslation(["trackerLinks", "tasks", "settings"]);
	const projectName = useProjectStore((s) => s.projects.find((p) => p.id === task.projectId)?.name ?? "");
	const tasks = useTaskStore((s) => s.tasks);
	const updateTask = useTaskStore((s) => s.updateTask);

	const metadata = task.metadata;
	const [trackers, setTrackers] = useState<TrackerKind[] | null>(null);
	const [tracker, setTracker] = useState<TrackerKind | null>(initialTracker);
	const [draft, setDraft] = useState("");
	const [ticket, setTicket] = useState<TrackerTicket | null>(null);
	const [lookupError, setLookupError] = useState<string | null>(null);
	const [checking, setChecking] = useState(false);
	const [comment, setComment] = useState(true);
	const [linking, setLinking] = useState(false);

	useEffect(() => {
		let live = true;
		void globalThis.electronAPI.getAvailableTrackers(task.projectId).then((result) => {
			if (!live) return;
			const list = result.success && result.data ? result.data : [];
			setTrackers(list);
			// A tracker the card has no ticket of yet comes first.
			const unlinked = list.find((kind) => !trackerKeyOf(metadata, kind));
			setTracker((current) => (current && list.includes(current) ? current : (unlinked ?? list[0] ?? null)));
		});
		return () => {
			live = false;
		};
	}, [task.projectId, metadata]);

	const trackerName = tracker ? t(`trackerLinks:trackers.${tracker}`) : "";
	const key = tracker ? normalizeTrackerKey(tracker, draft) : null;
	const current = tracker ? trackerKeyOf(task.metadata, tracker) : null;
	// The ticket read is the one the field names now.
	const shown = ticket && tracker && ticket.tracker === tracker && ticket.key === key ? ticket : null;
	const elsewhere = useMemo(() => {
		if (!shown) return null;
		return (
			tasks.find(
				(other) =>
					other.id !== task.id &&
					cardTrackerLinks(other.metadata).some((l) => l.tracker === shown.tracker && l.key === shown.key),
			) ?? null
		);
	}, [shown, tasks, task.id]);
	const alreadyCommented = Boolean(shown && current === shown.key && task.metadata?.trackerLinks?.[shown.tracker]?.comment);

	const check = async () => {
		if (!tracker || !key) return;
		setChecking(true);
		setLookupError(null);
		try {
			const result = await globalThis.electronAPI.lookupTrackerTicket(task.projectId, tracker, key);
			if (result.success && result.data) setTicket(result.data);
			else {
				setTicket(null);
				setLookupError(trackerLinkErrorText(result.error, t));
			}
		} finally {
			setChecking(false);
		}
	};

	const link = async (target: TrackerTicket) => {
		setLinking(true);
		try {
			const result = await globalThis.electronAPI.linkTrackerTicket(
				task.projectId,
				task.id,
				target.tracker,
				target.key,
				{ comment: comment && !alreadyCommented },
			);
			if (!result.success || !result.data) {
				toast({
					title: t("trackerLinks:toast.failed"),
					description: trackerLinkErrorText(result.error, t),
					variant: "destructive",
				});
				return;
			}
			updateTask(task.id, { metadata: result.data.metadata });
			const label = trackerKeyLabel(target.tracker, target.key);
			toast(
				result.data.commentError
					? {
							title: t("trackerLinks:toast.linked", { key: label }),
							description: t("trackerLinks:toast.commentFailed", {
								error: trackerLinkErrorText(result.data.commentError, t),
							}),
							variant: "destructive",
						}
					: {
							title: t("trackerLinks:toast.linked", { key: label }),
							description: result.data.metadata.trackerLinks?.[target.tracker]?.comment
								? t("trackerLinks:toast.linkedCommented")
								: undefined,
						},
			);
			onOpenChange(false);
		} finally {
			setLinking(false);
		}
	};

	const preview =
		shown &&
		t("trackerLinks:comment.body", {
			title: task.title,
			taskId: task.specId,
			project: projectName,
			key: trackerKeyLabel(shown.tracker, shown.key),
			interpolation: { escapeValue: false },
		});

	return (
		<Dialog
			open
			onOpenChange={() => {
				// The dialog only asks to close; it waits for a link under way.
				if (!linking) onOpenChange(false);
			}}
		>
			<DialogContent className="max-w-lg">
				<DialogHeader>
					<DialogTitle className="flex items-center gap-2">
						<Link2 className="h-5 w-5 text-primary" />
						{current && tracker
							? t("trackerLinks:dialog.changeTitle", { tracker: trackerName })
							: t("trackerLinks:dialog.title")}
					</DialogTitle>
					<DialogDescription>{t("trackerLinks:dialog.description")}</DialogDescription>
				</DialogHeader>

				{trackers === null ? (
					<Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden="true" />
				) : trackers.length === 0 || !tracker ? (
					<p className="text-sm text-muted-foreground">{t("trackerLinks:dialog.noTracker")}</p>
				) : (
					<div className="space-y-4">
						{trackers.length > 1 && (
							<fieldset className="space-y-1.5">
								<legend className="text-xs font-medium text-muted-foreground">
									{t("trackerLinks:dialog.tracker")}
								</legend>
								<div className="flex flex-wrap gap-1.5">
									{trackers.map((kind) => (
										<Button
											key={kind}
											type="button"
											size="sm"
											variant={kind === tracker ? "default" : "outline"}
											aria-pressed={kind === tracker}
											onClick={() => {
												setTracker(kind);
												setTicket(null);
												setLookupError(null);
											}}
										>
											<TrackerLogo tracker={kind} alt="" className="mr-1.5" />
											{t(`trackerLinks:trackers.${kind}`)}
										</Button>
									))}
								</div>
							</fieldset>
						)}

						<div className="space-y-1.5">
							<Label htmlFor="tracker-link-key">{t("trackerLinks:dialog.key")}</Label>
							<div className="flex gap-2">
								<Input
									id="tracker-link-key"
									value={draft}
									autoFocus
									onChange={(e) => {
										setDraft(e.target.value);
										setLookupError(null);
									}}
									onKeyDown={(e) => {
										if (e.key === "Enter") {
											e.preventDefault();
											if (shown) void link(shown);
											else void check();
										}
									}}
								/>
								<Button type="button" variant="outline" disabled={!key || checking} onClick={() => void check()}>
									{checking ? <Loader2 className="h-4 w-4 animate-spin" /> : t("trackerLinks:dialog.check")}
								</Button>
							</div>
							<p className={cn("text-xs", draft.trim() && !key ? "text-destructive" : "text-muted-foreground")}>
								{draft.trim() && !key
									? t("trackerLinks:dialog.invalidKey", { tracker: trackerName })
									: t(`trackerLinks:dialog.keyHint.${tracker}`)}
							</p>
							{checking && <p className="text-xs text-muted-foreground">{t("trackerLinks:dialog.checking")}</p>}
							{lookupError && <p className="text-xs text-destructive">{lookupError}</p>}
						</div>

						{shown && (
							<div className="rounded-md border border-border bg-muted/30 p-3 space-y-1">
								<p className="flex items-center gap-1.5 font-mono text-xs text-muted-foreground">
									<TrackerLogo tracker={shown.tracker} alt={trackerName} />
									{shown.state
										? t("trackerLinks:dialog.found", {
												key: trackerKeyLabel(shown.tracker, shown.key),
												state: shown.state,
											})
										: trackerKeyLabel(shown.tracker, shown.key)}
								</p>
								<p className="text-sm font-medium">{shown.title}</p>
								{elsewhere && (
									<p className="flex items-center gap-1.5 text-xs text-warning">
										<AlertTriangle className="h-3 w-3" aria-hidden="true" />
										{t("trackerLinks:dialog.alreadyLinked", { title: elsewhere.title })}
									</p>
								)}
							</div>
						)}

						{shown && !alreadyCommented && (
							<div className="space-y-1.5">
								<div className="flex items-start gap-2">
									<Checkbox
										id="tracker-link-comment"
										checked={comment}
										onCheckedChange={(value) => setComment(value === true)}
									/>
									<Label htmlFor="tracker-link-comment" className="text-sm font-normal leading-snug">
										{t("trackerLinks:dialog.comment")}
									</Label>
								</div>
								{comment && (
									<div className="ml-6 rounded-md bg-muted/40 p-2 text-xs text-muted-foreground">
										<p className="mb-1 font-medium">{t("trackerLinks:dialog.commentPreview")}</p>
										<p>{preview}</p>
									</div>
								)}
							</div>
						)}
					</div>
				)}

				<DialogFooter>
					<Button type="button" variant="outline" disabled={linking} onClick={() => onOpenChange(false)}>
						{t("trackerLinks:dialog.cancel")}
					</Button>
					<Button type="button" disabled={!shown || linking} onClick={shown ? () => void link(shown) : undefined}>
						{linking ? (
							<>
								<Loader2 className="mr-2 h-4 w-4 animate-spin" />
								{t("trackerLinks:dialog.linking")}
							</>
						) : (
							t("trackerLinks:dialog.link")
						)}
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}
