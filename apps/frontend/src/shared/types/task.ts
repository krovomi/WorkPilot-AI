/**
 * Task-related types
 */

import type { TrackerKind, TrackerLinkRecord } from "../tracker-links";
import type { BlockedKind, HumanResolution } from "../utils/subtask-unblock";
import type { BudgetPauseDetail } from "./cost-budget";
import type { GeneratedReviewSource } from "./generated-review";
import type {
	CompletablePhase,
	ExecutionPhase as ExecutionPhaseType,
} from "../constants/phase-protocol";
import type {
	PhaseModelConfig,
	PhaseProviderConfig,
	PhaseThinkingConfig,
	ThinkingLevel,
} from "./settings";
import type { AnomalyPauseDetail, SandboxPauseDetail } from "./agent-safety";
import type { PolicyPauseDetail } from "./governance";
import type { TaskGoalSummary } from "./goal";
import type { TaskCapturesChoice, TaskCapturesSummary } from "./task-captures";
import type { MobileBootstrapMark, MobilePlatform } from "./mobile";
import type { TaskSmartEstimate } from "./smart-estimation";
import type {
	CiSuiteRecord,
	SuitePlacement,
	TestPlacementMode,
} from "./suite-placement";

/** What the circuit breaker saw when it paused a task (`agents/tool_breaker.py`). */
export interface BreakerPauseDetail {
	tool: string;
	repeats: number;
	limit: number;
}

/** What "Stop all agents" stopped (`main/ipc-handlers/task/stop-all-handlers.ts`). */
export interface StopAllResult {
	/** Tasks paused, to resume one by one. */
	pausedTasks: string[];
	/** Other agent processes (ideation, roadmap, insights…) stopped outright. */
	stoppedProcesses: number;
	/** Tasks whose pause could not be written: stopped all the same. */
	failedTasks: string[];
	/** Runs and jobs of server projects, started by this person, stopped there. */
	serverAgents?: number;
	/** Server projects that could not be asked to stop (offline, refused). */
	serverFailed?: number;
}

/** The voice assistant's spoken « stop » (`AGENTS_STOP_AFTER_STEP`). */
export interface StopAfterStepResult {
	/** Tasks that stop after the tool call in flight, then wait to be resumed. */
	stoppingTasks: string[];
	/** Tasks whose pause could not be written: they keep running. */
	failedTasks: string[];
}

/** One phase's engine: provider × model × effort (see shared/utils/task-engine.ts). */
export interface EngineTrio {
	provider: string;
	model: string;
	effort: ThinkingLevel;
}

/** A task's engine, phase by phase. */
export type TaskEngine = Record<"spec" | "planning" | "coding" | "qa", EngineTrio>;

export type TaskStatus =
	| "backlog"
	| "queue"
	| "in_progress"
	| "ai_review"
	| "human_review"
	| "build_failed" // CI pipeline (any provider) went red on this task's branch — "Build rouge" column
	| "done"
	| "pr_created"
	| "error";

/**
 * A list of the Kanban's manual order: one per status, plus the two outcome
 * columns (« Échec », « Abandonnée », renderer/lib/kanban-columns.ts).
 */
export type TaskOrderColumn = TaskStatus | "failed" | "abandoned";

// Maps task status columns to ordered task IDs for kanban board reordering
export type TaskOrderState = Record<TaskStatus, string[]> &
	Partial<Record<Exclude<TaskOrderColumn, TaskStatus>, string[]>>;

// Reason why a task is in human_review status
// - 'completed': All subtasks done and QA passed, ready for final approval/merge
// - 'errors': Subtasks failed during execution
// - 'qa_rejected': QA found issues that need fixing
// - 'plan_review': Spec/plan created and awaiting approval before coding starts
// - 'prompt_too_long': The accumulated conversation exceeded the LLM context
//                     limit; retrying with the same context will never succeed.
//                     User should reset the conversation or switch to a provider
//                     with a larger context window.
// - 'qa_unverified': The build completed but the QA agent could not reach a
//                    verdict (it crashed, or never recorded its sign-off). The
//                    code is there; only the automatic validation is missing.
//                    A warning to review by hand, not a failure.
export type ReviewReason =
	| "completed"
	| "errors"
	| "qa_rejected"
	| "qa_unverified"
	| "plan_review"
	| "stopped"
	| "prompt_too_long";

// "blocked" = the agent did all it could but the subtask needs manual action
// (e.g. an e2e test that must be run by a human). The backend treats it as DONE
// for build-completion (see core/progress.py count_subtasks), so the frontend
// must too — otherwise a finished build shows e.g. 2/3 and an undersized %.
export type SubtaskStatus =
	| "pending"
	| "in_progress"
	| "completed"
	| "blocked"
	| "failed";

// Re-exported from constants - single source of truth
export type ExecutionPhase = ExecutionPhaseType;

export interface ExecutionProgress {
	phase: ExecutionPhase;
	phaseProgress: number; // 0-100 within current phase
	overallProgress: number; // 0-100 overall
	currentSubtask?: string; // Current subtask being processed
	message?: string; // Current status message
	startedAt?: Date;
	sequenceNumber?: number; // Monotonically increasing counter to detect stale updates
	// FIX (ACS-203): Track completed phases to prevent phase overlaps
	// When a phase completes, it's added to this array before transitioning to the next phase
	// This ensures that planning is marked complete before coding starts, etc.
	completedPhases?: CompletablePhase[]; // Phases that have successfully completed
}

export interface Subtask {
	id: string;
	title: string;
	description: string;
	status: SubtaskStatus;
	files: string[];
	/**
	 * Why a subtask ended up "blocked" (e.g. "Failed after 5 attempts"). Set by
	 * the backend when the agent gives up; surfaced in the UI so a blocked
	 * subtask reads as "needs attention" rather than a silent gray state.
	 */
	blockedReason?: string;
	/** Why, from a closed list, so the panel can say what to do. */
	blockedKind?: BlockedKind;
	/** What the person answered when they sent it back to the agent. */
	humanReply?: string;
	/** Set when the person marked it done or not needed themselves. */
	humanResolution?: HumanResolution;
	verification?: {
		type: "command" | "browser";
		run?: string;
		scenario?: string;
	};
	/**
	 * Provenance marker. "change_request" = this subtask was created from a user
	 * "Request Changes" submission during human review — i.e. a trace of a
	 * modification the user explicitly asked for. The Subtasks tab renders these
	 * with a distinct colour so they stand out from the originally-planned ones.
	 */
	origin?: "change_request";
	/** ISO timestamp recorded when a change_request subtask was created. */
	requestedAt?: string;
}

/** A check of the machine that a start would fail (pre-analysis before « En cours »). */
export type TaskReadinessProblem = "no_git" | "no_commit" | "no_auth";

/**
 * The pre-analysis of a card about to start (docs/architecture/task-readiness.md):
 * quick checks always, an AI review only for a short card.
 */
export interface TaskReadiness {
	/** False when the card should not start as it is. */
	ready: boolean;
	/** The machine check that failed: starting now would fail. */
	problem?: TaskReadinessProblem;
	/** The review of a short card: what to answer before it starts. */
	questions?: SpecInterviewQuestion[];
}

/**
 * A clarifying question produced by the pre-planning spec interview.
 * Answers are appended to the task description before planning starts.
 */
export interface SpecInterviewQuestion {
	id: string;
	question: string;
	/** Why this question matters for the implementation. */
	rationale?: string;
	/** A plausible default answer the user can accept as-is. */
	suggestion?: string;
}

export interface QAReport {
	status: "passed" | "failed" | "pending";
	issues: QAIssue[];
	timestamp: Date;
}

