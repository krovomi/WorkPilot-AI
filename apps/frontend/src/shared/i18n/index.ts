import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import enAccessibility from "./locales/en/accessibility.json";
import enAdministration from "./locales/en/administration.json";
import enAgentCoach from "./locales/en/agentCoach.json";
import enAgentDebugger from "./locales/en/agentDebugger.json";
import enBlastRadius from "./locales/en/blastRadius.json";
import enEnvSnapshot from "./locales/en/envSnapshot.json";
import enOfflineMode from "./locales/en/offlineMode.json";
import enBountyBoard from "./locales/en/bountyBoard.json";
import enTechDebt from "./locales/en/techDebt.json";
import enTeamBot from "./locales/en/teamBot.json";
import enFlakyTests from "./locales/en/flakyTests.json";
import enI18nAgent from "./locales/en/i18nAgent.json";
import enOnboardingAgent from "./locales/en/onboardingAgent.json";
import enAnalytics from "./locales/en/analytics.json";
import enApiExplorer from "./locales/en/apiExplorer.json";
import enCarbonProfiler from "./locales/en/carbonProfiler.json";
import enCompliance from "./locales/en/compliance.json";
import enConsensusArbiter from "./locales/en/consensusArbiter.json";
import enDocDrift from "./locales/en/docDrift.json";
import enGitSurgeon from "./locales/en/gitSurgeon.json";
import enNotebookAgent from "./locales/en/notebookAgent.json";
import enReleaseCoordinator from "./locales/en/releaseCoordinator.json";
import enSandbox from "./locales/en/sandbox.json";
import enRegressionGuardian from "./locales/en/regressionGuardian.json";
import enInjectionGuard from "./locales/en/injectionGuard.json";
import enApiWatcher from "./locales/en/api-watcher.json";
import enAgentTools from "./locales/en/agentTools.json";
import enWorkflowProfile from "./locales/en/workflowProfile.json";
import enHermes from "./locales/en/hermes.json";
import enRtk from "./locales/en/rtk.json";
import enTraceability from "./locales/en/traceability.json";
import enTrackerLinks from "./locales/en/trackerLinks.json";
import enBrain from "./locales/en/brain.json";

