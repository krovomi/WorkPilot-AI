import {
	AlertTriangle,
	CheckCheck,
	CheckCircle,
	Code,
	Eye,
	FileCode,
	FileDiff,
	Folder,
	FolderX,
	GitBranch,
	GitCommit,
	GitMerge,
	GitPullRequest,
	Info,
	ListChecks,
	Loader2,
	Minus,
	Plus,
	RotateCcw,
	Terminal,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import type {
	GitConflictInfo,
	MergeConflict,
	MergeLogEntry,
	MergeLogEntryType,
	MergeProgress,
	MergeStats,
	SupportedIDE,
	SupportedTerminal,
	WorktreeStatus,
} from "../../../../shared/types";
import { cn } from "../../../lib/utils";
import { useSettingsStore } from "../../../stores/settings-store";
import { useShallow } from "zustand/react/shallow";
import { Button } from "../../ui/button";
import { Checkbox } from "../../ui/checkbox";
import { Tooltip, TooltipContent, TooltipTrigger } from "../../ui/tooltip";
import { MergeProgressOverlay } from "./MergeProgressOverlay";
import { SuiteHoldNotice } from "./SuiteHoldNotice";

// Maximum log entries to keep to prevent memory issues during long merges
const MAX_LOG_ENTRIES = 500;

interface WorkspaceStatusProps {
	readonly taskId: string;
	readonly worktreeStatus: WorktreeStatus;
	readonly workspaceError: string | null;
	readonly stageOnly: boolean;
	readonly mergePreview: {
		files: string[];
		conflicts: MergeConflict[];
		summary: MergeStats;
		gitConflicts?: GitConflictInfo;
		uncommittedChanges?: {
			hasChanges: boolean;
			files: string[];
			count: number;
		} | null;
	} | null;
	readonly isLoadingPreview: boolean;
	readonly isMerging: boolean;
	readonly isDiscarding: boolean;
	readonly isCreatingPR?: boolean;
	readonly existingPrUrl?: string | null;
	readonly onShowDiffDialog: (show: boolean) => void;
	/** Opens the task's « Changements » tab, the live view of the same files. */
	readonly onOpenChanges?: () => void;
	/** Opens the guided review (the diff grouped by the plan's subtasks). */
	readonly onShowGuidedReview?: () => void;
	readonly onShowDiscardDialog: (show: boolean) => void;
	readonly onShowConflictDialog: (show: boolean) => void;
	readonly onLoadMergePreview: () => void;
	readonly onStageOnlyChange: (value: boolean) => void;
	readonly onMerge: () => void;
	readonly onShowPRDialog?: (show: boolean) => void;
	/** Whether the approve-&-close action is in flight. */
	readonly isCompleting?: boolean;
	/** Open the Definition-of-Done confirmation to close the task. */
	readonly onRequestComplete?: () => void;
	/** The full suite runs on the CI: the merge waits for it (`webUrl`: the run). */
	readonly suiteHold?: { readonly webUrl?: string } | null;
}

/**
 * Displays the workspace status including change summary, merge preview, and action buttons
 */
// IDE display names for button labels (short names for buttons)
const IDE_LABELS: Partial<Record<SupportedIDE, string>> = {
	vscode: "VS Code",
	cursor: "Cursor",
	windsurf: "Windsurf",
	zed: "Zed",
	sublime: "Sublime",
	webstorm: "WebStorm",
	intellij: "IntelliJ",
	pycharm: "PyCharm",
	xcode: "Xcode",
	vim: "Vim",
	neovim: "Neovim",
	emacs: "Emacs",
	custom: "IDE",
};

// Terminal display names for button labels (short names for buttons)
const TERMINAL_LABELS: Partial<Record<SupportedTerminal, string>> = {
	system: "Terminal",
	terminal: "Terminal",
	iterm2: "iTerm",
	warp: "Warp",
	ghostty: "Ghostty",
	alacritty: "Alacritty",
	kitty: "Kitty",
	wezterm: "WezTerm",
	hyper: "Hyper",
	windowsterminal: "Terminal",
	gnometerminal: "Terminal",
	konsole: "Konsole",
	custom: "Terminal",
};

export function WorkspaceStatus({
	taskId,
	worktreeStatus,
	workspaceError,
	stageOnly,
	mergePreview,
	isLoadingPreview,
	isMerging,
	isDiscarding,
	isCreatingPR,
	existingPrUrl,
	onShowDiffDialog,
	onOpenChanges,
	onShowGuidedReview,
	onShowDiscardDialog,
	onShowConflictDialog,
	onLoadMergePreview,
	onStageOnlyChange,
	onMerge,
	onShowPRDialog,
	isCompleting,
	onRequestComplete,
	suiteHold = null,
}: WorkspaceStatusProps) {
	const { t } = useTranslation(["taskReview", "common", "tasks"]);
	const { settings } = useSettingsStore(useShallow((s) => ({ settings: s.settings })));
	const preferredIDE = settings.preferredIDE || "vscode";
	const preferredTerminal = settings.preferredTerminal || "system";

	// Drives the PR-first guided flow: the hero action is "Create PR" until a PR
	// exists, then it flips to "Approve & close".
	const hasExistingPr = Boolean(existingPrUrl);
	// "1 file", "3 files": the count is shown on its own, next to the word.
	const filesWord = (count: number) =>
		count === 1
			? t("taskReview:merge.status.file")
			: t("taskReview:merge.status.files");
	const actionsBusy = isMerging || isDiscarding || isCreatingPR || isCompleting;

	// Merge progress state
	const [mergeProgress, setMergeProgress] = useState<MergeProgress | null>(
		null,
	);
	const [logEntries, setLogEntries] = useState<MergeLogEntry[]>([]);
	const [showOverlay, setShowOverlay] = useState(false);
	const prevIsMergingRef = useRef(isMerging);
	const mergeStartTimeRef = useRef<number | null>(null);
	const minDisplayTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const ipcCleanupRef = useRef<(() => void) | null>(null);

	// Reset state when isMerging transitions from false → true
	useEffect(() => {
		if (isMerging && !prevIsMergingRef.current) {
			setMergeProgress(null);
			setLogEntries([]);
			setShowOverlay(true);
			mergeStartTimeRef.current = Date.now();
		}
		prevIsMergingRef.current = isMerging;
	}, [isMerging]);

	// Minimum display time: keep overlay visible for at least 500ms after merge ends
	// Also wait for terminal progress event (complete/error) to avoid hiding before final message
	useEffect(() => {
		if (!isMerging && showOverlay && mergeStartTimeRef.current !== null) {
			// Check if we received a terminal progress event (complete or error)
			const hasTerminalEvent =
				mergeProgress?.stage === "complete" || mergeProgress?.stage === "error";

			// Only hide if we have a terminal event OR if a fallback timeout expires
			if (hasTerminalEvent) {
				const elapsed = Date.now() - mergeStartTimeRef.current;
				const MIN_DISPLAY_MS = 500;
				const remaining = Math.max(0, MIN_DISPLAY_MS - elapsed);

				if (remaining > 0) {
					minDisplayTimerRef.current = setTimeout(() => {
						setShowOverlay(false);
						mergeStartTimeRef.current = null;
					}, remaining);
				} else {
					setShowOverlay(false);
					mergeStartTimeRef.current = null;
				}
			} else {
				// Fallback: hide after 2s if no terminal event received (defensive)
				minDisplayTimerRef.current = setTimeout(() => {
					setShowOverlay(false);
					mergeStartTimeRef.current = null;
				}, 2000);
			}
		}

		return () => {
			if (minDisplayTimerRef.current) {
				clearTimeout(minDisplayTimerRef.current);
				minDisplayTimerRef.current = null;
			}
		};
	}, [isMerging, showOverlay, mergeProgress?.stage]);

	// Subscribe to merge progress IPC events
	useEffect(() => {
		if (!isMerging) return;

		const stageToLogType = (stage: string): MergeLogEntryType => {
			switch (stage) {
				case "complete":
					return "success";
				case "error":
					return "error";
				case "resolving":
					return "warning";
				default:
					return "info";
			}
		};

		const cleanup = globalThis.electronAPI.onMergeProgress(
			(eventTaskId: string, progress: MergeProgress) => {
				// Filter by task ID to prevent cross-task event leakage
				if (eventTaskId !== taskId) return;

				setMergeProgress(progress);
				setLogEntries((prev) => {
					const newEntry = {
						timestamp: new Date().toISOString(),
						type: stageToLogType(progress.stage),
						message: progress.message,
						details: progress.details?.current_file,
					};
					// Limit log entries to prevent unbounded growth during long merges
					const updated = [...prev, newEntry];
					if (updated.length > MAX_LOG_ENTRIES) {
						return updated.slice(-MAX_LOG_ENTRIES);
					}
					return updated;
				});
			},
		);

		// Store cleanup ref so we can call it on unmount even if isMerging changes
		ipcCleanupRef.current = cleanup;

		return cleanup;
	}, [isMerging, taskId]);

	// Ensure IPC listener cleanup on unmount during active merge. (The display
	// timer is cleared by its own effect, which React cleans up first.)
	useEffect(() => {
		return () => {
			if (ipcCleanupRef.current) {
				ipcCleanupRef.current();
				ipcCleanupRef.current = null;
			}
		};
	}, []);

	// The launchers are only shown for a worktree that has a path.
	const handleOpenInIDE = async () => {
		try {
			await globalThis.electronAPI.worktreeOpenInIDE(
				worktreeStatus.worktreePath as string,
				preferredIDE,
			);
		} catch (err) {
			console.error("Failed to open in IDE:", err);
		}
	};

	const handleOpenInTerminal = async () => {
		try {
			await globalThis.electronAPI.worktreeOpenInTerminal(
				worktreeStatus.worktreePath as string,
				preferredTerminal,
			);
		} catch (err) {
			console.error("Failed to open in terminal:", err);
		}
	};

	const hasGitConflicts = mergePreview?.gitConflicts?.hasConflicts;
	const hasUncommittedChanges = mergePreview?.uncommittedChanges?.hasChanges;
	const uncommittedCount = mergePreview?.uncommittedChanges?.count || 0;
	const hasAIConflicts = mergePreview && mergePreview.conflicts.length > 0;

	// Conflict scenario detection for better UX messaging
	const conflictScenario = mergePreview?.gitConflicts?.scenario;
	const alreadyMergedFiles =
		mergePreview?.gitConflicts?.alreadyMergedFiles || [];
	const isAlreadyMerged = conflictScenario === "already_merged";
	const isSuperseded = conflictScenario === "superseded";

	// Check if branch needs rebase (main has advanced since spec was created)
	// This requires AI merge even if no explicit file conflicts are detected
	const needsRebase = mergePreview?.gitConflicts?.needsRebase;
	const commitsBehind = mergePreview?.gitConflicts?.commitsBehind || 0;

	// Path-mapped files that need AI merge due to file renames
	const pathMappedAIMergeCount =
		mergePreview?.summary?.pathMappedAIMergeCount || 0;
	const totalRenames = mergePreview?.gitConflicts?.totalRenames || 0;

	// Helper function to get merge warning message
	const getMergeWarningMessage = () => {
		if (hasPathMappedMerges) {
			return (
				<span className="text-warning">
					{" "}
					{t(
						totalRenames === 1
							? "taskReview:merge.filesNeedAIMergeDueToRenames"
							: "taskReview:merge.filesNeedAIMergeDueToRenamesPlural",
						{ renameCount: totalRenames, count: pathMappedAIMergeCount },
					)}
				</span>
			);
		}

		if (totalRenames > 0) {
			return (
				<span className="text-warning">
					{" "}
					{t("taskReview:merge.fileRenamesDetected", { count: totalRenames })}
				</span>
			);
		}

		return (
			<span className="text-warning">
				{" "}
				{t("taskReview:merge.filesRenamedOrMoved")}
			</span>
		);
	};

	// Branch is behind if needsRebase is true and there are commits to catch up on
	// This triggers AI merge for path-mapped files even without explicit conflicts
	const isBranchBehind = needsRebase && commitsBehind > 0;

	// Has path-mapped files that need AI merge
	const hasPathMappedMerges = pathMappedAIMergeCount > 0;

	// Helper function to get merge button text during merging
	const getMergeButtonText = () => {
		if (hasGitConflicts || isBranchBehind || hasPathMappedMerges) {
			return t("taskReview:merge.buttons.resolving");
		}
		if (stageOnly) {
			return t("taskReview:merge.buttons.staging");
		}
		return t("taskReview:merge.buttons.merging");
	};

	// Helper function to get merge button text when not merging
	const getMergeButtonIdleText = () => {
		const targetBranch =
			worktreeStatus.currentProjectBranch ||
			worktreeStatus.baseBranch ||
			"main";

		if (hasGitConflicts || isBranchBehind || hasPathMappedMerges) {
			return stageOnly
				? t("taskReview:merge.buttons.stageWithAIMerge")
				: t("taskReview:merge.buttons.mergeWithAI");
		}

		return stageOnly
			? t("taskReview:merge.buttons.stageTo", { branch: targetBranch })
			: t("taskReview:merge.buttons.mergeTo", { branch: targetBranch });
	};

	// Helper function to render merge status indicator
	const renderMergeStatusIndicator = () => {
		if (hasGitConflicts) {
			return (
				<>
					<AlertTriangle className="h-4 w-4 text-warning" />
					<div>
						<span className="text-sm font-medium text-warning">
							{t("taskReview:merge.status.branchDiverged")}
						</span>
						<span className="text-xs text-muted-foreground ml-2">
							{t("taskReview:merge.status.aiWillResolve")}
						</span>
					</div>
				</>
			);
		}

		if (isBranchBehind || hasPathMappedMerges) {
			return (
				<>
					<AlertTriangle className="h-4 w-4 text-warning" />
					<div>
						<span className="text-sm font-medium text-warning">
							{hasPathMappedMerges
								? t("taskReview:merge.status.filesRenamed")
								: t("taskReview:merge.status.branchBehind")}
						</span>
						<span className="text-xs text-muted-foreground ml-2">
							{t("taskReview:merge.status.aiWillResolve")} (
							{hasPathMappedMerges
								? `${pathMappedAIMergeCount} ${filesWord(pathMappedAIMergeCount)}`
								: t("taskReview:workspace.commitsCount", { count: commitsBehind })}
							)
						</span>
					</div>
				</>
			);
		}

		if (!hasAIConflicts) {
			return (
				<>
					<CheckCircle className="h-4 w-4 text-success" />
					<span className="text-sm font-medium text-success">
						{t("taskReview:merge.status.readyToMerge")}
					</span>
					<span className="text-xs text-muted-foreground ml-1">
						{mergePreview?.summary?.totalFiles || 0}{" "}
						{filesWord(mergePreview?.summary?.totalFiles || 0)}
					</span>
				</>
			);
		}

		// Default case: has AI conflicts, so the preview lists at least one.
		const conflictCount = (mergePreview as NonNullable<typeof mergePreview>)
			.conflicts.length;
		return (
			<>
				<AlertTriangle className="h-4 w-4 text-warning" />
				<span className="text-sm font-medium text-warning">
					{conflictCount}{" "}
					{conflictCount === 1
						? t("taskReview:merge.status.conflict")
						: t("taskReview:merge.status.conflicts")}
				</span>
			</>
		);
	};

	return (
		<div className="rounded-xl border border-border bg-card overflow-hidden">
			{/* Header with stats */}
			<div className="px-4 py-3 bg-muted/30 border-b border-border">
				<div className="flex items-center justify-between mb-3">
					<h3 className="font-medium text-sm text-foreground flex items-center gap-2">
						<GitBranch className="h-4 w-4 text-purple-400" />
						{t("taskReview:merge.buildReadyForReview")}
					</h3>
					<div className="flex items-center gap-1">
						{onShowGuidedReview && (
							<Button
								variant="ghost"
								size="sm"
								onClick={onShowGuidedReview}
								title={t("taskReview:guided.buttonHint")}
								className="h-7 px-2 text-xs"
							>
								<ListChecks className="h-3.5 w-3.5 mr-1" />
								{t("taskReview:guided.button")}
							</Button>
						)}
						{onOpenChanges && (
							<Button
								variant="ghost"
								size="sm"
								onClick={onOpenChanges}
								className="h-7 px-2 text-xs"
							>
								<FileDiff className="h-3.5 w-3.5 mr-1" />
								{t("taskReview:merge.openChanges")}
							</Button>
						)}
						<Button
							variant="ghost"
							size="sm"
							onClick={() => onShowDiffDialog(true)}
							className="h-7 px-2 text-xs"
						>
							<Eye className="h-3.5 w-3.5 mr-1" />
							{t("taskReview:merge.view")}
						</Button>
					</div>
				</div>

				{/* Compact stats row */}
				<div className="flex items-center gap-4 text-xs">
					<span className="flex items-center gap-1.5 text-muted-foreground">
						<FileCode className="h-3.5 w-3.5" />
						<span className="font-medium text-foreground">
							{worktreeStatus.filesChanged || 0}
						</span>{" "}
						{filesWord(worktreeStatus.filesChanged || 0)}
					</span>
					<span className="flex items-center gap-1.5 text-muted-foreground">
						<GitCommit className="h-3.5 w-3.5" />
						<span className="font-medium text-foreground">
							{worktreeStatus.commitCount || 0}
						</span>{" "}
						{t("taskReview:merge.commits")}
					</span>
					<span className="flex items-center gap-1 text-success">
						<Plus className="h-3.5 w-3.5" />
						<span className="font-medium">{worktreeStatus.additions || 0}</span>
					</span>
					<span className="flex items-center gap-1 text-destructive">
						<Minus className="h-3.5 w-3.5" />
						<span className="font-medium">{worktreeStatus.deletions || 0}</span>
					</span>
				</div>

				{/* Branch info: spec branch → user's current branch (merge target) */}
				{worktreeStatus.branch && (
					<div className="mt-2 text-xs text-muted-foreground">
						<code className="bg-background/80 px-1.5 py-0.5 rounded text-2xs">
							{worktreeStatus.branch}
						</code>
						<span className="mx-1.5">→</span>
						<code className="bg-background/80 px-1.5 py-0.5 rounded text-2xs">
							{worktreeStatus.currentProjectBranch ||
								worktreeStatus.baseBranch ||
								"main"}
						</code>
					</div>
				)}

				{/* Worktree path display */}
				{worktreeStatus.worktreePath && (
					<div className="mt-2 text-xs text-muted-foreground font-mono flex items-center gap-1.5">
						<Folder className="h-3.5 w-3.5 flex-shrink-0" />
						<span className="break-all">{worktreeStatus.worktreePath}</span>
					</div>
				)}

				{/* Open in IDE/Terminal buttons */}
				{worktreeStatus.worktreePath && (
					<div className="flex gap-2 mt-3">
						<Button
							variant="outline"
							size="sm"
							onClick={handleOpenInIDE}
							className="h-7 px-2 text-xs"
						>
							<Code className="h-3.5 w-3.5 mr-1" />
							{t("taskReview:workspace.openIn", { app: IDE_LABELS[preferredIDE] })}
						</Button>
						<Button
							variant="outline"
							size="sm"
							onClick={handleOpenInTerminal}
							className="h-7 px-2 text-xs"
						>
							<Terminal className="h-3.5 w-3.5 mr-1" />
							{t("taskReview:workspace.openIn", {
								app: TERMINAL_LABELS[preferredTerminal],
							})}
						</Button>
					</div>
				)}
			</div>

			{/* Status/Warnings Section */}
			<div className="px-4 py-3 space-y-3">
				{/* Workspace Error */}
				{workspaceError && (
					<div className="flex items-start gap-2 p-2.5 rounded-lg bg-destructive/10 border border-destructive/20">
						<AlertTriangle className="h-4 w-4 text-destructive mt-0.5 shrink-0" />
						<p className="text-sm text-destructive">{workspaceError}</p>
					</div>
				)}

				{/* Uncommitted Changes Warning */}
				{hasUncommittedChanges && (
					<div className="flex items-start gap-2 p-2.5 rounded-lg bg-warning/10 border border-warning/20">
						<AlertTriangle className="h-4 w-4 text-warning mt-0.5 shrink-0" />
						<div className="flex-1 min-w-0">
							<p className="text-sm font-medium text-warning">
								{t("taskReview:workspace.uncommitted", { count: uncommittedCount })}
							</p>
							<p className="text-xs text-muted-foreground mt-0.5">
								{t("taskReview:workspace.commitOrStash")}
							</p>
						</div>
					</div>
				)}

				{/* Loading indicator */}
				{isLoadingPreview && !mergePreview && (
					<div className="flex items-center gap-2 text-muted-foreground text-sm py-2">
						<Loader2 className="h-4 w-4 animate-spin" />
						{t("taskReview:merge.checkingForConflicts")}
					</div>
				)}

				{/* Already Merged Scenario - Show friendly message when task changes exist in target */}
				{mergePreview && isAlreadyMerged && (
					<div className="flex items-start gap-2 p-2.5 rounded-lg bg-success/10 border border-success/20">
						<CheckCheck className="h-4 w-4 text-success mt-0.5 shrink-0" />
						<div className="flex-1 min-w-0">
							<p className="text-sm font-medium text-success">
								{t("taskReview:merge.alreadyMergedTitle")}
							</p>
							<p className="text-xs text-muted-foreground mt-0.5">
								{t("taskReview:merge.alreadyMergedDescription")}
							</p>
							{alreadyMergedFiles.length > 0 &&
								alreadyMergedFiles.length <= 5 && (
									<div className="mt-2 text-xs text-muted-foreground">
										<span className="font-medium">
											{t("taskReview:merge.matchingFiles")}:
										</span>
										<ul className="mt-1 list-disc list-inside">
											{alreadyMergedFiles.map((file) => (
												<li key={file} className="truncate">
													{file}
												</li>
											))}
										</ul>
									</div>
								)}
						</div>
					</div>
				)}

				{/* Superseded Scenario - Target has newer version of changes */}
				{mergePreview && isSuperseded && (
					<div className="flex items-start gap-2 p-2.5 rounded-lg bg-info/10 border border-info/20">
						<Info className="h-4 w-4 text-info mt-0.5 shrink-0" />
						<div className="flex-1 min-w-0">
							<p className="text-sm font-medium text-info">
								{t("taskReview:merge.supersededTitle")}
							</p>
							<p className="text-xs text-muted-foreground mt-0.5">
								{t("taskReview:merge.supersededDescription")}
							</p>
						</div>
					</div>
				)}

				{/* Merge Status */}
				{mergePreview && !isAlreadyMerged && !isSuperseded && (
					<div
						className={cn(
							"flex items-center justify-between p-2.5 rounded-lg border",
							hasGitConflicts ||
								isBranchBehind ||
								hasPathMappedMerges ||
								hasAIConflicts
								? "bg-warning/10 border-warning/20"
								: "bg-success/10 border-success/20",
						)}
					>
						<div className="flex items-center gap-2">
							{renderMergeStatusIndicator()}
						</div>
						<div className="flex items-center gap-1">
							{(hasGitConflicts ||
								isBranchBehind ||
								hasPathMappedMerges ||
								hasAIConflicts) && (
								<Button
									variant="ghost"
									size="sm"
									onClick={() => onShowConflictDialog(true)}
									className="h-7 text-xs"
								>
									{t("taskReview:merge.status.details")}
								</Button>
							)}
							<Button
								variant="ghost"
								size="sm"
								onClick={onLoadMergePreview}
								disabled={isLoadingPreview}
								className="h-7 px-2"
								title={t("taskReview:merge.status.refresh")}
							>
								{isLoadingPreview ? (
									<Loader2 className="h-3.5 w-3.5 animate-spin" />
								) : (
									<RotateCcw className="h-3.5 w-3.5" />
								)}
							</Button>
						</div>
					</div>
				)}

				{/* Git Conflicts Details - hide for already_merged/superseded scenarios */}
				{hasGitConflicts &&
					mergePreview?.gitConflicts &&
					!isAlreadyMerged &&
					!isSuperseded && (
						<div className="text-xs text-muted-foreground pl-6">
							{t("taskReview:merge.branchHasNewCommits", {
								branch: mergePreview.gitConflicts.baseBranch,
								count: mergePreview.gitConflicts.commitsBehind,
							})}
							{mergePreview.gitConflicts.conflictingFiles.length > 0 && (
								<span className="text-warning">
									{" "}
									{t("taskReview:merge.filesNeedMerging", {
										count: mergePreview.gitConflicts.conflictingFiles.length,
									})}
								</span>
							)}
						</div>
					)}

				{/* Branch Behind Details (no explicit conflicts but needs AI merge due to path mappings) */}
				{!hasGitConflicts &&
					isBranchBehind &&
					mergePreview?.gitConflicts &&
					!isAlreadyMerged &&
					!isSuperseded && (
						<div className="text-xs text-muted-foreground pl-6">
							{t("taskReview:merge.branchHasNewCommitsSinceBuild", {
								branch: mergePreview.gitConflicts.baseBranch,
								count: commitsBehind,
							})}
							{getMergeWarningMessage()}
						</div>
					)}
			</div>

			{/* Merge Progress Overlay — shown during merge and for minimum display time after */}
			{(isMerging || showOverlay) && (
				<MergeProgressOverlay
					mergeProgress={mergeProgress}
					logEntries={logEntries}
				/>
			)}

			{/* Actions Footer */}
			<div className="px-4 py-3 bg-muted/20 border-t border-border space-y-3">
				{/* PR-first guided flow. We nudge the user to open a PR before
				    closing: a 2-step tracker + an adaptive hero. Until a PR exists
				    the hero is "Create PR" and closing is demoted to a subtle link;
				    once a PR exists the hero becomes "Approve & close". */}
				{onRequestComplete && (
					<div className="space-y-3">
						{/* Step tracker */}
						<div className="flex items-center gap-2.5 rounded-lg border border-border bg-background/40 px-3 py-2">
							<div className="flex items-center gap-2">
								<span
									className={cn(
										"flex h-6 w-6 items-center justify-center rounded-full text-2xs font-bold transition-colors",
										hasExistingPr
											? "bg-success text-success-foreground"
											: "bg-info text-info-foreground ring-2 ring-info/25",
									)}
								>
									{hasExistingPr ? <CheckCheck className="h-3.5 w-3.5" /> : "1"}
								</span>
								<span
									className={cn(
										"text-xs font-medium",
										hasExistingPr ? "text-success" : "text-foreground",
									)}
								>
									{t("taskReview:close.flow.stepPr")}
								</span>
							</div>
							<span
								className={cn(
									"h-0.5 flex-1 rounded-full transition-colors",
									hasExistingPr ? "bg-success/40" : "bg-border",
								)}
							/>
							<div className="flex items-center gap-2">
								<span
									className={cn(
										"flex h-6 w-6 items-center justify-center rounded-full text-2xs font-bold transition-colors",
										hasExistingPr
											? "bg-success text-success-foreground ring-2 ring-success/25"
											: "bg-muted text-muted-foreground",
									)}
								>
									2
								</span>
								<span
									className={cn(
										"text-xs font-medium",
										hasExistingPr ? "text-foreground" : "text-muted-foreground",
									)}
								>
									{t("taskReview:close.flow.stepClose")}
								</span>
							</div>
						</div>

						{/* Adaptive hero: create the PR first, then close */}
						{hasExistingPr ? (
							<Button
								variant="success"
								onClick={onRequestComplete}
								disabled={actionsBusy}
								className="w-full shadow-sm"
							>
								{isCompleting ? (
									<Loader2 className="mr-2 h-4 w-4 animate-spin" />
								) : (
									<CheckCheck className="mr-2 h-4 w-4" />
								)}
								{t("taskReview:close.action")}
							</Button>
						) : (
							<div className="space-y-1.5">
								<Button
									variant="info"
									onClick={() => onShowPRDialog?.(true)}
									disabled={actionsBusy}
									className="w-full shadow-sm"
								>
									{isCreatingPR ? (
										<Loader2 className="mr-2 h-4 w-4 animate-spin" />
									) : (
										<GitPullRequest className="mr-2 h-4 w-4" />
									)}
									{t("taskReview:close.flow.createPrCta")}
								</Button>
								<button
									type="button"
									onClick={onRequestComplete}
									disabled={actionsBusy}
									className="mx-auto flex items-center gap-1 text-2xs text-muted-foreground underline-offset-2 transition-colors hover:text-warning hover:underline disabled:opacity-50"
								>
									{t("taskReview:close.closeWithoutPr")}
								</button>
							</div>
						)}

						<div className="flex items-center gap-2 text-2xs text-muted-foreground">
							<span className="h-px flex-1 bg-border" />
							{t("taskReview:close.orGitActions")}
							<span className="h-px flex-1 bg-border" />
						</div>
					</div>
				)}

				{/* Stage Only Option - only show after conflicts have been checked (not for already_merged/superseded) */}
				{mergePreview && !isAlreadyMerged && !isSuperseded && (
					// biome-ignore lint/a11y/noLabelWithoutControl: label association is implicit
					<label className="inline-flex items-center gap-2.5 text-sm cursor-pointer select-none px-3 py-2 rounded-lg border border-border bg-background/50 hover:bg-background/80 transition-colors">
						<Checkbox
							checked={stageOnly}
							onCheckedChange={(checked) => onStageOnlyChange(checked === true)}
							className="border-muted-foreground/50 data-[state=checked]:border-primary"
						/>
						<span
							className={cn(
								"transition-colors",
								stageOnly ? "text-foreground" : "text-muted-foreground",
							)}
						>
							{t("taskReview:merge.status.stageOnly")}
						</span>
					</label>
				)}

				{suiteHold && <SuiteHoldNotice webUrl={suiteHold.webUrl} />}

				{/* Primary Actions */}
				<div className="flex gap-2">
					{/* State 1: No merge preview yet - show "Check for Conflicts" */}
					{!mergePreview && !isLoadingPreview && (
						<Button
							variant="default"
							onClick={onLoadMergePreview}
							disabled={isMerging || isDiscarding}
							className="flex-1"
						>
							<GitMerge className="mr-2 h-4 w-4" />
							{t("taskReview:merge.checkForConflicts")}
						</Button>
					)}

					{/* State 2: Loading merge preview */}
					{isLoadingPreview && (
						<Button variant="default" disabled className="flex-1">
							<Loader2 className="mr-2 h-4 w-4 animate-spin" />
							{t("taskReview:merge.checkingForConflicts")}
						</Button>
					)}

					{/* State 3a: Already Merged - show "Mark as Done" as primary action */}
					{mergePreview && !isLoadingPreview && isAlreadyMerged && (
						<Tooltip>
							<TooltipTrigger asChild>
								<Button
									variant="success"
									onClick={onMerge}
									disabled={isMerging || isDiscarding}
									className="flex-1"
								>
									{isMerging ? (
										<>
											<Loader2 className="mr-2 h-4 w-4 animate-spin" />
											{t("taskReview:merge.buttons.completing")}
										</>
									) : (
										<>
											<CheckCheck className="mr-2 h-4 w-4" />
											{t("taskReview:merge.actions.markAsDone")}
										</>
									)}
								</Button>
							</TooltipTrigger>
							<TooltipContent>
								<p className="max-w-xs">
									{t("taskReview:merge.alreadyMergedTooltip")}
								</p>
							</TooltipContent>
						</Tooltip>
					)}

					{/* State 3b: Superseded - show both "View Comparison" and "Discard" */}
					{mergePreview && !isLoadingPreview && isSuperseded && (
						<>
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant="outline"
										onClick={() => onShowConflictDialog(true)}
										disabled={isMerging || isDiscarding}
										className="flex-1"
									>
										<Eye className="mr-2 h-4 w-4" />
										{t("taskReview:merge.actions.viewComparison")}
									</Button>
								</TooltipTrigger>
								<TooltipContent>
									<p className="max-w-xs">
										{t("taskReview:merge.supersededCompareTooltip")}
									</p>
								</TooltipContent>
							</Tooltip>
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant="destructive"
										onClick={() => onShowDiscardDialog(true)}
										disabled={isMerging || isDiscarding}
										className="flex-1"
									>
										<FolderX className="mr-2 h-4 w-4" />
										{t("taskReview:merge.actions.discardTask")}
									</Button>
								</TooltipTrigger>
								<TooltipContent>
									<p className="max-w-xs">
										{t("taskReview:merge.supersededDiscardTooltip")}
									</p>
								</TooltipContent>
							</Tooltip>
						</>
					)}

					{/* State 3c: Normal merge - show appropriate merge/stage button */}
					{mergePreview &&
						!isLoadingPreview &&
						!isAlreadyMerged &&
						!isSuperseded && (
							<Tooltip>
								<TooltipTrigger asChild>
									<Button
										variant={
											hasGitConflicts || isBranchBehind || hasPathMappedMerges
												? "warning"
												: "success"
										}
										onClick={onMerge}
										disabled={isMerging || isDiscarding || Boolean(suiteHold)}
										className="flex-1"
									>
										{isMerging ? (
											<>
												<Loader2 className="mr-2 h-4 w-4 animate-spin" />
												{getMergeButtonText()}
											</>
										) : (
											<>
												<GitMerge className="mr-2 h-4 w-4" />
												{getMergeButtonIdleText()}
											</>
										)}
									</Button>
								</TooltipTrigger>
								<TooltipContent>
									<p className="max-w-xs">{t("tasks:review.mergeTooltip")}</p>
								</TooltipContent>
							</Tooltip>
						)}

					{/* Update PR button — creation is the hero above (PR-first flow), so
					    here we only surface "Update PR" once a PR exists. When the close
					    flow isn't wired (no onRequestComplete), keep the create/update
					    button for backward compatibility. */}
					{onShowPRDialog &&
						(existingPrUrl || !onRequestComplete) &&
						!isAlreadyMerged &&
						!isSuperseded && (
						<Button
							variant="info"
							onClick={() => onShowPRDialog(true)}
							disabled={isMerging || isDiscarding || isCreatingPR}
							className="flex-1"
							title={
								existingPrUrl
									? t("taskReview:pr.updateTooltip")
									: undefined
							}
						>
							{isCreatingPR ? (
								<>
									<Loader2 className="mr-2 h-4 w-4 animate-spin" />
									{existingPrUrl
										? t("taskReview:pr.actions.updating")
										: t("taskReview:pr.actions.creating")}
								</>
							) : (
								<>
									<GitPullRequest className="mr-2 h-4 w-4" />
									{existingPrUrl
										? t("common:buttons.updatePR")
										: t("common:buttons.createPR")}
								</>
							)}
						</Button>
					)}

					{/* Discard button - hide for superseded (shown as primary action there) */}
					{!isSuperseded && (
						<Button
							variant="outline"
							size="icon"
							onClick={() => onShowDiscardDialog(true)}
							disabled={isMerging || isDiscarding || isCreatingPR}
							className="text-muted-foreground hover:text-destructive hover:bg-destructive/10 hover:border-destructive/30"
							title={t("taskReview:merge.status.discardBuild")}
						>
							<FolderX className="h-4 w-4" />
						</Button>
					)}
				</div>
			</div>
		</div>
	);
}