export interface QAIssue {
	id: string;
	severity: "critical" | "major" | "minor";
	description: string;
	file?: string;
	line?: number;
}

// Task Log Types - for persistent, phase-based logging
export type TaskLogPhase = "planning" | "coding" | "validation";
export type TaskLogPhaseStatus = "pending" | "active" | "completed" | "failed";
export type TaskLogEntryType =
	| "text"
	| "tool_start"
	| "tool_end"
	| "phase_start"
	| "phase_end"
	| "error"
	| "success"
	| "info"
	// The step went on with something missing (a placeholder file, a
	// fallback): neither an error nor a success.
	| "warning";

export interface TaskLogEntry {
	timestamp: string;
	type: TaskLogEntryType;
	content: string;
	phase: TaskLogPhase;
	tool_name?: string;
	tool_input?: string;
	subtask_id?: string;
	session?: number;
	// LLM attribution: which provider/model produced this entry. Lets the UI
	// group a phase's log by model so plans from different LLMs (e.g. after a
	// mid-phase switch) can be compared side by side.
	provider?: string; // e.g. "claude", "ollama", "copilot"
	model?: string; // exact model id, e.g. "claude-opus-4-8", "llama3.1:latest"
	// Fields for expandable detail view
	detail?: string; // Full content that can be expanded (e.g., file contents, command output)
	subphase?: string; // Subphase grouping (e.g., "PROJECT DISCOVERY", "CONTEXT GATHERING")
	collapsed?: boolean; // Whether to show collapsed by default in UI
}

export interface TaskPhaseLog {
	phase: TaskLogPhase;
	status: TaskLogPhaseStatus;
	started_at: string | null;
	completed_at: string | null;
	entries: TaskLogEntry[];
}

export interface TaskLogs {
	spec_id: string;
	created_at: string;
	updated_at: string;
	phases: {
		planning: TaskPhaseLog;
		coding: TaskPhaseLog;
		validation: TaskPhaseLog;
	};
}

// Streaming markers from Python (similar to InsightsStreamChunk)
export interface TaskLogStreamChunk {
	type:
		| "text"
		| "tool_start"
		| "tool_end"
		| "phase_start"
		| "phase_end"
		| "error";
	content?: string;
	phase?: TaskLogPhase;
	timestamp?: string;
	tool?: {
		name: string;
		input?: string;
		success?: boolean;
	};
	subtask_id?: string;
}

// Image attachment types for task creation
export interface ImageAttachment {
	id: string; // Unique identifier (UUID)
	filename: string; // Original filename
	mimeType: string; // e.g., 'image/png'
	size: number; // Size in bytes
	data?: string; // Base64 data (for transport)
	path?: string; // Relative path after storage
	thumbnail?: string; // Base64 thumbnail for preview
}

// Referenced file types for task creation (files/folders from project)
export interface ReferencedFile {
	id: string; // Unique identifier (UUID)
	path: string; // Relative path from project root
	name: string; // File or folder name
	isDirectory: boolean; // True if this is a directory
	addedAt: Date; // When the file was added as reference
}

// Draft state for task creation (auto-saved when dialog closes)
export interface TaskDraft {
	projectId: string;
	title: string;
	description: string;
	category: TaskCategory | "";
	priority: TaskPriority | "";
	complexity: TaskComplexity | "";
	impact: TaskImpact | "";
	profileId?: string; // Agent profile ID ('auto', 'complex', 'balanced', 'quick', 'custom')
	model: string;
	thinkingLevel: ThinkingLevel | "";
	// Auto profile - per-phase configuration
	phaseModels?: PhaseModelConfig;
	phaseThinking?: PhaseThinkingConfig;
	// The task's engine as chosen in the wizard (shared/utils/task-engine.ts).
	engine?: TaskEngine;
	images: ImageAttachment[];
	referencedFiles: ReferencedFile[];
	requireReviewBeforeCoding?: boolean;
	tddMode?: boolean;
	verifyLoop?: boolean;
	/** Where the long suites run (absent = the project's choice). */
	testPlacement?: TestPlacementMode;
	/** The automatic split as set in the wizard (absent = project defaults). */
	autoSplit?: { noSplit: boolean; maxLines: string };
	/** Part of the title of the one window a Windows app is verified in. */
	verifyWindow?: string;
	/** The steps a web front end's verification follows, one per line. */
	verifyScenario?: string;
	/** Context-window policy chosen in the wizard (absent = defaults). */
	contextPolicy?: ContextPolicy;
	mobileTargets?: MobilePlatform[];
	acceptanceCriteria?: string[];
	extraNote?: string;
	savedAt: Date;
}

/**
 * What the backend does when the agent session's context window fills up.
 *  - "compact": summarise the history and keep going in the same thread;
 *  - "clear": start a fresh thread seeded with the handoff summary;
 *  - "auto": the backend picks one of the two from context;
 *  - "off": nothing automatic (the manual buttons still work).
 */
export type ContextPolicyMode = "auto" | "compact" | "clear" | "off";

/**
 * Per-task context-window policy, persisted as `contextPolicy` in
 * `task_metadata.json`. The backend re-reads the file during the run, so an
 * edit takes effect live. Absent means DEFAULT_CONTEXT_POLICY
 * (shared/utils/context-policy.ts).
 */
export interface ContextPolicy {
	mode: ContextPolicyMode;
	/** Percentage of the window at which to act: 30..90, step 5. */
	thresholdPct: number;
	/** Prepare the handoff summary in the background before the threshold. */
	prepareHandoff: boolean;
}

// Task metadata from ideation or manual entry
export type TaskComplexity =
	| "trivial"
	| "small"
	| "medium"
	| "large"
	| "complex";
export type TaskImpact = "low" | "medium" | "high" | "critical";
export type TaskPriority = "low" | "medium" | "high" | "urgent";
// Re-export ThinkingLevel (defined in settings.ts) for convenience
export type { ThinkingLevel } from "./settings";
export type ModelType = "haiku" | "sonnet" | "opus";

/**
 * The Provider × LLM × Effort "formula" a user selected in the Formula Lab,
 * persisted on a task so the kanban card can show its cost/success badge.
 */
export interface AppliedFormula {
	provider: string;
	model: string;
	effort: string; // ThinkingLevel: none | low | medium | high | ultrathink
	expectedCostUsd: number;
	successProbability: number; // 0-1
	perTokenBilled: boolean;
	appliedAt: string; // ISO timestamp
}
export type TaskCategory =
	| "feature"
	| "bug_fix"
	| "refactoring"
	| "documentation"
	| "security"
	| "performance"
	| "ui_ux"
	| "infrastructure"
	| "testing";

/**
 * The kind of work a card asks for — decided without a model from the
 * category, the imported item's type or the words of the title
 * (`apps/backend/tasks/classify.py`), and overridable in the task detail.
 * Lot 0 of docs/architecture/kanban-task-types.md: today it is data; later
 * lots pick a workflow from it.
 */
export type TaskKind =
	| "feature"
	| "bug_fix"
	| "hotfix"
	| "investigation"
	| "run"
	| "refactoring"
	| "test"
	| "docs"
	| "spike"
	| "upgrade";

export const TASK_KINDS: readonly TaskKind[] = [
	"feature",
	"bug_fix",
	"hotfix",
	"investigation",
	"run",
	"refactoring",
	"test",
	"docs",
	"spike",
	"upgrade",
];

/** Who decided the kind. `user` is never overwritten by the backend. */
export type TaskKindSource =
	| "user"
	| "category"
	| "import"
	| "keywords"
	| "default";