// Import English translation resources
import enAppEmulator from "./locales/en/appEmulator.json";
import enMobile from "./locales/en/mobile.json";
import enPhase35 from "./locales/en/phase35.json";
import enArena from "./locales/en/arena.json";
import enBrowserAgent from "./locales/en/browserAgent.json";
import enChangelog from "./locales/en/changelog.json";
import enCodePlayground from "./locales/en/codePlayground.json";
import enCodeReview from "./locales/en/codeReview.json";
import enCollaboration from "./locales/en/collaboration.json";
import enCommon from "./locales/en/common.json";
import enConflictPredictor from "./locales/en/conflictPredictor.json";
import enContext from "./locales/en/context.json";
import enContextAwareSnippets from "./locales/en/contextAwareSnippets.json";
import enCostEstimator from "./locales/en/costEstimator.json";
import enFormulaLab from "./locales/en/formulaLab.json";
import enBench from "./locales/en/bench.json";
import enDashboard from "./locales/en/dashboard.json";
import enDesignToCode from "./locales/en/designToCode.json";
import enDialogs from "./locales/en/dialogs.json";
import enDocumentation from "./locales/en/documentation.json";
import enErrors from "./locales/en/errors.json";
import enBitbucket from "./locales/en/bitbucket.json";
import enGitlab from "./locales/en/gitlab.json";
import enGuidedTour from "./locales/en/guidedTour.json";
import enIdeation from "./locales/en/ideation.json";
import enInitDialog from "./locales/en/initDialog.json";
import enInsights from "./locales/en/insights.json";
import enLearningLoop from "./locales/en/learningLoop.json";
import enReviewFeedback from "./locales/en/reviewFeedback.json";
import enArchitectureVisualizer from "./locales/en/architectureVisualizer.json";
import enPerformanceProfiler from "./locales/en/performanceProfiler.json";
import enCodeMigration from "./locales/en/codeMigration.json";
import enCicdTriggers from "./locales/en/cicdTriggers.json";
import enCrossLanguageTranslation from "./locales/en/crossLanguageTranslation.json";
import enSpecApproval from "./locales/en/specApproval.json";
import enLiveCompanion from "./locales/en/liveCompanion.json";
import enContextMesh from "./locales/en/contextMesh.json";
import enMissionControl from "./locales/en/missionControl.json";
import enMultiRepo from "./locales/en/multiRepo.json";
import enNaturalLanguageGit from "./locales/en/naturalLanguageGit.json";
import enNavigation from "./locales/en/navigation.json";
import enOnboarding from "./locales/en/onboarding.json";
import enPairProgramming from "./locales/en/pairProgramming.json";
import enPipelineGenerator from "./locales/en/pipelineGenerator.json";
import enPixelOffice from "./locales/en/pixelOffice.json";
import enPromptOptimizer from "./locales/en/promptOptimizer.json";
import enQualityScore from "./locales/en/qualityScore.json";
import enRefactoring from "./locales/en/refactoring.json";
import enReplay from "./locales/en/replay.json";
import enRoadmap from "./locales/en/roadmap.json";
import enSelfHealing from "./locales/en/selfHealing.json";
import enSessionHistory from "./locales/en/sessionHistory.json";
import enSmartEstimation from "./locales/en/smartEstimation.json";
import enSettings from "./locales/en/settings.json";
import enSetupHub from "./locales/en/setupHub.json";
import enStreaming from "./locales/en/streaming.json";
import enSwarm from "./locales/en/swarm.json";
import enTaskReview from "./locales/en/taskReview.json";
import enTasks from "./locales/en/tasks.json";
import enTerminal from "./locales/en/terminal.json";
import enTestGeneration from "./locales/en/testGeneration.json";
import enVisualProgramming from "./locales/en/visualProgramming.json";
import enVisualToCode from "./locales/en/visualToCode.json";
import enVoiceAssistant from "./locales/en/voiceAssistant.json";
import enWelcome from "./locales/en/welcome.json";
import frAccessibility from "./locales/fr/accessibility.json";
import frAdministration from "./locales/fr/administration.json";
import frAgentCoach from "./locales/fr/agentCoach.json";
import frAgentDebugger from "./locales/fr/agentDebugger.json";
import frBlastRadius from "./locales/fr/blastRadius.json";
import frEnvSnapshot from "./locales/fr/envSnapshot.json";
import frOfflineMode from "./locales/fr/offlineMode.json";
import frBountyBoard from "./locales/fr/bountyBoard.json";
import frTechDebt from "./locales/fr/techDebt.json";
import frTeamBot from "./locales/fr/teamBot.json";
import frFlakyTests from "./locales/fr/flakyTests.json";
import frI18nAgent from "./locales/fr/i18nAgent.json";
import frOnboardingAgent from "./locales/fr/onboardingAgent.json";
import frAnalytics from "./locales/fr/analytics.json";
import frApiExplorer from "./locales/fr/apiExplorer.json";
import frCarbonProfiler from "./locales/fr/carbonProfiler.json";
import frCompliance from "./locales/fr/compliance.json";
import frConsensusArbiter from "./locales/fr/consensusArbiter.json";
import frDocDrift from "./locales/fr/docDrift.json";
import frGitSurgeon from "./locales/fr/gitSurgeon.json";
import frNotebookAgent from "./locales/fr/notebookAgent.json";
import frReleaseCoordinator from "./locales/fr/releaseCoordinator.json";
import frSandbox from "./locales/fr/sandbox.json";
import frRegressionGuardian from "./locales/fr/regressionGuardian.json";
import frInjectionGuard from "./locales/fr/injectionGuard.json";
import frApiWatcher from "./locales/fr/api-watcher.json";
import frAgentTools from "./locales/fr/agentTools.json";
import frWorkflowProfile from "./locales/fr/workflowProfile.json";
import frHermes from "./locales/fr/hermes.json";
import frRtk from "./locales/fr/rtk.json";
import frTraceability from "./locales/fr/traceability.json";
import frTrackerLinks from "./locales/fr/trackerLinks.json";
import frBrain from "./locales/fr/brain.json";

