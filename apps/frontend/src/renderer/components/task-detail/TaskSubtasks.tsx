import {
	AlertCircle,
	AlertTriangle,
	CheckCircle2,
	ChevronRight,
	Clock,
	Code2,
	Edit3,
	FileCode,
	ListChecks,
	MessageSquarePlus,
	Plus,
	Trash2,
	XCircle,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import type { Subtask, Task } from "../../../shared/types";
import { calculateProgress, cn } from "../../lib/utils";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { ScrollArea } from "../ui/scroll-area";
import { Tooltip, TooltipContent, TooltipTrigger } from "../ui/tooltip";
import { PlanApprovalSection } from "./PlanApprovalSection";
import { TaskCodeEditor } from "./TaskCodeEditor";
import { TaskResetButton } from "./TaskResetButton";
import { BlockedSubtaskHelp, HumanResolutionNote } from "./BlockedSubtaskHelp";
import { TaskSteeringPanel } from "./TaskSteeringPanel";
import type { OpenChanges } from "./task-changes/changes-focus";
import { formatAppDateTime } from "@/lib/date-format";

import { Textarea } from "../ui/textarea";
type PlanSubtaskEdit = Pick<Subtask, "id" | "title" | "description" | "status" | "files">;

interface Phase {
	name: string;
	subtasks: PlanSubtaskEdit[];
}

interface TaskSubtasksProps {
	readonly task: Task;
	/** Saves the plan; resolves false when the save was refused. */
	readonly onUpdatePlan?: (phases: Phase[]) => Promise<boolean>;
	/** Opens « Changements » on the files a subtask wrote (and on one of them). */
	readonly onOpenChanges?: OpenChanges;
}

/** The main process reads these as edits and merges them into the plan's own phases. */
function asPhases(subtasks: PlanSubtaskEdit[]): Phase[] {
	return [{ name: "Implementation", subtasks }];
}

function getSubtaskStatusIcon(status: string) {
	switch (status) {
		case "completed":
			return <CheckCircle2 className="h-4 w-4 text-[var(--success)]" />;
		case "in_progress":
			return <Clock className="h-4 w-4 text-[var(--info)] animate-pulse" />;
		case "blocked":
			// Counts as "done" for progress, but the agent gave up — flag it amber
			// so it reads as "needs attention", never as a clean (green) pass.
			return <AlertTriangle className="h-4 w-4 text-warning" />;
		case "failed":
			return <XCircle className="h-4 w-4 text-[var(--error)]" />;
		default:
			return <AlertCircle className="h-4 w-4 text-muted-foreground" />;
	}
}

function getStatusBadgeClass(status: string): string {
	switch (status) {
		case "completed":
			return "bg-success/20 text-success";
		case "in_progress":
			return "bg-info/20 text-info";
		case "blocked":
			return "bg-warning/20 text-warning ";
		case "failed":
			return "bg-destructive/20 text-destructive";
		default:
			return "bg-muted text-muted-foreground";
	}
}

export function TaskSubtasks({ task, onUpdatePlan, onOpenChanges }: TaskSubtasksProps) {
	const { t } = useTranslation(["tasks"]);
	const [isEditing, setIsEditing] = useState(false);
	const [isSaving, setIsSaving] = useState(false);
	const [selectedSubtaskForCodeEdit, setSelectedSubtaskForCodeEdit] =
		useState<Subtask | null>(null);
	const [editedSubtasks, setEditedSubtasks] = useState<PlanSubtaskEdit[]>([]);

	const progress = calculateProgress(task.subtasks);
	const completedCount = task.subtasks.filter(
		(s) => s.status === "completed",
	).length;
	const blockedCount = task.subtasks.filter(
		(s) => s.status === "blocked",
	).length;
	const failedCount = task.subtasks.filter((s) => s.status === "failed").length;
	const hasEmptySubtask = editedSubtasks.some(
		(s) => s.status === "pending" && !s.description.trim(),
	);

	// Edits start from the plan as it is now, on copies: the task's subtasks
	// belong to the store and must not change before the save succeeds.
	function startEditing() {
		setEditedSubtasks(task.subtasks.map((s) => ({ ...s, files: [...(s.files ?? [])] })));
		setIsEditing(true);
	}

	const handleCodeEditorUpdate = async (updatedSubtask: Subtask) => {
		if (!onUpdatePlan) return false;
		const saved = await onUpdatePlan(
			asPhases(task.subtasks.map((s) => (s.id === updatedSubtask.id ? updatedSubtask : s))),
		);
		if (saved) setSelectedSubtaskForCodeEdit(null);
		return saved;
	};

	// Editing starts only from the button shown when onUpdatePlan is given.
	async function handleSaveChanges() {
		const save = onUpdatePlan as (phases: Phase[]) => Promise<boolean>;
		setIsSaving(true);
		try {
			if (await save(asPhases(editedSubtasks))) setIsEditing(false);
		} catch (error) {
			console.error("Failed to save changes:", error);
		} finally {
			setIsSaving(false);
		}
	}

	function handleDeleteSubtask(id: string) {
		setEditedSubtasks((subtasks) => subtasks.filter((s) => s.id !== id));
	}

	function handleAddSubtask() {
		setEditedSubtasks((subtasks) => [
			...subtasks,
			{ id: `new-${Date.now()}`, title: "", description: "", status: "pending", files: [] },
		]);
	}

	function handleUpdateSubtask(id: string, description: string) {
		setEditedSubtasks((subtasks) =>
			subtasks.map((s) => (s.id === id ? { ...s, title: description, description } : s)),
		);
	}

	if (selectedSubtaskForCodeEdit) {
		return (
			<div className="h-full flex flex-col">
				<div className="p-3 border-b border-border bg-muted/50 flex items-center justify-between">
					<div className="flex items-center gap-2">
						<Code2 className="h-4 w-4" />
						<span className="text-sm font-medium">
							{t("taskReview:taskPanel.editFilesTitle", {
									name: selectedSubtaskForCodeEdit.title,
								})}
						</span>
					</div>
					<Button
						variant="ghost"
						size="sm"
						onClick={() => setSelectedSubtaskForCodeEdit(null)}
						className="h-6"
					>
						{t("common:buttons.back")}
					</Button>
				</div>
				<div className="flex-1 overflow-hidden">
					<TaskCodeEditor
						subtask={selectedSubtaskForCodeEdit}
						onUpdate={handleCodeEditorUpdate}
					/>
				</div>
			</div>
		);
	}

	if (task.subtasks.length === 0) {
		return (
			<ScrollArea className="h-full">
				<div className="p-4 space-y-3">
					<div className="text-center py-12">
						<ListChecks className="h-10 w-10 mx-auto mb-3 text-muted-foreground/30" />
						<p className="text-sm font-medium text-muted-foreground mb-1">
							{t("taskReview:taskPanel.noSubtasks")}
						</p>
						<p className="text-xs text-muted-foreground/70">
							{t("taskReview:taskPanel.noSubtasksHint")}
						</p>
					</div>
					{task.status !== "done" && task.status !== "pr_created" && (
						<TaskSteeringPanel task={task} />
					)}
				</div>
			</ScrollArea>
		);
	}

	return (
		<ScrollArea className="h-full">
			<div className="p-4 space-y-3">
				{/* Plan validation - approve/reject the proposed subtasks before coding */}
				<PlanApprovalSection task={task} />

				{/* Messages to the agent while it works (steering.jsonl) */}
				{task.status !== "done" && task.status !== "pr_created" && (
					<TaskSteeringPanel task={task} />
				)}

				{/* Header with edit/reset buttons */}
				<div className="flex items-center justify-between mb-3">
					<div className="flex items-center justify-between text-xs text-muted-foreground flex-1">
						<span className="flex items-center gap-1.5">
							<span>
								{t("tasks:subtasks.completedCount", {
									completed: completedCount,
									total: task.subtasks.length,
								})}
							</span>
							{blockedCount > 0 && (
								<span className="text-warning ">
									· {t("tasks:subtasks.blockedCount", { count: blockedCount })}
								</span>
							)}
							{failedCount > 0 && (
								<span className="text-[var(--error)]">
									· {t("tasks:subtasks.failedCount", { count: failedCount })}
								</span>
							)}
						</span>
						<span className="tabular-nums">{progress}%</span>
					</div>
					{!isEditing && <TaskResetButton task={task} className="ml-2 h-7" />}
					{!isEditing && onUpdatePlan && (
						<Button
							size="sm"
							variant="ghost"
							onClick={startEditing}
							className="ml-2 h-7 w-7 p-0"
							title={t("tasks:modal.plan.edit")}
						>
							<Edit3 className="h-3.5 w-3.5" />
						</Button>
					)}
				</div>

				{isEditing ? (
					// Edit mode: only a pending subtask can change; the others are
					// shown for context.
					<div className="space-y-2">
						{editedSubtasks.some((s) => s.status !== "pending") && (
							<p className="text-xs text-muted-foreground">
								{t("tasks:modal.plan.pendingOnly")}
							</p>
						)}
						{editedSubtasks.map((subtask) =>
							subtask.status === "pending" ? (
								<div
									key={subtask.id}
									className="flex gap-2 items-start bg-secondary/30 p-2 rounded"
								>
									<Textarea
										value={subtask.description}
										onChange={(e) => handleUpdateSubtask(subtask.id, e.target.value)}
										aria-label={t("tasks:modal.plan.subtaskDescription")}
										placeholder={t("tasks:modal.plan.subtaskDescription")}
										className="flex-1 text-xs px-2 py-1 resize-none min-h-0"
										rows={2}
									/>
									<Button
										size="sm"
										variant="ghost"
										onClick={() => handleDeleteSubtask(subtask.id)}
										aria-label={t("tasks:modal.plan.deleteSubtask")}
										className="h-7 w-7 p-0 text-destructive hover:bg-destructive/10"
									>
										<Trash2 className="h-3.5 w-3.5" />
									</Button>
								</div>
							) : (
								<div
									key={subtask.id}
									className="flex gap-2 items-start rounded border border-border/50 p-2 text-xs text-muted-foreground"
								>
									{getSubtaskStatusIcon(subtask.status)}
									<span className="flex-1">
										{subtask.description || t("tasks:subtasks.untitled")}
									</span>
								</div>
							),
						)}

						<Button
							size="sm"
							variant="outline"
							onClick={handleAddSubtask}
							className="w-full text-xs h-7"
						>
							<Plus className="h-3 w-3 mr-1" />
							{t("tasks:modal.plan.addSubtask")}
						</Button>

						{hasEmptySubtask && (
							<p className="text-xs text-destructive">{t("tasks:modal.plan.emptyTitle")}</p>
						)}

						<div className="flex gap-2 pt-2 border-t border-border/50">
							<Button
								size="sm"
								onClick={handleSaveChanges}
								disabled={isSaving || hasEmptySubtask}
								className="flex-1"
							>
								{isSaving ? (
									<>
										<span className="animate-spin">⟳</span>
										{t("tasks:modal.plan.savingChanges")}
									</>
								) : (
									t("tasks:modal.plan.save")
								)}
							</Button>
							<Button
								size="sm"
								variant="outline"
								onClick={() => setIsEditing(false)}
								disabled={isSaving}
								className="flex-1"
							>
								{t("tasks:modal.plan.cancel")}
							</Button>
						</div>
					</div>
				) : (
					// View mode
					task.subtasks.map((subtask, index) => (
						<div key={subtask.id} className="space-y-1.5">
							{/* The card holds its own action buttons, so it cannot be a
							<button>; role + tabIndex + key handling give keyboard
							users the same access as the click. */}
							{/* biome-ignore lint/a11y/useSemanticElements: card holds its own action buttons; a <button> cannot nest one */}
							<div
								role="button"
								tabIndex={0}
								onClick={() => onOpenChanges?.({ subtaskId: subtask.id })}
								onKeyDown={(e) => {
									if (e.target !== e.currentTarget) return;
									if (e.key === "Enter" || e.key === " ") {
										e.preventDefault();
										onOpenChanges?.({ subtaskId: subtask.id });
									}
								}}
								className={cn(
									"rounded-xl border border-border bg-secondary/30 p-3 transition-all duration-200 hover:bg-secondary/50 cursor-pointer group",
									subtask.status === "in_progress" &&
										"border-[var(--info)]/50 bg-[var(--info-light)] ring-1 ring-info/20",
									subtask.status === "completed" &&
										"border-[var(--success)]/50 bg-[var(--success-light)]",
									subtask.status === "blocked" &&
										"border-warning/50 bg-warning/10",
									subtask.status === "failed" &&
										"border-[var(--error)]/50 bg-[var(--error-light)]",
									// User-requested changes get a distinct violet treatment so they
									// stand out from the originally-planned subtasks, whatever their
									// status. Last in the list so it wins the bg/border merge.
									subtask.origin === "change_request" &&
										"border-violet-500/50 bg-violet-500/10 hover:bg-violet-500/15",
								)}
							>
								<div className="flex items-start gap-2 w-full">
									{getSubtaskStatusIcon(subtask.status)}
									<div className="flex-1 min-w-0">
										<div className="flex items-center gap-2 min-w-0 w-full">
											<span
												className={cn(
													"text-3xs font-medium px-1.5 py-0.5 rounded-full",
													getStatusBadgeClass(subtask.status),
												)}
											>
												#{index + 1}
											</span>
											{subtask.origin === "change_request" && (
												<span className="inline-flex items-center gap-1 text-3xs font-medium px-1.5 py-0.5 rounded-full bg-violet-500/20 text-violet-600 dark:text-violet-400 flex-shrink-0">
													<MessageSquarePlus className="h-2.5 w-2.5" />
													{t("tasks:subtasks.changeRequest")}
												</span>
											)}
											<Tooltip>
												<TooltipTrigger asChild>
													<span className="text-sm font-medium text-foreground truncate cursor-default">
														{subtask.title || t("tasks:subtasks.untitled")}
													</span>
												</TooltipTrigger>
												<TooltipContent side="top" className="max-w-xs">
													<p className="text-xs">
														{subtask.title || t("tasks:subtasks.untitled")}
													</p>
												</TooltipContent>
											</Tooltip>
										</div>
										<div className="flex items-start justify-between gap-2 w-full">
											<Tooltip>
												<TooltipTrigger asChild>
													<p className="text-xs text-muted-foreground line-clamp-2 cursor-default">
														{subtask.description}
													</p>
												</TooltipTrigger>
												{subtask.description &&
													subtask.description.length > 80 && (
														<TooltipContent side="bottom" className="max-w-sm">
															<p className="text-xs">{subtask.description}</p>
														</TooltipContent>
													)}
											</Tooltip>
											<ChevronRight className="h-4 w-4 text-muted-foreground group-hover:text-foreground transition-colors flex-shrink-0" />
										</div>
										{subtask.origin === "change_request" &&
											subtask.requestedAt && (
												<p className="mt-0.5 text-3xs text-violet-600/70 dark:text-violet-400/70">
													{t("tasks:subtasks.requestedAt", {
														date: formatAppDateTime(subtask.requestedAt),
													})}
												</p>
											)}
										<HumanResolutionNote subtask={subtask} />
										{subtask.files && subtask.files.length > 0 && (
											<div className="flex flex-wrap gap-1 items-center">
												{subtask.files.slice(0, 2).map((file: string) => (
													<Tooltip key={file}>
														<TooltipTrigger asChild>
															<button
																type="button"
																onClick={(e) => {
																	e.stopPropagation();
																	onOpenChanges?.({ subtaskId: subtask.id, path: file });
																}}
																className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
															>
																<Badge
																	variant="secondary"
																	className="text-xs font-mono hover:bg-secondary/70"
																>
																	<FileCode className="mr-1 h-3 w-3" />
																	{file.split("/").pop()}
																</Badge>
															</button>
														</TooltipTrigger>
														<TooltipContent
															side="top"
															className="font-mono text-xs"
														>
															{file}
														</TooltipContent>
													</Tooltip>
												))}
												{subtask.files.length > 2 && (
													<Badge variant="outline" className="text-xs">
														{t("taskReview:taskPanel.moreFiles", {
											count: subtask.files.length - 2,
										})}
													</Badge>
												)}
												{subtask.status === "pending" && (
													<Tooltip>
														<TooltipTrigger asChild>
															<Button
																size="sm"
																variant="ghost"
																onClick={(e) => {
																	e.stopPropagation();
																	setSelectedSubtaskForCodeEdit(subtask);
																}}
																aria-label={t("taskReview:taskPanel.editFiles")}
																className="h-6 w-6 p-0 ml-1"
															>
																<Edit3 className="h-3 w-3" />
															</Button>
														</TooltipTrigger>
														<TooltipContent>{t("taskReview:taskPanel.editFiles")}</TooltipContent>
													</Tooltip>
												)}
											</div>
										)}
									</div>
								</div>
							</div>
							{(subtask.status === "blocked" || subtask.status === "failed") && (
								<BlockedSubtaskHelp taskId={task.id} subtask={subtask} />
							)}
						</div>
						))
				)}
			</div>
		</ScrollArea>
	);
}
