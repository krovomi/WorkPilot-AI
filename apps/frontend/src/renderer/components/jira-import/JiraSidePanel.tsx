/**
 * Jira side panel: Jira issues to drag onto a Kanban column. Jira runs the
 * search (`use-jira-search.ts`: words, JQL, my tickets, current sprint,
 * unfinished, type, status), one page at a time; a row says what the issue
 * brings (points, sprint, epic) and whether it is already on the board.
 * The panel itself is `WorkItemSidePanel`; this file says how a Jira issue reads.
 */
import { CheckCircle2, RefreshCw } from "lucide-react";
import { useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { cn } from "@/lib/utils";
import type { JiraWorkItem } from "../../../shared/types/integrations";
import { toast } from "../../hooks/use-toast";
import { jiraCards, refreshJiraCards, refreshOutcomeToast } from "../../lib/jira-card-refresh";
import { importedJiraKeys, jiraPlannedSprint } from "../../lib/jira-import";
import { useTaskStore } from "../../stores/task-store";
import { badgeVariants } from "../ui/badge";
import { Button } from "../ui/button";
import { jiraPriorityColor, jiraTypeColor } from "../work-item-import/tracker-colors";
import { type PanelLabels, WorkItemSidePanel } from "../work-item-import/WorkItemSidePanel";
import { JiraSearchBar } from "./JiraSearchBar";
import { isKeyLike, useJiraSearch } from "./use-jira-search";

interface JiraSidePanelProps {
	readonly projectId: string;
	readonly open: boolean;
	readonly onOpenChange: (open: boolean) => void;
	readonly onOpenSettings?: () => void;
}

/**
 * An issue key (`proj-12` reads `PROJ-12`), or a bare number in the connected
 * project, that is not already listed.
 */
export function jiraLookupKey(query: string, items: readonly JiraWorkItem[], projectKey?: string): string | null {
	let key: string | null = null;
	if (/^[A-Za-z][A-Za-z0-9]*-\d+$/.test(query)) key = query.toUpperCase();
	else if (/^\d+$/.test(query) && projectKey) key = `${projectKey}-${query}`;
	if (key === null || items.some((item) => item.id.toUpperCase() === key)) return null;
	return key;
}

/** Points as Jira wrote them (3, 0.5), never a duration. */
const formatPoints = (points: number) => (Number.isInteger(points) ? String(points) : points.toFixed(1));

export function JiraSidePanel({ projectId, open, onOpenChange, onOpenSettings }: JiraSidePanelProps) {
	const { t } = useTranslation("settings");
	const source = useJiraSearch(projectId, open, t);
	const status = source.status;
	const tasks = useTaskStore((s) => s.tasks);
	const imported = useMemo(() => importedJiraKeys(tasks), [tasks]);
	const importedCards = useMemo(() => jiraCards(tasks), [tasks]);
	const [refreshingCards, setRefreshingCards] = useState(false);
	const remoteSearch = useMemo(
		() => ({ types: source.types, states: source.states, onChange: source.onPickedChange, isLocalSearch: isKeyLike }),
		[source.types, source.states, source.onPickedChange],
	);

	const refreshCards = async () => {
		setRefreshingCards(true);
		try {
			toast(refreshOutcomeToast(await refreshJiraCards(projectId, importedCards, t), t));
		} finally {
			setRefreshingCards(false);
		}
	};

	const labels: PanelLabels = {
		ariaLabel: t("jiraImport.sidePanelAriaLabel"),
		search: t("jiraImport.searchPlaceholder"),
		type: t("jiraImport.typeLabel"),
		allTypes: t("jiraImport.filterTypeAll"),
		state: t("jiraImport.statusLabel"),
		allStates: t("jiraImport.allStatuses"),
		selection: (selected, total) => t("jiraImport.selectedOfTotal", { selected, total }),
		searching: t("jiraImport.searchingByKey"),
		empty: t("jiraImport.noJiraIssues"),
		emptyFiltered: t("jiraImport.emptySubtitle"),
		dragHint: t("jiraImport.dragHint"),
		selected: (count) => t("jiraImport.selectedItems", { count }),
		more: (count) => t("jiraImport.moreItems", { count }),
		configure: t("jiraImport.configureButton"),
		resize: t("jiraImport.resize"),
	};

	return (
		<WorkItemSidePanel<JiraWorkItem, string>
			kind="jira"
			projectId={projectId}
			open={open}
			onOpenChange={onOpenChange}
			onOpenSettings={onOpenSettings}
			source={source}
			title={
				status?.projectKey
					? t("jiraImport.titleWithProject", { project: status.projectKey })
					: t("jiraImport.title")
			}
			info={
				status?.projectKey && (
					<div className="flex items-center justify-between gap-2">
						<p className="min-w-0 truncate">
							<strong>{t("jiraImport.projectLabel")}</strong> {status.projectKey}
							{status.instanceUrl && (
								<span className="ml-2 text-xs text-muted-foreground">({status.instanceUrl})</span>
							)}
						</p>
						{importedCards.length > 0 && (
							<Button
								variant="ghost"
								size="sm"
								className="h-7 shrink-0 gap-1 px-2 text-xs"
								disabled={refreshingCards}
								onClick={() => void refreshCards()}
								title={t("jiraImport.refreshCardsHint")}
							>
								<RefreshCw className={cn("h-3.5 w-3.5", refreshingCards && "animate-spin")} />
								{t("jiraImport.refreshCards", { count: importedCards.length })}
							</Button>
						)}
					</div>
				)
			}
			toolbar={<JiraSearchBar choices={source.choices} onChange={source.setChoices} />}
			remoteSearch={remoteSearch}
			listFooter={
				source.hasMore &&
				!source.loading && (
					<div className="flex justify-center pt-3">
						<Button
							variant="outline"
							size="sm"
							disabled={source.loadingMore}
							onClick={() => void source.loadMore()}
							className="gap-2"
						>
							{source.loadingMore && <RefreshCw className="h-3.5 w-3.5 animate-spin" />}
							{t("jiraImport.loadMore")}
						</Button>
					</div>
				)
			}
			labels={labels}
			lookupKey={(query, items) => jiraLookupKey(query, items, status?.projectKey)}
			fetchItem={(key) => globalThis.electronAPI.getJiraIssue(projectId, key)}
			formatId={(item) => item.id}
			typeColor={jiraTypeColor}
			renderBadges={(item) => {
				const sprint = jiraPlannedSprint(item);
				const points = item.storyPoints;
				return (
					<>
						{imported.has(item.id.toUpperCase()) && (
							<span
								className={cn(badgeVariants({ variant: "outline" }), "gap-1 border-success/30 text-success")}
								title={t("jiraImport.alreadyImportedHint")}
							>
								<CheckCircle2 className="h-3 w-3" />
								{t("jiraImport.alreadyImported")}
							</span>
						)}
						{item.priority && (
							<span className={cn(badgeVariants({ variant: "outline" }), jiraPriorityColor(item.priority))}>
								{item.priority}
							</span>
						)}
						{typeof points === "number" && (
							<span className={badgeVariants({ variant: "secondary" })}>
								{t("jiraImport.points", { count: points, points: formatPoints(points) })}
							</span>
						)}
						{sprint && (
							<span className={cn(badgeVariants({ variant: "outline" }), "max-w-40 truncate")} title={sprint.name}>
								{sprint.name}
							</span>
						)}
					</>
				);
			}}
			renderDetails={(item) =>
				(item.assignedTo || item.epic || item.parent) && (
					<span className="block text-xs text-muted-foreground mt-1 space-y-0.5">
						{item.epic && (
							<span className="block truncate">
								{t("jiraImport.epic", { key: item.epic.key, summary: item.epic.summary || item.epic.key })}
							</span>
						)}
						{item.parent && item.parent.key !== item.epic?.key && (
							<span className="block truncate">
								{t("jiraImport.parent", { key: item.parent.key, summary: item.parent.summary || item.parent.key })}
							</span>
						)}
						{item.assignedTo && (
							<span className="block">{t("jiraImport.assignee", { name: item.assignedTo })}</span>
						)}
					</span>
				)
			}
		/>
	);
}