// Import French translation resources
import frAppEmulator from "./locales/fr/appEmulator.json";
import frMobile from "./locales/fr/mobile.json";
import frPhase35 from "./locales/fr/phase35.json";
import frArena from "./locales/fr/arena.json";
import frBrowserAgent from "./locales/fr/browserAgent.json";
import frChangelog from "./locales/fr/changelog.json";
import frCodePlayground from "./locales/fr/codePlayground.json";
import frCodeReview from "./locales/fr/codeReview.json";
import frCollaboration from "./locales/fr/collaboration.json";
import frCommon from "./locales/fr/common.json";
import frConflictPredictor from "./locales/fr/conflictPredictor.json";
import frContext from "./locales/fr/context.json";
import frContextAwareSnippets from "./locales/fr/contextAwareSnippets.json";
import frCostEstimator from "./locales/fr/costEstimator.json";
import frFormulaLab from "./locales/fr/formulaLab.json";
import frBench from "./locales/fr/bench.json";
import frDashboard from "./locales/fr/dashboard.json";
import frDesignToCode from "./locales/fr/designToCode.json";
import frDialogs from "./locales/fr/dialogs.json";
import frDocumentation from "./locales/fr/documentation.json";
import frErrors from "./locales/fr/errors.json";
import frBitbucket from "./locales/fr/bitbucket.json";
import frGitlab from "./locales/fr/gitlab.json";
import frGuidedTour from "./locales/fr/guidedTour.json";
import frIdeation from "./locales/fr/ideation.json";
import frInitDialog from "./locales/fr/initDialog.json";
import frInsights from "./locales/fr/insights.json";
import frLearningLoop from "./locales/fr/learningLoop.json";
import frReviewFeedback from "./locales/fr/reviewFeedback.json";
import frArchitectureVisualizer from "./locales/fr/architectureVisualizer.json";
import frPerformanceProfiler from "./locales/fr/performanceProfiler.json";
import frCodeMigration from "./locales/fr/codeMigration.json";
import frCicdTriggers from "./locales/fr/cicdTriggers.json";
import frCrossLanguageTranslation from "./locales/fr/crossLanguageTranslation.json";
import frSpecApproval from "./locales/fr/specApproval.json";
import frLiveCompanion from "./locales/fr/liveCompanion.json";
import frContextMesh from "./locales/fr/contextMesh.json";
import frMissionControl from "./locales/fr/missionControl.json";
import frMultiRepo from "./locales/fr/multiRepo.json";
import frNaturalLanguageGit from "./locales/fr/naturalLanguageGit.json";
import frNavigation from "./locales/fr/navigation.json";
import frOnboarding from "./locales/fr/onboarding.json";
import frPairProgramming from "./locales/fr/pairProgramming.json";
import frPipelineGenerator from "./locales/fr/pipelineGenerator.json";
import frPixelOffice from "./locales/fr/pixelOffice.json";
import frPromptOptimizer from "./locales/fr/promptOptimizer.json";
import frQualityScore from "./locales/fr/qualityScore.json";
import frRefactoring from "./locales/fr/refactoring.json";
import frReplay from "./locales/fr/replay.json";
import frRoadmap from "./locales/fr/roadmap.json";
import frSelfHealing from "./locales/fr/selfHealing.json";
import frSessionHistory from "./locales/fr/sessionHistory.json";
import frSmartEstimation from "./locales/fr/smartEstimation.json";
import frSettings from "./locales/fr/settings.json";
import frSetupHub from "./locales/fr/setupHub.json";
import frStreaming from "./locales/fr/streaming.json";
import frSwarm from "./locales/fr/swarm.json";
import frTaskReview from "./locales/fr/taskReview.json";
import frTasks from "./locales/fr/tasks.json";
import frTerminal from "./locales/fr/terminal.json";
import frTestGeneration from "./locales/fr/testGeneration.json";
import frVisualProgramming from "./locales/fr/visualProgramming.json";
import frVisualToCode from "./locales/fr/visualToCode.json";
import frVoiceAssistant from "./locales/fr/voiceAssistant.json";
import frWelcome from "./locales/fr/welcome.json";

export const defaultNS = "common";

