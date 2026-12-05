import { useCallback, useEffect, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { GitHubIssue } from "../../shared/types";
import { useProjectStore } from "../stores/project-store";
import { useTaskStore } from "../stores/task-store";
import { GitHubSetupModal } from "./GitHubSetupModal";
import { ForgeRepoWarning } from "./forge-binding/ForgeRepoWarning";
import {
	BatchReviewWizard,
	EmptyState,
	InvestigationDialog,
	IssueDetail,
	IssueList,
	IssueListHeader,
	NotConnectedState,
} from "./github-issues/components";
import {
	useAutoFix,
	useGitHubInvestigation,
	useGitHubIssues,
	useIssueFiltering,
} from "./github-issues/hooks";
import { useAnalyzePreview } from "./github-issues/hooks/useAnalyzePreview";
import { useServerIssueCards } from "./github-issues/hooks/useServerIssueCards";
import type { GitHubIssuesProps } from "./github-issues/types";

export function GitHubIssues({
	onOpenSettings,
	onNavigateToTask,
}: Readonly<GitHubIssuesProps>) {
	const { t } = useTranslation("common");
	const projects = useProjectStore((state) => state.projects);
	const selectedProjectId = useProjectStore((state) => state.selectedProjectId);
	const selectedProject = projects.find((p) => p.id === selectedProjectId);
	const tasks = useTaskStore((state) => state.tasks);
	// A server project's issues become cards of its shared board; its agents
	// (investigation, auto-fix, batch analysis) do not run on this computer.
	const serverProject = Boolean(selectedProject?.remote);
	const serverCards = useServerIssueCards(selectedProject?.id, onNavigateToTask);

	const {
		syncStatus,
		connectionError,
		isLoading,
		isLoadingMore,
		error,
		selectedIssueNumber,
		selectedIssue,
		filterState,
		hasMore,
		selectIssue,
		getFilteredIssues,
		getOpenIssuesCount,
		handleRefresh,
		handleFilterChange,
		handleLoadMore,
		handleSearchStart,
		handleSearchClear,
	} = useGitHubIssues(selectedProject?.id);

	const {
		investigationStatus,
		lastInvestigationResult,
		startInvestigation,
		resetInvestigationStatus,
	} = useGitHubInvestigation(selectedProject?.id);

	const { searchQuery, setSearchQuery, filteredIssues, isSearchActive } =
		useIssueFiltering(getFilteredIssues(), {
			onSearchStart: handleSearchStart,
			onSearchClear: handleSearchClear,
		});

	const {
		config: autoFixConfig,
		getQueueItem: getAutoFixQueueItem,
		toggleAutoFix,
		checkForNewIssues,
	} = useAutoFix(selectedProject?.id);

	// Analyze & Group Issues (proactive workflow)
	const {
		isWizardOpen,
		isAnalyzing,
		isApproving,
		analysisProgress,
		analysisResult,
		analysisError,
		openWizard,
		closeWizard,
		startAnalysis,
		approveBatches,
	} = useAnalyzePreview({ projectId: selectedProject?.id || "" });

	const [showInvestigateDialog, setShowInvestigateDialog] = useState(false);
	const [selectedIssueForInvestigation, setSelectedIssueForInvestigation] =
		useState<GitHubIssue | null>(null);
	const [showGitHubSetup, setShowGitHubSetup] = useState(false);

	// Show GitHub setup modal when module is not installed
	useEffect(() => {
		if (analysisError?.includes("GitHub automation module not installed")) {
			setShowGitHubSetup(true);
		}
	}, [analysisError]);

	// Build a map of GitHub issue numbers to task IDs for quick lookup
	const issueToTaskMap = useMemo(() => {
		const map = new Map<number, string>();
		for (const task of tasks) {
			if (task.metadata?.githubIssueNumber) {
				map.set(task.metadata.githubIssueNumber, task.specId || task.id);
			}
		}
		for (const [issueNumber, taskId] of serverCards.created) {
			map.set(issueNumber, taskId);
		}
		return map;
	}, [tasks, serverCards.created]);

	// Enhanced refresh that also checks for new auto-fix issues
	const handleRefreshWithAutoFix = useCallback(() => {
		handleRefresh();
		// Also check for new auto-fix issues if enabled
		if (autoFixConfig?.enabled) {
			checkForNewIssues();
		}
	}, [handleRefresh, autoFixConfig?.enabled, checkForNewIssues]);

	const { createCard } = serverCards;
	const handleInvestigate = useCallback(
		(issue: GitHubIssue) => {
			if (serverProject) {
				void createCard(issue.number);
				return;
			}
			setSelectedIssueForInvestigation(issue);
			setShowInvestigateDialog(true);
		},
		[serverProject, createCard],
	);

	const handleStartInvestigation = useCallback(
		(selectedCommentIds: number[]) => {
			if (selectedIssueForInvestigation) {
				startInvestigation(selectedIssueForInvestigation, selectedCommentIds);
			}
		},
		[selectedIssueForInvestigation, startInvestigation],
	);

	const handleCloseDialog = useCallback(() => {
		setShowInvestigateDialog(false);
		resetInvestigationStatus();
	}, [resetInvestigationStatus]);

	// Not connected state
	if (!syncStatus?.connected) {
		return (
			<NotConnectedState
				error={syncStatus?.error || connectionError}
				onOpenSettings={onOpenSettings}
			/>
		);
	}

	return (
		<div className="flex-1 flex flex-col h-full">
			{/* Header */}
			<IssueListHeader
				repoFullName={syncStatus.repoFullName ?? ""}
				openIssuesCount={getOpenIssuesCount()}
				isLoading={isLoading}
				searchQuery={searchQuery}
				filterState={filterState}
				onSearchChange={setSearchQuery}
				onFilterChange={handleFilterChange}
				onRefresh={handleRefreshWithAutoFix}
				autoFixEnabled={autoFixConfig?.enabled}
				onAutoFixToggle={serverProject ? undefined : toggleAutoFix}
				onAnalyzeAndGroup={serverProject ? undefined : openWizard}
				isAnalyzing={isAnalyzing}
			/>
			<ForgeRepoWarning
				binding={syncStatus.repoBinding}
				repoName={syncStatus.repoFullName}
				onOpenSettings={onOpenSettings}
			/>

			{/* Content */}
			<div className="flex-1 flex min-h-0">
				{/* Issue List */}
				<div className="w-1/2 border-r border-border flex flex-col">
					<IssueList
						issues={filteredIssues}
						selectedIssueNumber={selectedIssueNumber}
						isLoading={isLoading}
						isLoadingMore={isLoadingMore}
						hasMore={hasMore && !isSearchActive}
						error={error}
						onSelectIssue={selectIssue}
						onInvestigate={handleInvestigate}
						onLoadMore={isSearchActive ? undefined : handleLoadMore}
					/>
				</div>

				{/* Issue Detail */}
				<div className="w-1/2 flex flex-col">
					{selectedIssue ? (
						<IssueDetail
							issue={selectedIssue}
							onInvestigate={() => handleInvestigate(selectedIssue)}
							investigationResult={
								lastInvestigationResult?.issueNumber === selectedIssue.number
									? lastInvestigationResult
									: null
							}
							linkedTaskId={issueToTaskMap.get(selectedIssue.number)}
							onViewTask={onNavigateToTask}
							projectId={selectedProject?.id}
							autoFixConfig={serverProject ? null : autoFixConfig}
							autoFixQueueItem={getAutoFixQueueItem(selectedIssue.number)}
						/>
					) : (
						<EmptyState message={t("common:githubIssues.selectIssue")} />
					)}
				</div>
			</div>

			{/* Investigation Dialog */}
			<InvestigationDialog
				open={showInvestigateDialog}
				onOpenChange={(open) => {
					// Closing with X or Escape after an error or a success must
					// reset it too, or the next investigation opens on that state.
					if (open) setShowInvestigateDialog(true);
					else if (
						investigationStatus.phase === "error" ||
						investigationStatus.phase === "complete"
					)
						handleCloseDialog();
					else setShowInvestigateDialog(false);
				}}
				selectedIssue={selectedIssueForInvestigation}
				investigationStatus={investigationStatus}
				onStartInvestigation={handleStartInvestigation}
				onClose={handleCloseDialog}
				projectId={selectedProject?.id}
			/>

			{/* Batch Review Wizard (Proactive workflow) */}
			<BatchReviewWizard
				isOpen={isWizardOpen}
				onClose={closeWizard}
				projectId={selectedProject?.id || ""}
				onStartAnalysis={startAnalysis}
				onApproveBatches={approveBatches}
				analysisProgress={analysisProgress}
				analysisResult={analysisResult}
				analysisError={analysisError}
				isAnalyzing={isAnalyzing}
				isApproving={isApproving}
			/>

			{/* GitHub Setup Modal - shown when GitHub module is not configured */}
			{selectedProject && (
				<GitHubSetupModal
					open={showGitHubSetup}
					onOpenChange={setShowGitHubSetup}
					project={selectedProject}
					onComplete={() => {
						setShowGitHubSetup(false);
						// Retry the analysis after setup is complete
						openWizard();
						startAnalysis();
					}}
					onSkip={() => setShowGitHubSetup(false)}
				/>
			)}
		</div>
	);
}
