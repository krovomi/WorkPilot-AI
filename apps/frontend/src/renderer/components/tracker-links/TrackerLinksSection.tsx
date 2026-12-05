/**
 * « Tickets liés » in a task's detail: the tickets the card is linked to,
 * imported or linked by hand, each with its key, title and status, opened in
 * its tracker; link one, change or unlink it, or write on an imported ticket
 * the comment that names the card. Design: docs/architecture/tracker-links.md.
 */
import { ExternalLink, Link2, Loader2, MessageSquare } from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { type CardTrackerLink, cardTrackerLinks, type TrackerKind } from "../../../shared/tracker-links";
import type { Task } from "../../../shared/types";
import { toast } from "../../hooks/use-toast";
import { trackerLinkErrorText } from "../../lib/tracker-link-errors";
import { useTaskStore } from "../../stores/task-store";
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from "../ui/alert-dialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { TrackerLinkDialog } from "./TrackerLinkDialog";
import { TrackerLogo } from "./tracker-logo";

export function TrackerLinksSection({ task, editable = true }: { readonly task: Task; readonly editable?: boolean }) {
	const { t } = useTranslation(["trackerLinks"]);
	const updateTask = useTaskStore((s) => s.updateTask);
	const links = cardTrackerLinks(task.metadata);
	const [dialog, setDialog] = useState<{ tracker: TrackerKind | null } | null>(null);
	const [unlinking, setUnlinking] = useState<CardTrackerLink | null>(null);
	const [busy, setBusy] = useState<TrackerKind | null>(null);

	const unlink = async (link: CardTrackerLink) => {
		setBusy(link.tracker);
		try {
			const result = await globalThis.electronAPI.unlinkTrackerTicket(task.projectId, task.id, link.tracker);
			if (!result.success || !result.data) {
				toast({
					title: t("trackerLinks:toast.unlinkFailed"),
					description: trackerLinkErrorText(result.error, t),
					variant: "destructive",
				});
				return;
			}
			updateTask(task.id, { metadata: result.data.metadata });
			toast({
				title: t("trackerLinks:toast.unlinked", { key: link.label }),
				...(result.data.commentError
					? {
							description: t("trackerLinks:toast.uncommentFailed", {
								error: trackerLinkErrorText(result.data.commentError, t),
							}),
							variant: "destructive" as const,
						}
					: {}),
			});
		} finally {
			setBusy(null);
			setUnlinking(null);
		}
	};

	const mention = async (link: CardTrackerLink) => {
		setBusy(link.tracker);
		try {
			const result = await globalThis.electronAPI.linkTrackerTicket(task.projectId, task.id, link.tracker, link.key, {
				comment: true,
			});
			if (!result.success || !result.data) {
				toast({
					title: t("trackerLinks:toast.failed"),
					description: trackerLinkErrorText(result.error, t),
					variant: "destructive",
				});
				return;
			}
			updateTask(task.id, { metadata: result.data.metadata });
			if (result.data.commentError) {
				toast({
					title: t("trackerLinks:toast.linked", { key: link.label }),
					description: t("trackerLinks:toast.commentFailed", {
						error: trackerLinkErrorText(result.data.commentError, t),
					}),
					variant: "destructive",
				});
			} else {
				toast({ title: t("trackerLinks:toast.linkedCommented") });
			}
		} finally {
			setBusy(null);
		}
	};

	return (
		<div>
			<div className="mb-1.5 flex items-center justify-between gap-2">
				<h3 className="flex items-center gap-1.5 text-xs font-medium uppercase tracking-wide text-muted-foreground">
					<Link2 className="h-3 w-3 text-info" />
					{t("trackerLinks:section.title")}
				</h3>
				{editable && (
					<Button type="button" size="sm" variant="ghost" className="h-6 px-2 text-xs" onClick={() => setDialog({ tracker: null })}>
						{t("trackerLinks:section.link")}
					</Button>
				)}
			</div>
			{links.length === 0 ? (
				<p className="text-sm text-muted-foreground">{t("trackerLinks:section.empty")}</p>
			) : (
				<ul className="space-y-2">
					{links.map((link) => {
						const tracker = t(`trackerLinks:trackers.${link.tracker}`);
						const commented = Boolean(link.record?.comment);
						return (
							<li key={link.tracker} className="rounded-md border border-border p-2 text-sm">
								<div className="flex flex-wrap items-center gap-2">
									<TrackerLogo tracker={link.tracker} alt={tracker} />
									{link.url ? (
										<button
											type="button"
											className="flex items-center gap-1 border-none bg-transparent p-0 font-mono text-info hover:underline"
											onClick={() => link.url && globalThis.electronAPI.openExternal(link.url)}
											title={t("trackerLinks:section.open", { key: link.label, tracker })}
										>
											{link.label}
											<ExternalLink className="h-3 w-3" />
										</button>
									) : (
										<span className="font-mono">{link.label}</span>
									)}
									{link.state && (
										<Badge variant="outline" className="text-3xs">
											{link.state}
										</Badge>
									)}
									{!link.record && (
										<Badge variant="secondary" className="text-3xs">
											{t("trackerLinks:section.imported")}
										</Badge>
									)}
									{editable && (
										<span className="ml-auto flex gap-1">
											<Button
												type="button"
												size="sm"
												variant="ghost"
												className="h-6 px-2 text-xs"
												disabled={busy !== null}
												onClick={() => setDialog({ tracker: link.tracker })}
											>
												{t("trackerLinks:section.change")}
											</Button>
											<Button
												type="button"
												size="sm"
												variant="ghost"
												className="h-6 px-2 text-xs text-destructive"
												disabled={busy !== null}
												onClick={() => setUnlinking(link)}
											>
												{t("trackerLinks:section.unlink")}
											</Button>
										</span>
									)}
								</div>
								{link.title && <p className="mt-1 text-foreground/80">{link.title}</p>}
								<p className="mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
									<MessageSquare className="h-3 w-3" aria-hidden="true" />
									{commented
										? t("trackerLinks:section.commented", { tracker })
										: t("trackerLinks:section.notCommented", { tracker })}
									{!commented && editable && (
										<Button
											type="button"
											size="sm"
											variant="link"
											className="h-auto p-0 text-xs"
											disabled={busy !== null}
											onClick={() => void mention(link)}
										>
											{busy === link.tracker ? (
												<Loader2 className="h-3 w-3 animate-spin" />
											) : (
												t("trackerLinks:section.comment", { tracker })
											)}
										</Button>
									)}
								</p>
							</li>
						);
					})}
				</ul>
			)}

			{dialog && (
				<TrackerLinkDialog
					task={task}
					open
					tracker={dialog.tracker}
					onOpenChange={() => setDialog(null)}
				/>
			)}

			{unlinking && (
				<AlertDialog
					open
					onOpenChange={() => {
						// It waits for an unlink under way.
						if (busy === null) setUnlinking(null);
					}}
				>
					<AlertDialogContent>
						<AlertDialogHeader>
							<AlertDialogTitle>{t("trackerLinks:unlink.title", { key: unlinking.label })}</AlertDialogTitle>
							<AlertDialogDescription>
								{t(unlinking.record?.comment ? "trackerLinks:unlink.bodyComment" : "trackerLinks:unlink.body", {
									tracker: t(`trackerLinks:trackers.${unlinking.tracker}`),
								})}
							</AlertDialogDescription>
						</AlertDialogHeader>
						<AlertDialogFooter>
							<AlertDialogCancel disabled={busy !== null}>{t("trackerLinks:unlink.cancel")}</AlertDialogCancel>
							<AlertDialogAction
								disabled={busy !== null}
								onClick={(e) => {
									e.preventDefault();
									void unlink(unlinking);
								}}
							>
								{t("trackerLinks:unlink.confirm")}
							</AlertDialogAction>
						</AlertDialogFooter>
					</AlertDialogContent>
				</AlertDialog>
			)}
		</div>
	);
}