export const resources = {
	en: {
		accessibility: enAccessibility,
		administration: enAdministration,
		agentCoach: enAgentCoach,
		agentDebugger: enAgentDebugger,
		blastRadius: enBlastRadius,
		envSnapshot: enEnvSnapshot,
		offlineMode: enOfflineMode,
		bountyBoard: enBountyBoard,
		techDebt: enTechDebt,
		teamBot: enTeamBot,
		flakyTests: enFlakyTests,
		i18nAgent: enI18nAgent,
		onboardingAgent: enOnboardingAgent,
		appEmulator: enAppEmulator,
		mobile: enMobile,
		phase35: enPhase35,
		analytics: enAnalytics,
		browserAgent: enBrowserAgent,
		carbonProfiler: enCarbonProfiler,
		compliance: enCompliance,
		consensusArbiter: enConsensusArbiter,
		docDrift: enDocDrift,
		gitSurgeon: enGitSurgeon,
		notebookAgent: enNotebookAgent,
		releaseCoordinator: enReleaseCoordinator,
		sandbox: enSandbox,
		regressionGuardian: enRegressionGuardian,
		injectionGuard: enInjectionGuard,
		apiWatcher: enApiWatcher,
		agentTools: enAgentTools,
		workflowProfile: enWorkflowProfile,
		hermes: enHermes,
		rtk: enRtk,
		traceability: enTraceability,
		trackerLinks: enTrackerLinks,
		brain: enBrain,
		changelog: enChangelog,
		codePlayground: enCodePlayground,
		codeReview: enCodeReview,
		collaboration: enCollaboration,
		common: enCommon,
		conflictPredictor: enConflictPredictor,
		context: enContext,
		contextAwareSnippets: enContextAwareSnippets,
		designToCode: enDesignToCode,
		dialogs: enDialogs,
		documentation: enDocumentation,
		errors: enErrors,
		bitbucket: enBitbucket,
		gitlab: enGitlab,
		guidedTour: enGuidedTour,
		initDialog: enInitDialog,
		insights: enInsights,
		learningLoop: enLearningLoop,
		reviewFeedback: enReviewFeedback,
		multiRepo: enMultiRepo,
		architectureVisualizer: enArchitectureVisualizer,
		performanceProfiler: enPerformanceProfiler,
		codeMigration: enCodeMigration,
		cicdTriggers: enCicdTriggers,
		crossLanguageTranslation: enCrossLanguageTranslation,
		specApproval: enSpecApproval,
		liveCompanion: enLiveCompanion,
		contextMesh: enContextMesh,
		missionControl: enMissionControl,
		pixelOffice: enPixelOffice,
		selfHealing: enSelfHealing,
		sessionHistory: enSessionHistory,
		smartEstimation: enSmartEstimation,
		voiceAssistant: enVoiceAssistant,
		ideation: enIdeation,
		costEstimator: enCostEstimator,
		formulaLab: enFormulaLab,
		bench: enBench,
		dashboard: enDashboard,
		naturalLanguageGit: enNaturalLanguageGit,
		navigation: enNavigation,
		onboarding: enOnboarding,
		promptOptimizer: enPromptOptimizer,
		replay: enReplay,
		refactoring: enRefactoring,
		roadmap: enRoadmap,
		settings: enSettings,
		setupHub: enSetupHub,
		streaming: enStreaming,
		taskReview: enTaskReview,
		tasks: enTasks,
		terminal: enTerminal,
		testGeneration: enTestGeneration,
		visualProgramming: enVisualProgramming,
		welcome: enWelcome,
		pairProgramming: enPairProgramming,
		arena: enArena,
		apiExplorer: enApiExplorer,
		pipelineGenerator: enPipelineGenerator,
		visualToCode: enVisualToCode,
		qualityScore: enQualityScore,
		swarm: enSwarm,
	},
	fr: {
		accessibility: frAccessibility,
		administration: frAdministration,
		agentCoach: frAgentCoach,
		agentDebugger: frAgentDebugger,
		blastRadius: frBlastRadius,
		envSnapshot: frEnvSnapshot,
		offlineMode: frOfflineMode,
		bountyBoard: frBountyBoard,
		techDebt: frTechDebt,
		teamBot: frTeamBot,
		flakyTests: frFlakyTests,
		i18nAgent: frI18nAgent,
		onboardingAgent: frOnboardingAgent,
		appEmulator: frAppEmulator,
		mobile: frMobile,
		phase35: frPhase35,
		analytics: frAnalytics,
		browserAgent: frBrowserAgent,
		carbonProfiler: frCarbonProfiler,
		compliance: frCompliance,
		consensusArbiter: frConsensusArbiter,
		docDrift: frDocDrift,
		gitSurgeon: frGitSurgeon,
		notebookAgent: frNotebookAgent,
		releaseCoordinator: frReleaseCoordinator,
		sandbox: frSandbox,
		regressionGuardian: frRegressionGuardian,
		injectionGuard: frInjectionGuard,
		apiWatcher: frApiWatcher,
		agentTools: frAgentTools,
		workflowProfile: frWorkflowProfile,
		hermes: frHermes,
		rtk: frRtk,
		traceability: frTraceability,
		trackerLinks: frTrackerLinks,
		brain: frBrain,
		changelog: frChangelog,
		codePlayground: frCodePlayground,
		codeReview: frCodeReview,
		collaboration: frCollaboration,
		common: frCommon,
		conflictPredictor: frConflictPredictor,
		context: frContext,
		contextAwareSnippets: frContextAwareSnippets,
		designToCode: frDesignToCode,
		dialogs: frDialogs,
		documentation: frDocumentation,
		errors: frErrors,
		bitbucket: frBitbucket,
		gitlab: frGitlab,
		guidedTour: frGuidedTour,
		initDialog: frInitDialog,
		insights: frInsights,
		learningLoop: frLearningLoop,
		reviewFeedback: frReviewFeedback,
		multiRepo: frMultiRepo,
		architectureVisualizer: frArchitectureVisualizer,
		performanceProfiler: frPerformanceProfiler,
		codeMigration: frCodeMigration,
		cicdTriggers: frCicdTriggers,
		crossLanguageTranslation: frCrossLanguageTranslation,
		specApproval: frSpecApproval,
		liveCompanion: frLiveCompanion,
		contextMesh: frContextMesh,
		missionControl: frMissionControl,
		pixelOffice: frPixelOffice,
		selfHealing: frSelfHealing,
		sessionHistory: frSessionHistory,
		smartEstimation: frSmartEstimation,
		voiceAssistant: frVoiceAssistant,
		ideation: frIdeation,
		costEstimator: frCostEstimator,
		formulaLab: frFormulaLab,
		bench: frBench,
		dashboard: frDashboard,
		naturalLanguageGit: frNaturalLanguageGit,
		navigation: frNavigation,
		onboarding: frOnboarding,
		promptOptimizer: frPromptOptimizer,
		replay: frReplay,
		refactoring: frRefactoring,
		roadmap: frRoadmap,
		settings: frSettings,
		setupHub: frSetupHub,
		streaming: frStreaming,
		taskReview: frTaskReview,
		tasks: frTasks,
		terminal: frTerminal,
		testGeneration: frTestGeneration,
		visualProgramming: frVisualProgramming,
		welcome: frWelcome,
		pairProgramming: frPairProgramming,
		arena: frArena,
		apiExplorer: frApiExplorer,
		pipelineGenerator: frPipelineGenerator,
		visualToCode: frVisualToCode,
		qualityScore: frQualityScore,
		swarm: frSwarm,
	},
} as const;

