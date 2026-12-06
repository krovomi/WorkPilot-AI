import { debugWarn } from "../../shared/utils/debug-logger";

import { setupAccessibilityListeners } from "./accessibility-store";
import { setupActivityBridges } from "./activity-bridges";
import { setupAgentCoachListeners } from "./agent-coach-store";
import { setupApiWatcherListeners } from "./api-watcher-store";
import { setupAppEmulatorListeners } from "./app-emulator-store";
import { setupArchitectureDeltaListeners } from "./architecture-delta-store";
import { setupArenaListeners } from "./arena-store";
import { setupAutomationsListeners } from "./automations-store";
import {
	setupArchitectureVisualizerListeners,
} from "./architecture-visualizer-store";
import { setupBenchListeners } from "./bench-store";
import { setupBrowserRecorderListeners } from "./browser-recorder-store";
import { setupCarbonProfilerListeners } from "./carbon-profiler-store";
import { setupCodeMigrationListeners } from "./code-migration-store";
import { setupCodePlaygroundListeners } from "./code-playground-store";
import { setupCollaborationListeners } from "./collaboration-store";
import { setupComplianceListeners } from "./compliance-store";
import { setupConflictPredictorListeners } from "./conflict-predictor-store";
import { setupConsensusArbiterListeners } from "./consensus-arbiter-store";
import {
	setupContextAwareSnippetsListeners,
} from "./context-aware-snippets-store";
import { setupContextMeshListeners } from "./context-mesh-store";
import { setupDesignToCodeListeners } from "./design-to-code-store";
import { setupLiveCompanionListeners } from "./live-companion-store";
import { setupContextUsageListeners } from "./context-usage-store";
import { setupTaskPermissionListeners } from "./task-permission-store";
import { setupDocDriftListeners } from "./doc-drift-store";
import { setupDocumentationListeners } from "./documentation-store";
import { setupExecutionWavesListeners } from "./execution-waves-store";
import { setupFlakyTestsListeners } from "./flaky-tests-store";
import { setupMRReviewListeners } from "./gitlab/mr-review-store";
import { setupGitSurgeonListeners } from "./git-surgeon-store";
import { setupI18nAgentListeners } from "./i18n-agent-store";
import { setupIdeationListeners } from "./ideation-store";
import { setupInjectionGuardListeners } from "./injection-guard-store";
import { setupInsightsListeners } from "./insights-store";
import { setupInterruptedTasksListeners } from "./interrupted-tasks-store";
import { setupGitHubInvestigationListeners } from "./github";
import { setupGitLabInvestigationListeners } from "./gitlab-store";
import { setupLearningLoopListeners } from "./learning-loop-store";
import { setupMobileListeners } from "./mobile-store";
import { setupNaturalLanguageGitListeners } from "./natural-language-git-store";
import { setupNotebookAgentListeners } from "./notebook-agent-store";
import { setupOnboardingAgentListeners } from "./onboarding-agent-store";
import { setupPairProgrammingListeners } from "./pair-programming-store";
import {
	setupPerformanceProfilerListeners,
} from "./performance-profiler-store";
import { setupMultiRepoListeners } from "./multi-repo-store";
import { setupPairRealtimeListeners } from "./phase35-stores";
import { setupPipelineGeneratorListeners } from "./pipeline-generator-store";
import { setupPrFollowupListeners } from "./pr-followup-store";
import { setupPromptOptimizerListeners } from "./prompt-optimizer-store";
import { setupRegressionGuardianListeners } from "./regression-guardian-store";
import { setupReleaseCoordinatorListeners } from "./release-coordinator-store";
import { setupSandboxListeners } from "./sandbox-store";
import { setupTaskChangesListeners } from "./task-changes-store";
import { setupTaskRunFactsListeners } from "./task-run-facts-refresh";
import { setupTaskSandboxListeners } from "./task-sandbox-store";
import { setupSecureStorageListeners } from "./secure-storage-store";
import { setupSelfHealingListeners } from "./self-healing-store";
import { setupServerViewListeners } from "./server-live-views";
import { setupSmartEstimationListeners } from "./smart-estimation-store";
import { setupVisualToCodeListeners } from "./visual-to-code-store";
import { setupVoiceAssistantListeners } from "./voice-assistant-store";

/**
 * Every feature's IPC listeners, registered once for the lifetime of the
 * window instead of once per page visit.
 *
 * They used to be registered by the page component itself, in a `useEffect`
 * whose cleanup ran on unmount — and `App.tsx` unmounts a view as soon as the
 * user navigates elsewhere. The work never stopped (it runs in the main
 * process), but nobody was listening any more: progress events fell on the
 * floor, the store stayed on `isGenerating: true` for ever, and the page came
 * back showing a run that had finished ten minutes earlier.
 *
 * A page is a view onto work, not its owner. So the subscription belongs to
 * the session, and the page only reads what the store already knows.
 */

/** Returns a teardown, or nothing at all — both shapes exist in the stores. */
type ListenerSetup = () => unknown;