/** The task-metadata stamp of a card an automation rule created. */
export interface AutomationOrigin {
	ruleId: string;
	ruleName: string;
	eventKey: string;
	url?: string;
	/** A card of a chain: its place (from 1) and the chain's length. */
	chainStep?: number;
	chainTotal?: number;
}

/** A task's place in an automatic split (`apps/backend/task_split/`). */
export interface TaskSplitGroup {
	/** On a part: the task it was cut from, its title, which part of how many. */
	parent?: string;
	title?: string;
	index?: number;
	total?: number;
	/** On a part: the phases it builds, as a short name. */
	name?: string;
	/** On the split task: its parts, and the ceiling the plan was measured against. */
	children?: string[];
	maxLines?: number;
	source?: "card" | "project" | "default";
	splitAt?: string;
}

/** The finished branch's real diff against the card's ceiling (`task_split/diff_check.py`). */
export interface TaskSplitCheck {
	/** Lines to review: code in full, tests and docs half, generated files nothing. */
	lines: number;
	files: number;
	maxLines: number;
	maxFiles: number;
	kind?: string;
	over: boolean;
	checkedAt?: string;
}

/**
 * Why a task was set aside (« Abandonnée » column), like Jira's resolution or
 * Linear's Canceled / Duplicate. `pr_closed` is written when the task's pull
 * request was closed without a merge.
 */
export const ABANDON_RESOLUTIONS = [
	"wont_do",
	"duplicate",
	"obsolete",
	"replaced",
	"pr_closed",
	"other",
] as const;
export type AbandonResolution = (typeof ABANDON_RESOLUTIONS)[number];

export interface TaskMetadata {
	// Origin tracking
	sourceType?:
		| "ideation"
		| "manual"
		| "imported"
		| "insights"
		| "roadmap"
		| "linear"
		| "github"
		| "gitlab"
		| "bitbucket"
		| "visual-canvas"
		| "tech-debt"
		| "flaky-tests"
		| "automation"
		| "generated"
		| "self-healing";
	/**
	 * The page whose generated code this card holds for review
	 * (`sourceType: "generated"`, main/generated-review/).
	 */
	generatedBy?: GeneratedReviewSource;
	/** The rule that created the card (shared/types/automations.ts). */
	automation?: AutomationOrigin;
	ideationType?: string; // e.g., 'code_improvements', 'security_hardening'
	ideaId?: string; // Reference to the original idea if converted
	featureId?: string; // Reference to roadmap feature if from roadmap
	linearIssueId?: string; // Reference to Linear issue if from Linear
	linearIdentifier?: string; // Linear issue identifier (e.g., 'ABC-123')
	linearUrl?: string; // Linear issue URL
	githubIssueNumber?: number; // Reference to GitHub issue number if from GitHub (single issue)
	githubIssueNumbers?: number[]; // Reference to multiple GitHub issues if from a batch
	githubUrl?: string; // GitHub issue URL
	githubBatchTheme?: string; // Theme/title of the GitHub issue batch
	gitlabIssueIid?: number; // Reference to GitLab issue IID if from GitLab
	gitlabUrl?: string; // GitLab issue URL
	bitbucketIssueId?: number; // Bitbucket Cloud issue id if from Bitbucket
	bitbucketUrl?: string; // Bitbucket issue URL
	azureDevOpsIdentifier?: string; // Azure DevOps work item identifier (e.g., '12345')
	azureDevOpsUrl?: string; // Azure DevOps work item URL
	azureDevOpsState?: string; // Azure DevOps work item state
	azureDevOpsType?: string; // Azure DevOps work item type (Bug, User Story, Task, etc.)

	// Jira Integration
	jiraIdentifier?: string; // Jira issue key (e.g., 'PROJ-123')
	jiraUrl?: string; // Jira issue URL
	jiraState?: string; // Jira issue state
	jiraType?: string; // Jira issue type (Bug, Story, Task, etc.)
	// What was written back to the issue (main/jira-write-back.ts), once each
	jiraPrLinked?: string; // the PR address linked from the issue
	jiraMovedOnPr?: string; // the Jira status id applied when the PR opened
	jiraMovedOnMerge?: string; // the Jira status id applied when the PR was merged
	/** Jira's status category (new, indeterminate, done), the same in every language. */
	jiraStateCategory?: "new" | "indeterminate" | "done";
	/** The issue's story points in Jira; a card's points when it has no smart estimate. */
	jiraStoryPoints?: number;
	/**
	 * Time logged on the Jira issue, in seconds: the team without AI, read by
	 * the time-range engine (`shared/utils/time-ranges.ts`).
	 */
	jiraTimeSpentSeconds?: number;
	/** The Jira sprint the issue is planned in (the active one, else the next). */
	jiraSprint?: { id: number; name: string; state: "active" | "future" | "closed" };
	/** The issue's parent in Jira: the epic of a story, the story of a sub-task. */
	jiraParent?: { key: string; summary: string; type: string };
	/** The issue's epic in Jira. */
	jiraEpic?: { key: string; summary: string };
	/** The issue's components in Jira. */
	jiraComponents?: string[];
	/** When the card last read its issue again (ISO date). */
	jiraRefreshedAt?: string;

	/**
	 * What linking the card to a ticket by hand added, per tracker
	 * (`shared/tracker-links.ts`): the ticket's identity stays in the fields
	 * above, this keeps its title, when it was linked and the comment written
	 * on the ticket.
	 */
	trackerLinks?: Partial<Record<TrackerKind, TrackerLinkRecord>>;

	// Tracker d'origine de l'import (pilote le post-traitement : strip HTML,
	// inlining des images en pièce jointe, etc.).
	importSource?: "azure-devops" | "jira";

	// Spec ID of the source task when this task was created via TASK_DUPLICATE.
	// Duplicates otherwise carry `sourceType: "manual"`, so this is the only
	// marker that lets the UI treat a clone like an import (e.g. propose the
	// Provider × LLM × Effort prerequisite before it runs).
	duplicatedFrom?: string;

	// Which smartphone platforms this task targets. Empty or absent means every
	// platform the project has — a card that names none on a mobile repo means
	// "the usual ones", not "none". Reaches the agents as
	// WORKPILOT_MOBILE_TARGETS, which narrows the platform rules the planner,
	// the coder and QA are given.
	mobileTargets?: MobilePlatform[];
	// Set on the setup tasks the form adds when a platform is checked on a
	// project with no phone app (install the framework, prepare a platform):
	// a second task targeting the same platform reuses them instead of
	// installing the framework twice (`renderer/lib/mobile-setup.ts`).
	mobileBootstrap?: MobileBootstrapMark;

	// Classification
	category?: TaskCategory;
	complexity?: TaskComplexity;
	impact?: TaskImpact;
	priority?: TaskPriority;
	// The kind of work (see TaskKind). Written by the spec pipeline, or by the
	// user from the task detail (kindSource "user"), which the backend keeps.
	kind?: TaskKind;
	kindConfidence?: number; // 0-1; below 0.6 the kind is a proposal
	kindSource?: TaskKindSource;

	// Context
	rationale?: string; // Why this task matters
	problemSolved?: string; // What problem this addresses
	targetAudience?: string; // Who benefits

	// Technical details
	affectedFiles?: string[]; // Files likely to be modified
	dependencies?: string[]; // Other features/tasks this depends on (free text)
	/**
	 * Spec ids (= task ids, see project-store `id: dir.name`) of the tasks that
	 * must reach `done` before the queue may promote this one. Distinct from
	 * `dependencies` above, which stays the free-text list written by ideation
	 * and roadmap conversion and never gated anything.
	 *
	 * An id with no matching task on the board does NOT block: deleting a task
	 * would otherwise deadlock every ticket that referenced it.
	 */
	blockedBy?: string[];
	acceptanceCriteria?: string[]; // What defines "done"
	/**
	 * Set when the user emptied the criteria list while the description states
	 * some: without it the section would read them back from the description on
	 * the next render, and "delete them all" would silently undo itself. `[]`
	 * alone cannot say it — roadmap and tracker imports write `[]` by default.
	 */
	ignoreDescriptionCriteria?: boolean;
	extraNote?: string; // Free-form note added on the Kanban card; injected
	// into requirements.json as additional_context for every pipeline phase.