i18n.use(initReactI18next).init({
	resources,
	lng: "en",
	fallbackLng: "en",
	defaultNS,
	ns: [
		"accessibility",
		"administration",
		"agentCoach",
		"agentDebugger",
		"blastRadius",
		"envSnapshot",
		"offlineMode",
		"bountyBoard",
		"techDebt",
		"teamBot",
		"flakyTests",
		"i18nAgent",
		"onboardingAgent",
		"appEmulator",
		"mobile",
		"phase35",
		"analytics",
		"browserAgent",
		"carbonProfiler",
		"compliance",
		"consensusArbiter",
		"docDrift",
		"gitSurgeon",
		"notebookAgent",
		"releaseCoordinator",
		"sandbox",
		"regressionGuardian",
		"injectionGuard",
		"apiWatcher",
		"agentTools",
		"workflowProfile",
		"hermes",
		"rtk",
		"traceability",
		"trackerLinks",
		"brain",
		"changelog",
		"codePlayground",
		"codeReview",
		"collaboration",
		"common",
		"conflictPredictor",
		"context",
		"contextAwareSnippets",
		"designToCode",
		"dialogs",
		"documentation",
		"errors",
		"bitbucket",
		"gitlab",
		"guidedTour",
		"initDialog",
		"insights",
		"learningLoop",
		"reviewFeedback",
		"multiRepo",
		"architectureVisualizer",
		"performanceProfiler",
		"codeMigration",
		"cicdTriggers",
		"crossLanguageTranslation",
		"specApproval",
		"liveCompanion",
		"contextMesh",
		"missionControl",
		"pixelOffice",
		"selfHealing",
		"sessionHistory",
		"smartEstimation",
		"voiceAssistant",
		"ideation",
		"costEstimator",
		"formulaLab",
		"bench",
		"dashboard",
		"naturalLanguageGit",
		"navigation",
		"onboarding",
		"promptOptimizer",
		"replay",
		"refactoring",
		"roadmap",
		"settings",
		"setupHub",
		"streaming",
		"taskReview",
		"tasks",
		"terminal",
		"testGeneration",
		"visualProgramming",
		"welcome",
		"pairProgramming",
		"arena",
		"apiExplorer",
		"pipelineGenerator",
		"visualToCode",
		"qualityScore",
		"swarm",
	],
	interpolation: {
		escapeValue: false,
	},
	react: {
		useSuspense: false,
	},
});

export default i18n;
