import type { TFunction } from "i18next";
import type React from "react";
import { cardTrackerLinks } from "../../../shared/tracker-links";
import type { Task } from "../../../shared/types";
import { cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { TrackerLogo } from "./tracker-logo";

/**
 * One badge per ticket the card is linked to, imported or linked by hand
 * (`shared/tracker-links.ts`): the tracker's logo and the ticket's key.
 * Clicking a badge opens the ticket.
 */
export const TrackerBadges: React.FC<{ task: Task; t: TFunction }> = ({ task, t }) => {
	const links = cardTrackerLinks(task.metadata);
	if (links.length === 0) return null;
	return (
		<div className="flex flex-wrap gap-1">
			{links.map((link) => {
				const tracker = t(`trackerLinks:trackers.${link.tracker}`);
				const url = link.url;
				const open = url
					? (e: React.MouseEvent) => {
							e.stopPropagation();
							globalThis.electronAPI?.openExternal?.(url);
						}
					: undefined;
				return (
					<Badge
						key={link.tracker}
						variant="outline"
						className={cn(
							"text-3xs px-1.5 py-0.5 flex w-fit items-center gap-1 bg-muted/40 text-muted-foreground border-border font-mono",
							url && "cursor-pointer hover:bg-muted hover:text-foreground",
						)}
						onClick={open}
						title={t("tasks:labels.openInTracker", { tracker })}
					>
						<TrackerLogo tracker={link.tracker} alt={tracker} />
						{link.label}
					</Badge>
				);
			})}
		</div>
	);
};