	// Effort estimation
	estimatedEffort?: TaskComplexity;

	/**
	 * Last Smart Estimation run for this task: a 1-13 complexity score with the
	 * confidence and risk factors behind it. Informational — the queue orders
	 * by `priority` alone, because a complexity score is not an urgency score.
	 * Carries no duration: time ranges are derived from the points and the
	 * project's history (`shared/utils/time-ranges.ts`).
	 */
	smartEstimate?: TaskSmartEstimate;

	/**
	 * Time a person declared once the task was done, in a bracket and without
	 * any author (opt-in per project): `shared/types/time-ranges.ts`.
	 */
	declaredTime?: import("./time-ranges").DeclaredTaskTime;

	// Type-specific metadata (from different idea types)
	securitySeverity?: "low" | "medium" | "high" | "critical";
	performanceCategory?: string;
	uiuxCategory?: string;
	codeQualitySeverity?: "suggestion" | "minor" | "major" | "critical";

	// Image attachments (screenshots, mockups, diagrams)
	attachedImages?: ImageAttachment[];

	// Referenced files (files/folders from project for context)
	referencedFiles?: ReferencedFile[];

	// Review settings
	requireReviewBeforeCoding?: boolean; // Require human review of spec/plan before coding starts

	// TDD override (per-task). When set, overrides project.settings.tddMode:
	// true -> force strict TDD, false -> force disabled, undefined -> inherit project default.
	tddMode?: boolean;

	// Verification loop override (per-task). false -> skip the `verify` phase,
	// true -> force it, undefined -> inherit the project default. Injected as
	// WORKPILOT_VERIFY_LOOP at spawn time.
	verifyLoop?: boolean;

	// Captures for the pull request (per-task). "always" / "never" override the
	// project's CAPTURES_MODE, absent follows it. Injected as WORKPILOT_CAPTURES.
	captures?: TaskCapturesChoice;

	// The one window a Windows app (WPF, WinForms, WinUI) is verified in: part
	// of its title. Read by the backend from task_metadata.json; absent = the
	// launched app's main window.
	verifyWindow?: string;

	// The steps that prove the change on a web front end, one per line, in
	// plain language. Read by `verify/scenario.py`: the verifier follows them
	// in Playwright, captures each and keeps a trace. Absent = its own clicks.
	verifyScenario?: string;

	// Context-window management (compact / clear at a threshold). Read live by
	// the backend; absent = defaults (auto, 50%, handoff prepared in parallel).
	contextPolicy?: ContextPolicy;

	// Agent configuration (from agent profile or manual selection)
	provider?: string; // Active LLM provider (e.g. 'anthropic', 'openai', 'google', 'ollama', ...)
	model?: string; // Model ID to use (supports multi-provider) - used when not auto profile
	thinkingLevel?: ThinkingLevel; // Thinking budget level (none, low, medium, high, ultrathink)
	// Auto profile - per-phase model configuration
	isAutoProfile?: boolean; // True when using Auto (Optimized) profile
	phaseModels?: PhaseModelConfig; // Per-phase model configuration
	phaseThinking?: PhaseThinkingConfig; // Per-phase thinking configuration
	phaseProviders?: PhaseProviderConfig; // Per-phase LLM provider configuration
	// The task owns its engine (see shared/utils/task-engine.ts): the fields
	// above were chosen for this task, and nothing global — the default
	// provider in Settings — replaces them at start, resume or QA.
	engineLocked?: boolean;

	// Formula Lab — the Provider × LLM × Effort "formula" the user picked for
	// this ticket before development. Drives the compact kanban badge and seeds
	// the per-phase provider/model/thinking config above.
	appliedFormula?: AppliedFormula;

	// Git/Worktree configuration
	/**
	 * Where this card's long suites run, over the project's `testPlacement`
	 * (read by the backend from task_metadata.json). Absent: the project's.
	 */
	testPlacement?: TestPlacementMode;
	/**
	 * This task's code mode per phase, over Settings' (read by the backend from
	 * task_metadata.json, `code_mode/settings.py`). A phase left out follows Settings.
	 */
	phaseCodeMode?: import("../utils/code-mode").PhaseCodeMode;
	/**
	 * The AI account this card runs on, per provider (`ai-account-pins.ts`):
	 * it wins over the project's pin and the provider's default account.
	 */
	aiAccounts?: import("./ai-accounts").AiAccountPins;
	baseBranch?: string; // Override base branch for this task's worktree
	prUrl?: string; // GitHub PR URL if task has been submitted as a PR
	/**
	 * Set on a best-of-N variant: the task it is a build of. A variant is kept
	 * off the board; its card is the parent's (best-of-n-handlers.ts).
	 */
	bestOfN?: { parent: string; index: number };
	visualProof?: VisualProofRun; // Latest automated emulator/screenshots proof for the PR
	/** The last pipeline the CI/CD settings started for this task's PR (opened or merged). */
	cicdRun?: CicdAutoRun;
	useWorktree?: boolean; // If false, use direct mode (no worktree isolation) - default is true for safety
	useLocalBranch?: boolean; // If true, use the local branch directly instead of preferring origin/branch (preserves gitignored files)
	/**
	 * Stacked on another task (F6, `shared/utils/task-stack.ts`): the parent's
	 * spec id, its commit when this task was last put on it, and the branch
	 * the stack ends on.
	 */
	stackParent?: string;
	stackParentSha?: string;
	stackTrunk?: string;
	/**
	 * Automatic split (`apps/backend/task_split/`): on a part, the group it
	 * belongs to; on the task that was split, the parts it became.
	 */
	splitGroup?: TaskSplitGroup;
	/** Keep this task whole, however big its plan. */
	noSplit?: boolean;
	/** Changed lines per pull request for this task; the project's when absent. */
	splitMaxLines?: number;
	/** The real diff once the build finished, against the ceiling. */
	splitCheck?: TaskSplitCheck;
	/** When this part's PR was seen merged (`split-merge-watch.ts`). */
	prMergedAt?: string;

	// Pause/Resume state (from implementation_plan.json)
	paused?: {
		enabled: boolean;
		paused_at: string | null;
		/**
		 * Where the build stopped: "spec" | "planning" | "coding" | "qa_review"
		 * | "qa_fixing". Recorded so the UI can say what a resume will pick back
		 * up, instead of assuming coding — which is all the pause could do when
		 * its flag lived inside the implementation plan.
		 */
		paused_phase?: string | null;
		paused_subtask_id: string | null;
		provider?: string | null;
		model?: string | null;
		/**
		 * Why the build is paused. Absent for the Pause button; "app_shutdown"
		 * when WorkPilot was closed (or, with `crashed`, stopped) while it ran —
		 * the next launch offers to resume it (interrupted-prompt.ts) and the
		 * card reads « Interrompue » meanwhile. "budget" / "budget_stall" when the
		 * backend paused it for its cost budget (`cost_budget`), with `budget`.
		 * "tool_loop" when the circuit breaker stopped an agent repeating the
		 * same call (`agents/tool_breaker.py`), with `breaker`. "kill_switch"
		 * when the person stopped every agent at once, "voice_stop" when they
		 * said « stop » to the voice assistant (after the current step).
		 * "anomaly" / "sandbox" when the session watch stopped an agent
		 * (`agents/safety_watch.py`), with `anomaly` / `sandbox`.
		 * "policy_hours" / "policy_budget" / "policy_invalid" when
		 * workpilot.policy.yaml said agents must stop (`agents/policy_watch.py`),
		 * with `policy`.
		 */
		reason?: string | null;
		/** With "app_shutdown": the app crashed rather than closed (settled at the next launch). */
		crashed?: boolean;
		/** « Plus tard » on the launch dialog: not offered again (interrupted-prompt.ts). */
		deferred_at?: string | null;
		budget?: BudgetPauseDetail;
		breaker?: BreakerPauseDetail;
		anomaly?: AnomalyPauseDetail;
		sandbox?: SandboxPauseDetail;
		policy?: PolicyPauseDetail;
	};

