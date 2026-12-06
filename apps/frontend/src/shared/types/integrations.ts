/**
 * External integrations (Linear, GitHub)
 */

// ============================================
// Linear Integration Types
// ============================================

export interface LinearIssue {
	id: string;
	identifier: string; // e.g., "ABC-123"
	title: string;
	description?: string;
	state: {
		id: string;
		name: string;
		type: string; // 'backlog' | 'unstarted' | 'started' | 'completed' | 'canceled'
	};
	priority: number; // 0-4, where 1 is urgent
	priorityLabel: string;
	labels: Array<{ id: string; name: string; color: string }>;
	assignee?: {
		id: string;
		name: string;
		email: string;
	};
	project?: {
		id: string;
		name: string;
	};
	createdAt: string;
	updatedAt: string;
	url: string;
}

export interface LinearTeam {
	id: string;
	name: string;
	key: string;
}

export interface LinearProject {
	id: string;
	name: string;
	state: string;
}

export interface LinearImportResult {
	success: boolean;
	imported: number;
	failed: number;
	errors?: string[];
}

export interface LinearSyncStatus {
	connected: boolean;
	teamName?: string;
	projectName?: string;
	issueCount?: number;
	lastSyncedAt?: string;
	error?: string;
}

// ============================================
// Azure DevOps Integration Types
// ============================================

export interface AzureDevOpsWorkItem {
	id: number;
	title: string;
	description?: string;
	state: string; // e.g., 'New', 'Active', 'Resolved', 'Closed'
	workItemType: string; // e.g., 'Bug', 'Task', 'User Story', 'Epic'
	assignedTo?: string;
	tags: string[];
	priority?: number; // 1-4
	createdDate?: string;
	areaPath?: string;
	iterationPath?: string;
	url?: string; // The REST address (`_apis/wit/workItems/<id>`)
	webUrl?: string | null; // The page people open in Azure Boards
	repository?: string; // Repository name where the work item is associated
	acceptanceCriteria?: string; // HTML from Microsoft.VSTS.Common.AcceptanceCriteria
}

export interface AzureDevOpsImportResult {
	success: boolean;
	imported: number;
	failed: number;
	errors?: string[];
	tasks?: import("./task").Task[];
}

export interface AzureDevOpsRepository {
	id: string;
	name: string;
	project: string;
	defaultBranch?: string;
	webUrl?: string;
}

export interface AzureDevOpsSyncStatus {
	connected: boolean;
	organizationUrl?: string;
	projectName?: string;
	workItemCount?: number;
	lastSyncedAt?: string;
	error?: string;
}

// ============================================
// Jira Integration Types
// ============================================

export interface JiraWorkItem {
	id: string; // Jira issue key (e.g., 'PROJ-123')
	title: string;
	description?: string;
	state: string; // e.g., 'To Do', 'In Progress', 'Done'
	/** Jira's status category, the same in every language: new, indeterminate or done. */
	stateCategory?: "new" | "indeterminate" | "done" | null;
	workItemType: string; // e.g., 'Bug', 'Task', 'Story', 'Epic'
	assignedTo?: string;
	tags: string[]; // labels
	priority?: string; // e.g., 'Highest', 'High', 'Medium', 'Low', 'Lowest'
	createdDate?: string;
	projectKey?: string;
	url?: string;
	acceptanceCriteria?: string; // Plain text from autodetected Jira custom field
	updatedDate?: string | null;
	/** The issue's components (a project's sub-parts). */
	components?: string[];
	/** Story points, when the site has the field and the issue sets them. */
	storyPoints?: number | null;
	/** The issue's sprints, oldest first. */
	sprints?: JiraSprintRef[];
	/** The parent issue: the epic of a story, the story of a sub-task. */
	parent?: { key: string; summary: string; type: string } | null;
	/** The issue's epic (its parent when that is an epic, or Data Center's epic link). */
	epic?: { key: string; summary: string } | null;
	/** Time logged on the issue itself, in seconds (Jira's `timespent`); never who logged it. */
	timeSpentSeconds?: number | null;
}

/** A Jira sprint as an issue names it. */
export interface JiraSprintRef {
	id: number;
	name: string;
	state: "active" | "future" | "closed";
	goal?: string;
	startDate?: string;
	endDate?: string;
}

/**
 * A search in the Jira import panel, run by Jira (`src/connectors/jira/jql.py`):
 * every part is optional and they all apply together.
 */