/** Named so a failing entry can be reported without a stack trace. */
const SETUPS: ReadonlyArray<readonly [string, ListenerSetup]> = [
	["Accessibility", setupAccessibilityListeners],
	// Not an IPC listener: the feature stores mirrored into the activity
	// registry. Same lifetime, same reason — a page must not own it.
	["ActivityBridges", setupActivityBridges],
	["AgentCoach", setupAgentCoachListeners],
	["ApiWatcher", setupApiWatcherListeners],
	["AppEmulator", setupAppEmulatorListeners],
	["ArchitectureDelta", setupArchitectureDeltaListeners],
	["Arena", setupArenaListeners],
	["ArchitectureVisualizer", setupArchitectureVisualizerListeners],
	// Cards an automation rule created appear on the board without a reload.
	["Automations", setupAutomationsListeners],
	["Bench", setupBenchListeners],
	// A recording's steps arrive while the Browser Agent page may be closed.
	["BrowserRecorder", setupBrowserRecorderListeners],
	["CarbonProfiler", setupCarbonProfilerListeners],
	["CodeMigration", setupCodeMigrationListeners],
	["CodePlayground", setupCodePlaygroundListeners],
	["Collaboration", setupCollaborationListeners],
	["Compliance", setupComplianceListeners],
	["ConflictPredictor", setupConflictPredictorListeners],
	["ConsensusArbiter", setupConsensusArbiterListeners],
	["ContextAwareSnippets", setupContextAwareSnippetsListeners],
	["ContextMesh", setupContextMeshListeners],
	["LiveCompanion", setupLiveCompanionListeners],
	// Context-window telemetry of running tasks: the gauge in the task modal
	// and the mini ring on the card read it whether or not they are mounted.
	["ContextUsage", setupContextUsageListeners],
	// Import Design: each step of a run reaches the page as it happens.
	["DesignToCode", setupDesignToCodeListeners],
	["DocDrift", setupDocDriftListeners],
	// Documentation tab: the runner's progress line while the tab is closed.
	["Documentation", setupDocumentationListeners],
	// Not an IPC listener: "Execute in optimal order" starts the next wave
	// when the task list changes, whichever page is open.
	["ExecutionWaves", setupExecutionWavesListeners],
	["FlakyTests", setupFlakyTestsListeners],
	// A GitLab MR review finishing while the merge-request page is closed.
	["GitLabMRReview", setupMRReviewListeners],
	["GitSurgeon", setupGitSurgeonListeners],
	// A scan goes on with the page closed: its result must still reach the store.
	["I18nAgent", setupI18nAgentListeners],
	["Ideation", setupIdeationListeners],
	["InjectionGuard", setupInjectionGuardListeners],
	["Insights", setupInsightsListeners],
	// The launch offers the builds the last exit interrupted, before any page opens.
	["InterruptedTasks", setupInterruptedTasksListeners],
	["GitHubInvestigation", setupGitHubInvestigationListeners],
	["GitLabInvestigation", setupGitLabInvestigationListeners],
	["LearningLoop", setupLearningLoopListeners],
	["Mobile", setupMobileListeners],
	// A multi-repo run goes on in the main process with the dialog closed.
	["MultiRepo", setupMultiRepoListeners],
	["NaturalLanguageGit", setupNaturalLanguageGitListeners],
	["NotebookAgent", setupNotebookAgentListeners],
	["OnboardingAgent", setupOnboardingAgentListeners],
	["PairProgramming", setupPairProgrammingListeners],
	["PairRealtime", setupPairRealtimeListeners],
	["PerformanceProfiler", setupPerformanceProfilerListeners],
	["PipelineGenerator", setupPipelineGeneratorListeners],
	// A task's PR follow-through, for its card and the panel's banner.
	["PrFollowup", setupPrFollowupListeners],
	["PromptOptimizer", setupPromptOptimizerListeners],
	["RegressionGuardian", setupRegressionGuardianListeners],
	["ReleaseCoordinator", setupReleaseCoordinatorListeners],
	["Sandbox", setupSandboxListeners],
	// A watched task's « Changements » pushed while the agent writes.
	["TaskChanges", setupTaskChangesListeners],
	// Whether each task's commands run in the OS sandbox, for its card.
	["TaskSandbox", setupTaskSandboxListeners],
	// Not an IPC listener: a card's bilan (history, people, spend) read again
	// when its status changes, so a card finished in this session shows it.
	["TaskRunFacts", setupTaskRunFactsListeners],
	// Not a page's feature: the sidebar's warning that stored API keys are
	// not protected by the OS keyring.
	["SecureStorage", setupSecureStorageListeners],
	["SelfHealing", setupSelfHealingListeners],
	// A shared view of a server project read again when a teammate changes it.
	["ServerViews", setupServerViewListeners],
	["SmartEstimation", setupSmartEstimationListeners],
	// An ACP agent's question waits on its card whether or not the board is open.
	["TaskPermissions", setupTaskPermissionListeners],
	["VisualToCode", setupVisualToCodeListeners],
	["VoiceAssistant", setupVoiceAssistantListeners],
];

let teardown: (() => void) | null = null;

/**
 * Registers everything, and returns the teardown. Calling it twice without
 * tearing down in between is a no-op: React 18 remounts effects in
 * development, and double registration would make every event fire twice —
 * which for the stores that append (ideas, logs, findings) means duplicated
 * content, not just wasted work.
 */
export function setupGlobalListeners(): () => void {
	if (teardown) return teardown;

	const cleanups: Array<() => void> = [];

	for (const [name, setup] of SETUPS) {
		try {
			const cleanup = setup();
			if (typeof cleanup === "function") {
				cleanups.push(cleanup as () => void);
			}
		} catch (error) {
			// One feature whose preload API is missing (a mock bridge, a build
			// without that module) must not take the other thirty-six with it.
			debugWarn(`[globalListeners] ${name} failed to register:`, error);
		}
	}

	teardown = () => {
		teardown = null;
		for (const cleanup of cleanups) {
			try {
				cleanup();
			} catch {
				// Teardown runs while the window is going away; a listener that
				// cannot unregister is not worth failing the unmount over.
			}
		}
	};

	return teardown;
}

/** Test seam: forget the registration without running the cleanups. */
export function resetGlobalListenersForTests(): void {
	teardown = null;
}