	// Abandon status — the task was set aside (e.g. the product owner no longer
	// wants it developed). Reversible via "Reprendre" (clears `abandoned`). The
	// task keeps its column/status but is greyed + badged in the Kanban and can
	// be hidden via a board filter. Distinct from delete (permanent) and archive.
	abandoned?: boolean; // True while the task is abandoned
	abandonedAt?: string; // ISO date when the task was abandoned
	abandonedReason?: string; // Optional free-text reason (e.g. "PO deprioritized")
	/** Why it was set aside, as a closed list (Jira's resolution). Absent on older tasks. */
	abandonedResolution?: AbandonResolution;
	/** The task this one duplicates or is replaced by (`duplicate`, `replaced`). */
	abandonedLink?: string;
	/** When the watch set it aside because its PR was closed without a merge (`merged-watch.ts`). */
	prClosedAt?: string;

	// « Bloquée » (Jira's flag): an impediment a person raised, with why.
	flagged?: boolean;
	flaggedReason?: string;
	flaggedAt?: string;
	/** The sub-project the card belongs to (Kanban lanes, `renderer/lib/kanban-lanes.ts`). */
	area?: string;
	/** The sprint the card is planned in (`shared/types/sprint.ts`). */
	sprintId?: string;
	/** The closed sprint that carried this unfinished card into `sprintId`; a person moving it clears it. */
	carriedFrom?: string;
	/** Labels a person put on the card (`shared/utils/task-labels.ts`). */
	labels?: string[];

	// Archive status
	archivedAt?: string; // ISO date when task was archived
	archivedInVersion?: string; // Version in which task was archived (from changelog)
}

export interface Task {
	id: string;
	specId: string;
	projectId: string;
	title: string;
	description: string;
	status: TaskStatus;
	reviewReason?: ReviewReason; // Why task needs human review (only set when status is 'human_review')
	/**
	 * What actually went wrong, when the task landed in review because it
	 * failed. `reviewReason: "errors"` says a failure happened; this says which
	 * one — the phase that gave up and the message it reported. Without it the
	 * board shows a red badge and the explanation stays in a log file, which is
	 * the state the user has to open a terminal to get out of.
	 */
	errorMessage?: string;
	/**
	 * The verification loop's verdict (`apps/backend/verify/`), persisted in
	 * the plan so the card can show it without a request per card.
	 */
	verification?: TaskVerificationSummary;
	/** The goal gate's last verdict (`apps/backend/goal/`), from the plan. */
	goal?: TaskGoalSummary;
	/** The second engine's verdict (`apps/backend/cross_review/`), from the plan. */
	crossReview?: TaskCrossReviewSummary;
	/** The approval tier of the green PR (`apps/backend/pr_followup/approval.py`). */
	approval?: TaskApprovalSummary;
	/** Where the backend decided the full suite runs (`test_placement.json`). */
	suitePlacement?: SuitePlacement;
	/** The full suite sent to the forge's CI from the pushed branch (`plan.ciSuite`). */
	ciSuite?: CiSuiteRecord;
	/** The QA reviewer's last sign-off and the QA session it came from. */
	qaSignoff?: TaskQaSignoff;
	subtasks: Subtask[];
	qaReport?: QAReport;
	logs: string[];
	metadata?: TaskMetadata; // Rich metadata from ideation or manual entry
	executionProgress?: ExecutionProgress; // Real-time execution progress
	releasedInVersion?: string; // Version in which this task was released
	stagedInMainProject?: boolean; // True if changes were staged to main project (worktree merged with --no-commit)
	stagedAt?: string; // ISO timestamp when changes were staged
	location?: "main" | "worktree"; // Where task was loaded from (main project or worktree)
	specsPath?: string; // Full path to specs directory for this task
	prUrl?: string; // URL of the PR created automatically when task is completed
	/**
	 * Every status the task went through, oldest first
	 * (`<spec>/status_history.json`, `main/task-status-history.ts`). Read by
	 * the board's reports (cycle time, flow); bounded, never a person's name.
	 */
	statusHistory?: TaskStatusTransition[];
	/**
	 * Who created and who launched the task, and what its agents spent
	 * (`main/task-run-facts.ts`). The board shows them once the task is done;
	 * a missing part is unknown, never zero.
	 */
	runFacts?: TaskRunFacts;
	/**
	 * The captures prepared for its pull request (`main/task-captures/`):
	 * absent when the task has none. Read by the card's badge and preview.
	 */
	captures?: TaskCapturesSummary;
	createdAt: Date;
	updatedAt: Date;
}

/** Who did something to a task: a person by their display name, or an automation. */
export interface TaskPerson {
	kind: "person" | "automation";
	/** The person's name (local git identity, or a server account's display name). */
	name?: string;
	/** ISO 8601 date, for a launch. */
	at?: string;
}

/**
 * What every agent session of a task used, added up across providers
 * (`core/usage_tracker.py` on this computer, `usage_records` on a server).
 */
export interface TaskUsageTotals {
	inputTokens: number;
	outputTokens: number;
	cacheReadTokens: number;
	cacheWriteTokens: number;
	/** US dollars: the provider's price, or the catalog's; 0 when nobody priced it. */
	costUsd: number;
	sessions: number;
	/** Sessions whose provider reported no count, counted from the text instead. */
	estimatedSessions: number;
	/** The models used, most used first (a handful at most). */
	models: string[];
}

export interface TaskRunFacts {
	createdBy?: TaskPerson;
	/** The person who launched its last run. */
	startedBy?: TaskPerson;
	/** Absent when no session reported anything: the cost is unknown. */
	usage?: TaskUsageTotals;
}

/** Who moved a task: its agents, a person, or the app on its own (a watcher). */
export type TaskStatusActor = "agent" | "user" | "system";

/** One status change of a task, as `status_history.json` keeps it. */
export interface TaskStatusTransition {
	/** The status it left; null for its creation or a history begun mid-way. */
	from: TaskStatus | null;
	to: TaskStatus;
	/** The review reason that came with `to`, when it has one. */
	reason?: ReviewReason;
	/** ISO 8601 date of the change. */
	at: string;
	actor: TaskStatusActor;
	/**
	 * Server mode only: the account that made the change, or that started the
	 * run whose agent made it. An opaque id, never a name or an e-mail.
	 */
	accountId?: string;
}

/**
 * What a second engine said about the finished task (`cross_review/`).
 * `disagree` names at least one blocking problem and holds the pull request
 * back; `inconclusive` is everything unclear and never reads as `agree`.
 */
/**
 * The approval tier of the task's green pull request
 * (`pr_followup/approval.py::plan_summary`): read from the plan, never trusted
 * as typed (the badge shows only a known tier).
 */