export interface JiraSearchQuery {
	text?: string;
	/** A JQL of the person's own, joined with the rest (its ORDER BY wins). */
	jql?: string;
	/** Assigned to the connected account. */
	mine?: boolean;
	/** In one of the board's open sprints. */
	currentSprint?: boolean;
	/** Not in a done status. */
	openOnly?: boolean;
	types?: string[];
	statuses?: string[];
	/** Where the next page starts, from the last page. */
	cursor?: string;
	maxResults?: number;
}

export interface JiraSearchPage {
	items: JiraWorkItem[];
	/** The next page's cursor, null at the last page. */
	next: string | null;
}

/** The connected project's issue types and statuses, for the panel's filters. */
export interface JiraProjectMeta {
	issueTypes: Array<{ id: string; name: string }>;
	statuses: Array<{ id: string; name: string; category: string }>;
}

/** Issues read again by key, and the keys Jira no longer knows. */
export interface JiraIssuesByKey {
	items: JiraWorkItem[];
	missing: string[];
}

export interface JiraSyncStatus {
	connected: boolean;
	instanceUrl?: string;
	projectKey?: string;
	issueCount?: number;
	lastSyncedAt?: string;
	error?: string;
}

// ============================================
// GitHub Integration Types
// ============================================

export interface GitHubRepository {
	id: number;
	name: string;
	fullName: string; // owner/repo
	description?: string;
	url: string;
	defaultBranch: string;
	private: boolean;
	owner: {
		login: string;
		avatarUrl?: string;
	};
}

export interface GitHubIssue {
	id: number;
	number: number;
	title: string;
	body?: string;
	state: "open" | "closed";
	labels: Array<{
		id: number;
		name: string;
		color: string;
		description?: string;
	}>;
	assignees: Array<{ login: string; avatarUrl?: string }>;
	author: {
		login: string;
		avatarUrl?: string;
	};
	milestone?: {
		id: number;
		title: string;
		state: "open" | "closed";
	};
	createdAt: string;
	updatedAt: string;
	closedAt?: string;
	commentsCount: number;
	url: string;
	htmlUrl: string;
	repoFullName: string;
}

/**
 * Result type for paginated issue fetching
 */
export interface PaginatedIssuesResult {
	issues: GitHubIssue[];
	hasMore: boolean;
}

export interface GitHubSyncStatus {
	connected: boolean;
	repoFullName?: string;
	repoDescription?: string;
	issueCount?: number;
	lastSyncedAt?: string;
	error?: string;
	/**
	 * A local project's saved repository checked against its own git remotes
	 * (`forge/project-forge-binding.ts`): the pull request and issue pages say
	 * when the repository they show is not the project's own. None for a server
	 * project.
	 */
	repoBinding?: import("./forge-binding").ForgeBinding;
}

export interface GitHubImportResult {
	success: boolean;
	imported: number;
	failed: number;
	errors?: string[];
	tasks?: import("./task").Task[];
}

export interface GitHubInvestigationResult {
	success: boolean;
	issueNumber: number;
	analysis: {
		summary: string;
		proposedSolution: string;
		affectedFiles: string[];
		estimatedComplexity: "simple" | "standard" | "complex";
		acceptanceCriteria: string[];
	};
	taskId?: string;
	error?: string;
}

export interface GitHubInvestigationStatus {
	phase:
		| "idle"
		| "fetching"
		| "analyzing"
		| "creating_task"
		| "complete"
		| "error";
	issueNumber?: number;
	progress: number;
	message: string;
	error?: string;
}

// ============================================
// GitLab Integration Types
// ============================================

export interface GitLabIssue {
	id: number;
	iid: number; // Project-scoped ID (GitLab uses iid for display)
	title: string;
	description?: string;
	state: "opened" | "closed";
	labels: string[]; // GitLab uses string array, not objects
	assignees: Array<{ username: string; avatarUrl?: string }>;
	author: {
		username: string;
		avatarUrl?: string;
	};
	milestone?: {
		id: number;
		title: string;
		state: "active" | "closed";
	};
	createdAt: string;
	updatedAt: string;
	closedAt?: string;
	userNotesCount: number; // GitLab's comment count field
	webUrl: string;
	projectPathWithNamespace: string;
}

