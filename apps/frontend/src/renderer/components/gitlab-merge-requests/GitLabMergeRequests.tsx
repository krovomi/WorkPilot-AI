import { AlertCircle, Plus } from "lucide-react";
import { useState } from "react";
import { ForgeRepoWarning } from "../forge-binding/ForgeRepoWarning";
import { Button } from "../ui/button";
import { CreateMergeRequestDialog } from "./components/CreateMergeRequestDialog";
import { MergeRequestList } from "./components/MergeRequestList";
import { MRDetail } from "./components/MRDetail";
import { useGitLabMRs } from "./hooks/useGitLabMRs";
import { useTranslation } from "react-i18next";

interface GitLabMergeRequestsProps {
	readonly projectId: string;
	readonly onOpenSettings?: () => void;
}

export function GitLabMergeRequests({
	projectId,
	onOpenSettings,
}: GitLabMergeRequestsProps) {
	const { t } = useTranslation();
	const [stateFilter, setStateFilter] = useState<
		"opened" | "closed" | "merged" | "all"
	>("opened");
	const [showCreateDialog, setShowCreateDialog] = useState(false);

	// Use the new hook for MR state management
	const {
		mergeRequests,
		isLoading,
		error,
		selectedMR,
		selectedMRIid,
		reviewResult,
		reviewProgress,
		isReviewing,
		selectMR,
		refresh,
		runReview,
		runFollowupReview,
		checkNewCommits,
		cancelReview,
		postReview,
		mergeMR,
		approveMR,
		projectPath,
		repoBinding,
	} = useGitLabMRs(projectId, { stateFilter });

	const handleCreateSuccess = async (mrIid: number) => {
		// Refresh the list and select the newly created MR
		await refresh();
		selectMR(mrIid);
	};

	if (error) {
		return (
			<div className="flex flex-col items-center justify-center h-full p-8">
				<AlertCircle className="h-12 w-12 text-destructive mb-4" />
				<p className="text-sm text-muted-foreground text-center">{error}</p>
				<div className="flex gap-2 mt-4">
					<Button variant="outline" onClick={refresh}>
						{t("gitlab:mergeRequests.tryAgain")}
					</Button>
					{/* The usual cause is a project without GitLab set up. */}
					{onOpenSettings && (
						<Button variant="outline" onClick={onOpenSettings}>
							{t("gitlab:notConnected.openSettings")}
						</Button>
					)}
				</div>
			</div>
		);
	}

	return (
		<div className="flex h-full flex-col">
			<ForgeRepoWarning
				binding={repoBinding}
				repoName={projectPath}
				onOpenSettings={onOpenSettings}
			/>
			<div className="flex min-h-0 flex-1">
			{/* List Panel */}
			<div className="w-1/2 border-r border-border flex flex-col">
				<MergeRequestList
					mergeRequests={mergeRequests}
					isLoading={isLoading}
					selectedMrIid={selectedMRIid}
					onSelectMr={(mr) => selectMR(mr.iid)}
					onRefresh={refresh}
					stateFilter={stateFilter}
					onStateFilterChange={setStateFilter}
				/>
				<div className="p-2 border-t border-border">
					<Button
						onClick={() => setShowCreateDialog(true)}
						className="w-full gap-2"
						size="sm"
					>
						<Plus className="h-4 w-4" />
						{t("gitlab:mergeRequests.newMR")}
					</Button>
				</div>
			</div>

			{/* Detail Panel */}
			<div className="flex-1 flex flex-col">
				{selectedMR ? (
					<MRDetail
						projectId={projectId}
						mr={selectedMR}
						reviewResult={reviewResult}
						reviewProgress={reviewProgress}
						isReviewing={isReviewing}
						onRunReview={() => runReview(selectedMR.iid)}
						onRunFollowupReview={() => runFollowupReview(selectedMR.iid)}
						onCheckNewCommits={() => checkNewCommits(selectedMR.iid)}
						onCancelReview={() => cancelReview(selectedMR.iid)}
						onPostReview={(selectedFindingIds) =>
							postReview(selectedMR.iid, selectedFindingIds)
						}
						onMergeMR={(mergeMethod) => mergeMR(selectedMR.iid, mergeMethod)}
						onApproveMR={() => approveMR(selectedMR.iid)}
					/>
				) : (
					<div className="flex items-center justify-center h-full text-muted-foreground">
						{t("gitlab:mergeRequests.selectMR")}
					</div>
				)}
			</div>
			</div>

			{/* Create Dialog */}
			<CreateMergeRequestDialog
				open={showCreateDialog}
				onOpenChange={setShowCreateDialog}
				projectId={projectId}
				onSuccess={handleCreateSuccess}
			/>
		</div>
	);
}