export interface TaskApprovalSummary {
	tier?: string;
	action?: string;
	mode?: string;
	merged?: boolean;
	mergeError?: string;
	reasons?: { code: string; tier: string }[];
	error?: string;
	at?: string;
}

export interface TaskCrossReviewSummary {
	verdict: "agree" | "disagree" | "inconclusive";
	provider: string;
	model: string;
	blockers: number;
	summary?: string;
	at?: string;
}

/**
 * The QA reviewer's last sign-off (`qa_signoff` in the plan). `session` is the
 * QA session that wrote it, counted from 1: an approval on session 1 passed QA
 * on its first try.
 */
export interface TaskQaSignoff {
	status: "approved" | "rejected";
	session: number;
}

/** What the card needs to know about the task's last verification. */
export interface TaskVerificationSummary {
	status: "pass" | "fail" | "unknown" | "not-applicable" | "disabled" | "running";
	score?: number | null;
	reason?: string;
	at?: number | null;
}

// Implementation Plan (from auto-claude)
export interface ImplementationPlan {
	feature?: string; // Some plans use 'feature', some use 'title'
	title?: string; // Alternative to 'feature' for task name
	workflow_type: string;
	services_involved?: string[];
	phases: Phase[];
	final_acceptance: string[];
	created_at: string;
	updated_at: string;
	spec_file: string;
	// Added for UI status persistence
	status?: TaskStatus;
	planStatus?: string;
	reviewReason?: ReviewReason;
	/** Failure detail persisted alongside the status that needs explaining. */
	errorMessage?: string;
	/** Written by the verification loop (`verify/record.py::persist_plan_summary`). */
	verification?: TaskVerificationSummary;
	/** Written by the goal gate (`goal/gate.py::record_verdict`). */
	goal?: TaskGoalSummary;
	/** Written by the cross review (`cross_review/review.py::write_verdict`). */
	crossReview?: TaskCrossReviewSummary;
	/** Written by the PR follow-through (`pr_followup/approval.py`). */
	approval?: TaskApprovalSummary;
	/** Written by the QA reviewer (`qa/reviewer.py`); read, never trusted as typed. */
	qa_signoff?: { status?: unknown; qa_session?: unknown };
	xstateState?: string; // Persisted XState machine state for restoration (e.g., 'planning', 'coding')
	lastEvent?: {
		eventId: string;
		sequence: number;
		type: string;
		timestamp: string;
	};
	recoveryNote?: string;
	description?: string;
	// Pause/Resume state, LEGACY. The live store is `pause_state.json` (see
	// AUTO_BUILD_PATHS.PAUSE_STATE and foundation/pause_state.py): it lives beside the
	// spec, which exists from the moment the task does, so a pause also works
	// during spec creation and planning — the phases where this file does not
	// exist yet. This block is still read so a task paused before the move does
	// not silently un-pause on upgrade; nothing writes it any more.
	paused?: {
		enabled: boolean;
		paused_at: string | null;
		/**
		 * Where the build stopped: "spec" | "planning" | "coding" | "qa_review"
		 * | "qa_fixing". Recorded so the UI can say what a resume will pick back
		 * up, instead of assuming coding — which is all the pause could do when
		 * its flag lived inside the implementation plan.
		 */
		paused_phase?: string | null;
		paused_subtask_id: string | null;
		provider?: string | null;
		model?: string | null;
		/**
		 * Why the build is paused. Absent for the Pause button; "app_shutdown"
		 * when WorkPilot was closed (or, with `crashed`, stopped) while it ran —
		 * the next launch offers to resume it (interrupted-prompt.ts) and the
		 * card reads « Interrompue » meanwhile. "budget" / "budget_stall" when the
		 * backend paused it for its cost budget (`cost_budget`), with `budget`.
		 * "tool_loop" when the circuit breaker stopped an agent repeating the
		 * same call (`agents/tool_breaker.py`), with `breaker`. "kill_switch"
		 * when the person stopped every agent at once, "voice_stop" when they
		 * said « stop » to the voice assistant (after the current step).
		 * "anomaly" / "sandbox" when the session watch stopped an agent
		 * (`agents/safety_watch.py`), with `anomaly` / `sandbox`.
		 * "policy_hours" / "policy_budget" / "policy_invalid" when
		 * workpilot.policy.yaml said agents must stop (`agents/policy_watch.py`),
		 * with `policy`.
		 */
		reason?: string | null;
		budget?: BudgetPauseDetail;
		breaker?: BreakerPauseDetail;
		anomaly?: AnomalyPauseDetail;
		sandbox?: SandboxPauseDetail;
		policy?: PolicyPauseDetail;
	};
}

export interface Phase {
	phase: number;
	name: string;
	type: string;
	subtasks: PlanSubtask[];
	depends_on?: number[];
}

export interface PlanSubtask {
	id: string;
	description: string;
	status: SubtaskStatus;
	/**
	 * Files impacted by this subtask. `files_changed` is the actual git diff
	 * recorded once the subtask completes (ground truth); the planner emits the
	 * `files_to_modify` / `files_to_create` predictions before coding; `files`
	 * is a legacy fallback. Use `extractSubtaskFiles()` to read a normalized
	 * flat list that prefers the ground truth.
	 */
	files?: string[];
	files_changed?: string[];
	files_to_modify?: string[];
	files_to_create?: string[];
	/** Backend-emitted reason a subtask was marked "blocked". */
	blocked_reason?: string;
	/** Reason written by agents told by an older prompt. */
	_blocked_reason?: string;
	/** Why it is blocked (`BLOCKED_KINDS`, shared/utils/subtask-unblock.ts). */
	blocked_kind?: string;
	/** The person's reply from the subtask panel, read by the coder. */
	human_reply?: string;
	/** The person marked it done or not needed (`complete` / `skip`). */
	human_resolution?: { action: string; at: string; reason?: string };
	verification?: {
		type: string;
		run?: string;
		scenario?: string;
	};
	/** Provenance marker (see {@link Subtask.origin}). */
	origin?: "change_request";
	/** ISO timestamp recorded when a change-request subtask was created. */
	requested_at?: string;
}

// Workspace management types (for human review)
export interface WorktreeStatus {
	exists: boolean;
	worktreePath?: string;
	branch?: string;
	baseBranch?: string;
	currentProjectBranch?: string; // User's current checked-out branch in main project (merge target)
	commitCount?: number;
	filesChanged?: number;
	additions?: number;
	deletions?: number;
}

export interface WorktreeDiff {
	files: WorktreeDiffFile[];
	summary: string;
	/** Agent Trace (F3): who wrote the task's added lines, when recorded. */
	attribution?: WorktreeDiffAttribution;
}

export interface WorktreeDiffAttribution {
	added: number;
	ai: number;
	human: number;
	unknown: number;
	/** Lines per `provider/model`. */
	models: Record<string, number>;
}

export interface WorktreeDiffFile {
	path: string;
	status: "added" | "modified" | "deleted" | "renamed";
	additions: number;
	deletions: number;
	patch?: string; // Git patch/diff content for the file
	/** Agent Trace (F3): of the file's added lines, the agent's and the person's. */
	attribution?: { added: number; ai: number; human: number; unknown: number };
}

// ============================================
// CI/CD pipeline loop (provider-agnostic)
// ============================================

/** Supported CI/CD providers for the « Build rouge » loop. */
export type PipelineProviderId =
	| "azure-devops"
	| "github-actions"
	| "gitlab-ci"
	| "bitbucket-pipelines"
	| "jenkins";

/** Normalized state of the latest pipeline run on a task's branch. */
export type PipelineRunState =
	| "none" // No build found for the branch (or pipeline not configured)
	| "queued"
	| "running"
	| "succeeded"
	| "partiallySucceeded"
	| "failed"
	| "canceled";