export interface GitLabMergeRequest {
	id: number;
	iid: number;
	title: string;
	description?: string;
	state: "opened" | "closed" | "merged" | "locked";
	sourceBranch: string;
	targetBranch: string;
	author: {
		username: string;
		avatarUrl?: string;
	};
	assignees: Array<{ username: string; avatarUrl?: string }>;
	labels: string[];
	webUrl: string;
	createdAt: string;
	updatedAt: string;
	mergedAt?: string;
	mergeStatus: string;
}

export interface GitLabNote {
	id: number;
	body: string;
	author: {
		username: string;
		avatarUrl?: string;
	};
	createdAt: string;
	updatedAt: string;
	system: boolean; // System-generated notes (status changes, etc.)
}

export interface GitLabSyncStatus {
	connected: boolean;
	instanceUrl?: string; // GitLab-specific: base URL of instance
	projectPathWithNamespace?: string;
	projectDescription?: string;
	issueCount?: number;
	lastSyncedAt?: string;
	error?: string;
	/**
	 * Whether the GitLab project listed is the project's own (its git
	 * remotes); absent for a server project.
	 */
	repoBinding?: import("./forge-binding").ForgeBinding;
}

export interface GitLabImportResult {
	success: boolean;
	imported: number;
	failed: number;
	errors?: string[];
	tasks?: import("./task").Task[];
}

export interface GitLabInvestigationResult {
	success: boolean;
	issueIid: number; // GitLab uses iid
	analysis: {
		summary: string;
		proposedSolution: string;
		affectedFiles: string[];
		estimatedComplexity: "simple" | "standard" | "complex";
		acceptanceCriteria: string[];
	};
	taskId?: string;
	error?: string;
}

export interface GitLabInvestigationStatus {
	phase:
		| "idle"
		| "fetching"
		| "analyzing"
		| "creating_task"
		| "complete"
		| "error";
	issueIid?: number;
	progress: number;
	message: string;
	error?: string;
}

// ============================================
// GitLab MR Review Types
// ============================================

export interface GitLabMRReviewFinding {
	id: string;
	severity: "critical" | "high" | "medium" | "low";
	category:
		| "security"
		| "quality"
		| "style"
		| "test"
		| "docs"
		| "pattern"
		| "performance";
	title: string;
	description: string;
	file: string;
	line: number;
	endLine?: number;
	suggestedFix?: string;
	fixable: boolean;
}

export interface GitLabMRReviewResult {
	jev?: import("./jev").JevObservation;
	mrIid: number;
	project: string;
	success: boolean;
	findings: GitLabMRReviewFinding[];
	summary: string;
	overallStatus: "approve" | "request_changes" | "comment";
	reviewedAt: string;
	reviewedCommitSha?: string;
	isFollowupReview?: boolean;
	previousReviewId?: number;
	resolvedFindings?: string[];
	unresolvedFindings?: string[];
	newFindingsSinceLastReview?: string[];
	hasPostedFindings?: boolean;
	postedFindingIds?: string[];
}

export interface GitLabMRReviewProgress {
	phase: "fetching" | "analyzing" | "generating" | "posting" | "complete";
	mrIid: number;
	progress: number;
	message: string;
}

export interface GitLabNewCommitsCheck {
	hasNewCommits: boolean;
	currentSha?: string;
	reviewedSha?: string;
	newCommitCount?: number;
}

// ============================================
// Roadmap Integration Types (Canny, etc.)
// ============================================

/**
 * Represents a feedback item from an external roadmap service
 */
export interface RoadmapFeedbackItem {
	externalId: string;
	title: string;
	description: string;
	votes: number;
	status: string; // Provider-specific status
	url: string;
	createdAt: Date;
	updatedAt?: Date;
	author?: string;
	tags?: string[];
}

/**
 * Connection status for a roadmap provider
 */
export interface RoadmapProviderConnection {
	id: string;
	name: string;
	connected: boolean;
	lastSync?: Date;
	error?: string;
}

/**
 * Configuration for a roadmap provider integration
 */
export interface RoadmapProviderConfig {
	enabled: boolean;
	apiKey?: string;
	boardId?: string;
	autoSync?: boolean;
	syncIntervalMinutes?: number;
}

/**
 * Canny-specific status values
 */
export type CannyStatus =
	| "open"
	| "under review"
	| "planned"
	| "in progress"
	| "complete"
	| "closed";