/**
 * Latest CI pipeline run observed for a task's worktree branch
 * (`workpilot/{specId}`), whatever the provider (Azure DevOps, GitHub
 * Actions, GitLab CI, Jenkins). Pushed from the main-process polling service
 * to the renderer so the kanban card can display a live pipeline badge, and
 * used to drive the « Build rouge » column + automatic repair loop.
 */
export interface TaskPipelineStatus {
	taskId: string;
	projectId: string;
	state: PipelineRunState;
	/** CI provider that produced this run. */
	provider?: PipelineProviderId;
	/** Human-readable provider name ("GitHub Actions", "Jenkins"…). */
	providerLabel?: string;
	buildId?: number | string;
	buildNumber?: string;
	definitionName?: string;
	branch?: string;
	/** Web URL of the run on the CI provider (clickable from the kanban card). */
	webUrl?: string;
	queueTime?: string;
	finishTime?: string;
	checkedAt: string;
	/** True while an automatic repair run for this red build is in flight. */
	autoFixInProgress?: boolean;
}

// ============================================
// Plan-time worktree conflict detection
// ============================================

/**
 * A task whose planned/modified files overlap with the inspected task.
 * Computed at planning time (plan review) so parallel tasks touching the
 * same files raise an alert BEFORE coding starts, instead of surfacing as
 * a merge conflict at the end.
 */
export interface PlanConflictTask {
	taskId: string;
	taskTitle: string;
	taskStatus: TaskStatus;
	/** Files shared between the two task plans (normalized, deduplicated). */
	files: string[];
}

export interface PlanConflictReport {
	/** Task the report was computed for. */
	taskId: string;
	/** Other active tasks sharing at least one file with this task's plan. */
	conflictingTasks: PlanConflictTask[];
	/** Total number of distinct overlapping files across all conflicting tasks. */
	totalConflictingFiles: number;
	checkedAt: string;
}

// Conflict severity levels from merge system
export type ConflictSeverity = "none" | "low" | "medium" | "high" | "critical";

// Type of conflict
export type ConflictType = "semantic" | "git";

// Information about a detected conflict
export interface MergeConflict {
	file: string;
	location: string;
	tasks: string[];
	severity: ConflictSeverity;
	canAutoMerge: boolean;
	strategy?: string;
	reason: string;
	type?: ConflictType; // 'semantic' = parallel task conflict, 'git' = branch divergence
}

// Path-mapped file that needs AI merge due to rename
export interface PathMappedAIMerge {
	oldPath: string;
	newPath: string;
	reason: string;
}

// Conflict scenario types for better UX messaging
// - 'already_merged': Task changes already identical in target branch
// - 'superseded': Target has newer version of same feature
// - 'diverged': Standard diverged branches (AI can resolve)
// - 'normal_conflict': Actual conflicting changes
export type ConflictScenario =
	| "already_merged"
	| "superseded"
	| "diverged"
	| "normal_conflict";

// Git-level conflict information (branch divergence)
export interface GitConflictInfo {
	hasConflicts: boolean;
	conflictingFiles: string[];
	needsRebase: boolean;
	commitsBehind: number;
	baseBranch: string;
	specBranch: string;
	// Files that need AI merge due to path mappings (file renames)
	pathMappedAIMerges?: PathMappedAIMerge[];
	// Total number of file renames detected
	totalRenames?: number;
	// Conflict scenario for better UX messaging
	scenario?: ConflictScenario;
	// Files that are already merged (identical in both branches)
	alreadyMergedFiles?: string[];
	// Human-readable message about the scenario
	scenarioMessage?: string;
}

// Summary statistics from merge preview/execution
export interface MergeStats {
	totalFiles: number;
	conflictFiles: number;
	totalConflicts: number;
	autoMergeable: number;
	aiResolved?: number;
	humanRequired?: number;
	hasGitConflicts?: boolean; // True if there are git-level conflicts requiring rebase
	// Count of files needing AI merge due to path mappings (file renames)
	pathMappedAIMergeCount?: number;
}

// Merge progress tracking (for progress bar during merge operations)
export type MergeStage =
	| "analyzing"
	| "detecting_conflicts"
	| "resolving"
	| "validating"
	| "complete"
	| "error";

export interface MergeProgress {
	stage: MergeStage;
	percent: number;
	message: string;
	details?: {
		conflicts_found?: number;
		conflicts_resolved?: number;
		current_file?: string;
	};
}

// Merge log entry (for conflict resolution logging)
export type MergeLogEntryType = "info" | "success" | "warning" | "error";

export interface MergeLogEntry {
	timestamp: string;
	type: MergeLogEntryType;
	message: string;
	details?: string;
}

export interface WorktreeMergeResult {
	success: boolean;
	message: string;
	merged?: boolean;
	conflictFiles?: string[];
	staged?: boolean;
	alreadyStaged?: boolean;
	projectPath?: string;
	// AI-generated commit message suggestion (for stage-only mode)
	suggestedCommitMessage?: string;
	// New conflict info from smart merge
	conflicts?: MergeConflict[];
	stats?: MergeStats;
	gitConflicts?: GitConflictInfo; // Git-level conflict info
	// Preview mode results
	preview?: {
		files: string[];
		conflicts: MergeConflict[];
		summary: MergeStats;
		gitConflicts?: GitConflictInfo;
		// Uncommitted changes in the main project that could block merge
		uncommittedChanges?: {
			hasChanges: boolean;
			files: string[];
			count: number;
		} | null;
	};
}

export interface WorktreeDiscardResult {
	success: boolean;
	message: string;
}

export interface WorktreeSyncResult {
	success: boolean;
	message: string;
	hasConflicts?: boolean;
	conflictFiles?: string[];
}

/**
 * Options for creating a PR from a worktree
 */
export interface WorktreeCreatePROptions {
	targetBranch?: string;
	title?: string;
	draft?: boolean;
	/**
	 * If provided, used verbatim as the PR body (no AI generation, no impact
	 * block auto-injection). Caller is responsible for the full content,
	 * including any impact block at the end. Used by the review modal after
	 * the user has edited the auto-filled values.
	 */
	customBody?: string;
	/**
	 * Run automated app emulation and screenshot proof after the PR is created.
	 * Defaults to true.
	 */
	runVisualProof?: boolean;
	/** Attach the scenario walkthrough (GIF) to the visual proof; off unless ticked. */
	includeWalkthrough?: boolean;
	/**
	 * Create the PR although the cross review disagrees with this code. Set
	 * only by the person's "create anyway" in the PR dialog.
	 */
	allowCrossReviewDisagreement?: boolean;
}

/**
 * Result of creating a PR from a worktree
 */
export interface WorktreeCreatePRResult {
	success: boolean;
	prUrl?: string;
	error?: string;
	message?: string; // Human-readable message for both success and error cases
	alreadyExists?: boolean;
	visualProof?: VisualProofRun;
	/** Held back because the cross review disagrees with this code. */
	crossReviewBlocked?: boolean;
}

export type VisualProofStatus = "pending" | "passed" | "failed" | "skipped";

export type VisualProofTargetKind = "web" | "desktop" | "remote";

export type VisualProofProviderId =
	| "local-web"
	| "local-iis-express"
	| "local-windows-desktop"
	| "docker"
	| "wsl"
	| "hyper-v"
	| "remote-runner";

export interface VisualProofScreenshot {
	label: string;
	relativePath: string;
	absolutePath: string;
	url?: string;
	width: number;
	height: number;
	capturedAt: string;
}

/** One endpoint call performed during the API smoke proof. */
export interface ApiSmokeEndpointResult {
	method: string;
	path: string;
	/** HTTP status, absent when the request itself failed (network/timeout). */
	status?: number;
	ok: boolean;
	durationMs: number;
	error?: string;
}

/**
 * Result of the API smoke proof: when the emulated app exposes an
 * OpenAPI/Swagger document, parameterless GET endpoints are called and the
 * outcome is recorded alongside the visual screenshots.
 */
export interface VisualProofApiSmoke {
	specUrl: string;
	swaggerUiUrl?: string;
	attempted: number;
	passed: number;
	failed: number;
	results: ApiSmokeEndpointResult[];
	/** Markdown report file, relative to the artifact dir. */
	reportFileName: string;
}

/**
 * A pipeline started on its own after an agent opened the task's pull request,
 * or after that pull request was merged (CI/CD Triggers with "auto-trigger" on,
 * and "on pull request" or "on merge").
 */
export interface CicdAutoRun {
	/** The run's id in `.workpilot/cicd_runs.json`. */
	id: string;
	provider: string;
	/** What started it: the PR being opened, or the PR being merged. */
	event: "pr" | "merge";
	status: "triggered" | "failed";
	triggeredAt: string;
	error?: string;
	/** The pipeline's page, when the provider gives one (GitLab, Azure DevOps). */
	webUrl?: string;
}

export interface VisualProofRun {
	id: string;
	status: VisualProofStatus;
	taskId: string;
	specId: string;
	/**
	 * URL of the PR the captures are published to. Optional: a run can be
	 * performed before any PR exists (captures are stored + displayed locally),
	 * then linked/published later once a PR is detected on the branch.
	 */
	prUrl?: string;
	framework?: string;
	provider?: VisualProofProviderId;
	targetKind?: VisualProofTargetKind;
	isolated?: boolean;
	providerDetails?: string;
	appUrl?: string;
	artifactDir?: string;
	commentUrl?: string;
	commitSha?: string;
	/**
	 * Why the captures could not be pushed to the task branch, when that step
	 * failed. Distinct from `error`: the run itself succeeded and the images are
	 * on disk — only their publication to the PR is missing, so the tab shows
	 * them with a warning rather than a failure.
	 */
	publishError?: string;
	screenshots: VisualProofScreenshot[];
	/** The card scenario's GIF (`visual-proof-walkthrough.ts`), when the person attached it. */
	walkthrough?: VisualProofScreenshot;
	/** API smoke proof, present when an OpenAPI document was discovered. */
	apiSmoke?: VisualProofApiSmoke;
	error?: string;
	startedAt: string;
	completedAt?: string;
}

export interface VisualProofRunOptions {
	taskId: string;
	projectPath: string;
	specId: string;
	/**
	 * Target PR URL. Optional: when omitted the run still captures, stores and
	 * displays screenshots locally; GitHub blob URLs and the PR comment are only
	 * attached once a PR URL is known (either passed here or synced in later).
	 */
	prUrl?: string;
	worktreePath?: string;
	autoBuildPath?: string;
	provider?: VisualProofProviderId | "auto";
	/**
	 * Attach the verification's scenario walkthrough (a GIF) to the proof.
	 * Only the person's tick in the PR dialog sets it: the GIF films the app
	 * with its data, and every reader of the repository will see it.
	 */
	includeWalkthrough?: boolean;
	/**
	 * The task has captures for its PR (`main/task-captures/`): the run stays
	 * on this computer, nothing committed on the task's branch, no PR comment.
	 */
	keepOnTask?: boolean;
}

/**
 * A single navigation/interaction step performed before capturing a screenshot.
 *
 * Web fields drive a headless BrowserWindow (route navigation + DOM actions),
 * desktop fields drive Windows UI Automation (invoke controls / set text by name)
 * on the running heavy client. Fields not relevant to the active target are
 * simply ignored, so the same plan shape works for both worlds.
 */
export interface VisualProofNavigationStep {
	/** Label used for the screenshot taken after this step. */
	label?: string;
	/** Web: route (relative to the app origin) or absolute URL to open. */
	path?: string;
	/** Web: CSS selector to wait for before continuing. */
	waitForSelector?: string;
	/** Web: CSS selector to click. */
	click?: string;
	/** Web: fill a form control. */
	fill?: { selector: string; value: string };
	/** Desktop: name of the UI Automation element to invoke (menu item/button). */
	invoke?: string;
	/** Desktop: set text into an edit control identified by name. */
	setText?: { name: string; value: string };
	/** Milliseconds to wait after the step so the UI can settle. */
	delayMs?: number;
	/** Capture a screenshot after this step (default true). */
	capture?: boolean;
}

/**
 * Navigation plan describing how to reach the implemented feature before taking
 * visual proof screenshots. Steps can be split per target or shared by both.
 */
export interface VisualProofNavigationPlan {
	web?: VisualProofNavigationStep[];
	desktop?: VisualProofNavigationStep[];
}

/**
 * Result of a preview impact analysis (no PR creation, no push).
 */
export interface WorktreeAnalyzeImpactResult {
	success: boolean;
	/** Full PR body markdown including the impact block at the end. */
	body?: string;
	/** Rating "1".."5" or "N/A" on failure. */
	rating?: string;
	/** French free-text feature list, or "Non evalue" on failure. */
	features?: string;
	error?: string;
}

/**
 * Pull Request file data structure
 */
export interface PRFileData {
	filename: string;
	status: "added" | "removed" | "modified" | "renamed";
	additions: number;
	deletions: number;
	changes: number;
	patch?: string;
	previous_filename?: string;
}

/**
 * Pull Request data structure with files
 */
export interface PRData {
	number: number;
	title: string;
	body: string;
	author: string;
	state: string;
	source_branch: string;
	target_branch: string;
	additions: number;
	deletions: number;
	changed_files: number;
	files: PRFileData[];
	diff: string;
	url: string;
	created_at: string;
	updated_at: string;
	labels: string[];
	reviewers: string[];
	is_draft: boolean;
	mergeable: boolean;
}

/**
 * Result of fetching PR details with files
 */
export interface PRDetailsResult {
	success: boolean;
	data?: PRData;
	error?: string;
}

/**
 * Information about a single spec worktree
 * Per-spec architecture: Each spec has its own worktree at .worktrees/{spec-name}/
 */
export interface WorktreeListItem {
	specName: string;
	path: string;
	branch: string;
	baseBranch: string;
	commitCount?: number;
	filesChanged?: number;
	additions?: number;
	deletions?: number;
	/** True if git commands failed on this worktree (corrupted/orphaned state) */
	isOrphaned?: boolean;
}

/**
 * Result of listing all spec worktrees
 */
export interface WorktreeListResult {
	worktrees: WorktreeListItem[];
}

// Stuck task recovery types
export interface StuckTaskInfo {
	taskId: string;
	specId: string;
	title: string;
	status: TaskStatus;
	isActuallyRunning: boolean;
	lastUpdated: Date;
}

export interface TaskRecoveryResult {
	taskId: string;
	recovered: boolean;
	newStatus: TaskStatus;
	message: string;
	autoRestarted?: boolean;
}

export interface TaskRecoveryOptions {
	targetStatus?: TaskStatus;
	autoRestart?: boolean;
}

export interface TaskProgressUpdate {
	taskId: string;
	plan: ImplementationPlan;
	currentSubtask?: string;
}

export interface TaskStartOptions {
	parallel?: boolean;
	workers?: number;
	model?: string;
	baseBranch?: string; // Override base branch for worktree creation
	enableStreaming?: boolean; // Enable streaming mode for live coding
	streamingSessionId?: string; // Session ID for streaming
	projectPath?: string; // Project path for streaming
}
