/**
 * Application settings types
 */

import type { SupportedLanguage } from "../constants/i18n";
import type {
	ChangelogAudience,
	ChangelogEmojiLevel,
	ChangelogFormat,
} from "./changelog";
import type { NotificationSettings } from "./project";

// Color theme types for multi-theme support
export type ColorTheme =
	| "default"
	| "dusk"
	| "lime"
	| "ocean"
	| "retro"
	| "neo"
	| "forest";

/** A colour theme the person made or imported (Settings, Theme): four `#rrggbb` colours over the default theme. */
export interface CustomTheme {
	id: string;
	name: string;
	description: string;
	author: string;
	colors: {
		bg: string;
		accent: string;
		darkBg: string;
		darkAccent: string;
	};
	createdAt: string;
}

// Developer tools preferences - IDE and terminal selection
// Comprehensive list based on Stack Overflow Developer Survey 2024, JetBrains Survey, and market research
export type SupportedIDE =
	// Microsoft/VS Code Ecosystem
	| "vscode" // Visual Studio Code (~73% market share)
	| "visualstudio" // Visual Studio (full IDE)
	| "vscodium" // VSCodium (OSS VS Code without telemetry)
	// AI-Powered Editors (VS Code forks & alternatives)
	| "cursor" // Cursor (AI-first VS Code fork)
	| "windsurf" // Windsurf by Codeium (AI editor)
	| "zed" // Zed (high-performance, Rust-based, AI features)
	| "void" // Void (open-source AI editor)
	| "pearai" // PearAI (open-source AI editor)
	| "kiro" // Kiro by AWS (spec-driven agentic IDE)
	// JetBrains IDEs
	| "intellij" // IntelliJ IDEA
	| "pycharm" // PyCharm
	| "webstorm" // WebStorm
	| "phpstorm" // PhpStorm
	| "rubymine" // RubyMine
	| "goland" // GoLand
	| "clion" // CLion (C/C++)
	| "rider" // Rider (.NET)
	| "datagrip" // DataGrip (Database)
	| "fleet" // Fleet (lightweight)
	| "androidstudio" // Android Studio (based on IntelliJ)
	| "aqua" // Aqua (test automation)
	| "rustrover" // RustRover (Rust IDE)
	// Classic Text Editors
	| "sublime" // Sublime Text
	| "vim" // Vim
	| "neovim" // Neovim
	| "emacs" // Emacs
	| "nano" // GNU Nano
	| "micro" // Micro (modern terminal editor)
	| "helix" // Helix (modal editor, Rust-based)
	| "kakoune" // Kakoune (modal editor)
	// Platform-Specific IDEs
	| "xcode" // Xcode (Apple)
	| "eclipse" // Eclipse
	| "netbeans" // NetBeans
	| "qtcreator" // Qt Creator
	| "codeblocks" // Code::Blocks
	// macOS-Specific Editors
	| "nova" // Nova by Panic
	| "bbedit" // BBEdit
	| "textmate" // TextMate
	| "coteditor" // CotEditor
	// Windows-Specific Editors
	| "notepadpp" // Notepad++
	| "ultraedit" // UltraEdit
	// Linux Editors
	| "kate" // Kate (KDE)
	| "gedit" // gedit (GNOME)
	| "geany" // Geany
	| "lapce" // Lapce (Rust-based, fast)
	| "lite-xl" // Lite XL (lightweight)
	// Cloud/Browser-Based IDEs
	| "codespaces" // GitHub Codespaces
	| "gitpod" // Gitpod
	| "replit" // Replit
	| "codesandbox" // CodeSandbox
	| "stackblitz" // StackBlitz
	| "cloud9" // AWS Cloud9
	| "cloudshell" // Google Cloud Shell Editor
	| "coder" // Coder (self-hosted)
	| "glitch" // Glitch
	| "codepen" // CodePen
	| "jsfiddle" // JSFiddle
	| "colab" // Google Colab (notebooks)
	| "jupyter" // Jupyter/JupyterLab
	| "dataspell" // DataSpell (JetBrains data science)
	// Archived/Legacy (still in use)
	| "atom" // Atom (archived but still used)
	| "brackets" // Brackets (archived)
	// Custom option
	| "custom";

// Comprehensive terminal emulator support
// Based on GitHub stars, Reddit discussions, and developer surveys
export type SupportedTerminal =
	// System Defaults
	| "system" // System default terminal
	// macOS Terminals
	| "terminal" // Terminal.app (macOS default)
	| "iterm2" // iTerm2 (most popular macOS)
	| "warp" // Warp (AI-powered, modern)
	| "ghostty" // Ghostty (by Mitchell Hashimoto)
	| "rio" // Rio (Rust-based, GPU-accelerated)
	// Windows Terminals
	| "windowsterminal" // Windows Terminal (Microsoft)
	| "powershell" // PowerShell
	| "cmd" // Command Prompt
	| "conemu" // ConEmu
	| "cmder" // Cmder (ConEmu-based)
	| "gitbash" // Git Bash
	| "cygwin" // Cygwin
	| "msys2" // MSYS2
	// Linux Terminals (Desktop Environment defaults)
	| "gnometerminal" // GNOME Terminal
	| "konsole" // Konsole (KDE)
	| "xfce4terminal" // XFCE4 Terminal
	| "lxterminal" // LXTerminal
	| "mate-terminal" // MATE Terminal
	// Linux Terminals (Feature-rich)
	| "terminator" // Terminator (split panes)
	| "tilix" // Tilix (tiling terminal)
	| "guake" // Guake (dropdown)
	| "yakuake" // Yakuake (KDE dropdown)
	| "tilda" // Tilda (dropdown)
	// GPU-Accelerated Terminals (Cross-platform)
	| "alacritty" // Alacritty (Rust, ~56k GitHub stars)
	| "kitty" // Kitty (Python/C, ~25k GitHub stars)
	| "wezterm" // WezTerm (Rust, multiplexer built-in)
	// Cross-Platform Terminals
	| "hyper" // Hyper (Electron-based)
	| "tabby" // Tabby (formerly Terminus)
	| "extraterm" // Extraterm (frames-based)
	| "contour" // Contour (modern VT)
	// Minimal/Suckless Terminals
	| "xterm" // xterm (X11 classic)
	| "urxvt" // rxvt-unicode
	| "st" // st (suckless terminal)
	| "foot" // Foot (Wayland)
	// Specialty/Retro Terminals
	| "coolretroterm" // cool-retro-term (CRT aesthetic)
	// Multiplexers (often used as terminal environment)
	| "tmux" // tmux (terminal multiplexer)
	| "zellij" // Zellij (modern multiplexer)
	// AI-Enhanced
	| "fig" // Fig / Amazon Q Developer (autocomplete)
	// Custom option
	| "custom";

export interface ThemePreviewColors {
	bg: string;
	accent: string;
	darkBg: string;
	darkAccent?: string;
}

export interface ColorThemeDefinition {
	id: ColorTheme;
	name: string;
	description: string;
	previewColors: ThemePreviewColors;
}

// Thinking level for Claude model (budget token allocation)
export type ThinkingLevel = "none" | "low" | "medium" | "high" | "ultrathink";

// Phase-based model configuration for Auto profile
// Each phase can use a different model optimized for that task type
export interface PhaseModelConfig {
	spec: string; // Spec creation (discovery, requirements, context)
	planning: string; // Implementation planning
	coding: string; // Actual coding implementation
	qa: string; // QA review and fixing
}

// Thinking level configuration per phase
export interface PhaseThinkingConfig {
	spec: ThinkingLevel;
	planning: ThinkingLevel;
	coding: ThinkingLevel;
	qa: ThinkingLevel;
}

// LLM provider configuration per phase
// Each phase can target a different provider (anthropic, copilot, openai, …)
export interface PhaseProviderConfig {
	spec: string;
	planning: string;
	coding: string;
	qa: string;
}

// Feature-specific model configuration (for non-pipeline features)
export interface FeatureModelConfig {
	insights: string; // Insights chat feature
	ideation: string; // Ideation generation
	roadmap: string; // Roadmap generation
	"natural-language-git": string; // Natural Language Git feature
	githubIssues: string; // GitHub Issues automation
	githubPrs: string; // GitHub PR review automation
	utility: string; // Utility agents (commit message, merge resolver)
	promptOptimizer: string; // AI Prompt Optimizer
	testGenerator: string; // Test Generation Agent
	codeReview: string; // Code Review Agent
	voiceControl: string; // Voice assistant: reads a spoken command
	arbiter: string; // Best-of-N arbiter: a verdict between variants that diverge
}

// Feature-specific thinking level configuration
export interface FeatureThinkingConfig {
	insights: ThinkingLevel;
	ideation: ThinkingLevel;
	roadmap: ThinkingLevel;
	"natural-language-git": ThinkingLevel; // Natural Language Git feature
	githubIssues: ThinkingLevel;
	githubPrs: ThinkingLevel;
	utility: ThinkingLevel;
	promptOptimizer: ThinkingLevel; // AI Prompt Optimizer
	testGenerator: ThinkingLevel; // Test Generation Agent
	codeReview: ThinkingLevel; // Code Review Agent
	voiceControl: ThinkingLevel; // Voice assistant
	arbiter: ThinkingLevel; // Best-of-N arbiter
}

// Agent profile for preset model/thinking configurations
// All profiles have per-phase configuration (phaseModels/phaseThinking)
export interface AgentProfile {
	id: string;
	name: string;
	description: string;
	model: string; // Primary model (shown in profile card)
	thinkingLevel: ThinkingLevel; // Primary thinking level (shown in profile card)
	icon?: string; // Lucide icon name
	// Per-phase configuration - all profiles now have this
	phaseModels?: PhaseModelConfig;
	phaseThinking?: PhaseThinkingConfig;
	/** @deprecated Use phaseModels and phaseThinking for per-phase configuration. Will be removed in v3.0. */
	isAutoProfile?: boolean;
}

// User customization of the sidebar navigation.
// `pinnedItems` / `pinnedGroups` drive the synthetic "Favorites" group shown at the top.
// `groupOrder` / `itemOrder` override the default navGroups order when non-empty;
// any group/item unknown to these lists falls through to the default declaration order
// so newly shipped features remain discoverable without a migration.
export interface SidebarPrefs {
	pinnedItems: string[];
	pinnedGroups: string[];
	groupOrder: string[];
	itemOrder: Record<string, string[]>;
	// Pages the user moved to another space: page id → group id
	// (renderer/components/sidebar/menu-layout.ts). Unset = shipped place.
	itemGroups?: Record<string, string>;
	expandedGroups: string[];
	favoritesExpanded: boolean;
	// Hides the views EXPERIMENTAL_VIEWS lists (renderer/components/sidebar).
	hideExperimental?: boolean;
	// The space of the rail the panel last showed: a group id, or "__mine__"
	// for « Mon menu » (renderer/components/sidebar/spaces.ts).
	activeSpace?: string;
	// The menu chosen in « Mon menu »: the essential pages pinned and the beta
	// views hidden, or everything. Unset until the user chooses.
	menuMode?: "essential" | "full";
	// Menu entries the user hid from their space (still found by Ctrl K);
	// offered when not opened for 30 days, never hidden by the app itself.
	hiddenItems?: string[];
	// Until when the offer to hide unopened pages stays quiet (ms since epoch).
	hideSuggestionsSnoozedUntil?: number;
}

export const DEFAULT_SIDEBAR_PREFS: SidebarPrefs = {
	pinnedItems: [],
	pinnedGroups: [],
	groupOrder: [],
	itemOrder: {},
	expandedGroups: ["workspace"],
	favoritesExpanded: true,
	hideExperimental: false,
};

export type OpenAIAuthMode = "api-key" | "codex-cli";

export interface AppSettings {
	jev?: import("./jev").JevSettings;
	/** Swarm Mode: parallel subtasks in a task's build (off when absent). */
	swarm?: import("./swarm").SwarmSettings;
	/** Settings, Sandbox and Anomaly detection: sent to every agent process. */
	agentSafety?: import("./agent-safety").AgentSafetySettings;
	/** Settings, Agents: what a launch does with builds the last exit interrupted (ask when absent). */
	interruptedTasksOnLaunch?: import("./interrupted-tasks").InterruptedLaunchPolicy;
	/** Settings, Code mode: agents chain their tools in a script (off when absent). */
	codeMode?: import("../utils/code-mode").CodeModeSetting;
	/** Settings, Approval tiers: sent to the PR follow-through as WORKPILOT_APPROVALS. */
	approvalTiers?: import("../utils/approval-tiers").ApprovalTierMode;
	/** Settings, Approval tiers, Claude Ship: auto (default), on or off. */
	claudeShip?: import("../utils/approval-tiers").ClaudeShipMode;
	/** Express lane: the projects' Dependabot and Renovate PRs merged in N0 (off when absent). */
	expressLane?: boolean;
	theme: "light" | "dark" | "system";
	colorTheme?: ColorTheme;
	/** The person's own colour themes; stay on this computer (not sent to the server). */
	customThemes?: CustomTheme[];
	/** The custom theme in use, over `colorTheme`; null or absent: the built-in one. */
	customThemeId?: string | null;
	defaultModel: string;
	agentFramework: string;
	pythonPath?: string;
	gitPath?: string;
	githubCLIPath?: string;
	gitlabCLIPath?: string;
	claudePath?: string;
	autoBuildPath?: string;
	autoUpdateAutoBuild: boolean;
	autoNameTerminals: boolean;
	notifications: NotificationSettings;
	/** Where a "needs you" also goes: ntfy, Telegram (main/needs-you/). */
	needsYou?: NeedsYouSettings;
	/** ntfy access token, for a protected topic or a private server. */
	globalNtfyAccessToken?: string;
	/** The Telegram bot that sends the messages and receives the approvals. */
	globalTelegramBotToken?: string;
	// Global API keys (used as defaults for all projects)
	globalClaudeOAuthToken?: string;
	globalOpenAICodexOAuthToken?: string;
	globalOpenAIAuthMode?: OpenAIAuthMode;
	globalOpenAIApiKey?: string;
	globalAnthropicApiKey?: string;
	globalGoogleApiKey?: string;
	globalGroqApiKey?: string;
	/** OpenRouter key (shared/constants/gateway-providers.ts). */
	globalOpenRouterApiKey?: string;
	/** Hugging Face token with "Make calls to Inference Providers". */
	globalHuggingFaceApiKey?: string;
	/** Default model of each gateway (an id of its catalogue, e.g. `org/model`). */
	globalOpenRouterModel?: string;
	globalHuggingFaceModel?: string;
	/** Azure OpenAI (shared/constants/azure-openai.ts): key, resource URL, deployment names. */
	globalAzureOpenAIApiKey?: string;
	globalAzureOpenAIEndpoint?: string;
	globalAzureOpenAIDeployments?: string;
	/** Gateway routing (shared/constants/gateway-routing.ts). */
	/** `""` is the gateway's own choice (a saved value that clears the option). */
	openRouterSort?: "price" | "throughput" | "latency" | "";
	openRouterFallbackModels?: string[];
	openRouterDenyDataCollection?: boolean;
	openRouterZeroRetention?: boolean;
	huggingFaceRoutingPolicy?: "fastest" | "cheapest" | "";
	globalMistralApiKey?: string;
	globalDeepSeekApiKey?: string;
	globalMetaLlamaApiKey?: string;
	globalGrokApiKey?: string;
	globalGoogleDeepMindApiKey?: string;
	globalMetaApiKey?: string;
	globalAWSApiKey?: string;
	// Ollama / local LLM provider config (set in the provider page).
	globalOllamaApiUrl?: string;
	globalOllamaModel?: string;
	// Onboarding wizard completion state
	onboardingCompleted?: boolean;
	// Setup Hub home-screen banner dismissed by the user
	setupBannerDismissed?: boolean;
	// "Don't show again" on the unencrypted-secrets banner: the situation it
	// was hidden for (SecureStorageBanner `bannerFingerprint`), so a new one shows
	secureStorageBannerHidden?: string;
	// Selected agent profile for preset model/thinking configurations
	selectedAgentProfile?: string;
	// Active LLM provider (e.g. 'anthropic', 'openai', 'google', 'ollama', ...)
	selectedProvider?: string;
	// Per-phase model config per provider (keyed by provider name)
	providerPhaseModels?: Record<string, PhaseModelConfig>;
	// Per-phase thinking config per provider (keyed by provider name)
	providerPhaseThinking?: Record<string, PhaseThinkingConfig>;
	// Custom phase configuration for Auto profile (overrides defaults)
	customPhaseModels?: PhaseModelConfig;
	customPhaseThinking?: PhaseThinkingConfig;
	// Feature-specific configuration (insights, ideation, roadmap)
	featureModels?: FeatureModelConfig;
	featureThinking?: FeatureThinkingConfig;
	// Per-page override of « provider × LLM × effort ».
	// Keyed by page id (a SidebarView, see shared/utils/page-llm.ts). A page
	// names only what it overrides: an absent field falls back to
	// selectedProvider / featureModels / featureThinking, in that order.
	pageLlmOverrides?: Record<
		string,
		import("../utils/page-llm").PageLlmOverride
	>;
	// Changelog preferences
	changelogFormat?: ChangelogFormat;
	changelogAudience?: ChangelogAudience;
	changelogEmojiLevel?: ChangelogEmojiLevel;
	// UI Scale setting (75-200%, default 100)
	uiScale?: number;
	// Log order setting for task detail view
	logOrder?: "chronological" | "reverse-chronological";
	// Beta updates opt-in (receive pre-release updates)
	betaUpdates?: boolean;
	// Migration flags (internal use)
	_migratedAgentProfileToAuto?: boolean;
	_migratedDefaultModelSync?: boolean;
	// Language preference for UI (i18n)
	language?: SupportedLanguage;
	// Voice assistant: its shortcut (Electron accelerator, default
	// `CommandOrControl+Shift+Space`) and whether it also works while the app
	// is in the background (registered with the OS; off by default).
	voiceAssistantShortcut?: string;
	voiceAssistantSystemWide?: boolean;
	// How far above the room's noise the assistant's microphone counts speech
	// (`voice-assistant/voice-activity.ts`; "medium" when absent).
	voiceAssistantSensitivity?: "low" | "medium" | "high";
	// Spoken feedback with the system's local voices (`voice-assistant/voice-speech.ts`;
	// "off" when absent): the answers ("short"), plus the running tasks ("verbose").
	voiceAssistantFeedback?: "off" | "short" | "verbose";
	// The optional wake word (`voice-assistant/voice-wake.ts`), off by default, and
	// its phrase ("Hey WorkPilot" when absent).
	voiceAssistantWakeWord?: boolean;
	voiceAssistantWakePhrase?: string;
	// Developer tools preferences
	preferredIDE?: SupportedIDE;
	customIDEPath?: string; // For 'custom' IDE
	preferredTerminal?: SupportedTerminal;
	customTerminalPath?: string; // For 'custom' terminal
	// YOLO mode: invoke Claude with --dangerously-skip-permissions flag
	dangerouslySkipPermissions?: boolean;
	// Anonymous error reporting (Sentry) - enabled by default to help improve the app
	sentryEnabled?: boolean;
	// Auto-name Claude terminals based on initial message (only triggers once per session)
	autoNameClaudeTerminals?: boolean;
	// Track which version warnings have been shown (e.g., ["2.7.5"])
	seenVersionWarnings?: string[];
	// One-line summary under each Kanban column title (default on)
	kanbanColumnSummary?: boolean;
	// A card whose PR was closed without a merge goes to « Abandonnée » (default on)
	kanbanAbandonClosedPrs?: boolean;
	// Done cards archived after this many days: 0 (off, default), 7, 14 or 30
	kanbanAutoArchiveDays?: number;
	// Planner: start the automations' scheduler with the app (default on)
	schedulerAutoStart?: boolean;
	// Planner: seconds between two looks at the clock for due scheduled rules (5-120, default 30)
	schedulerCheckSeconds?: number;
	// « Interroger le tableau »: rank the tickets by meaning too (default auto)
	boardAskSemantic?: "auto" | "local" | "off";
	// « Interroger le tableau »: the sources read besides the cards (default all)
	boardAskSources?: ("roadmap" | "ideas" | "history")[];
	// Sidebar collapsed state (icons only when true)
	sidebarCollapsed?: boolean;
	// Sidebar width in pixels when expanded (default 256)
	sidebarWidth?: number;
	// CLI panel expanded state in sidebar
	cliPanelExpanded?: boolean;
	// User sidebar customization: pinned favorites, group/item ordering, expanded state
	sidebarPrefs?: SidebarPrefs;
	providerPriorityOrder?: import("../../renderer/components/settings/multiconnector/types").LLMProvider[];
	// Failover chain entries (or providers) the person took out of the chain;
	// read by main/provider-failover.
	disabledAutoSwitchProviders?: string[];
	// Configuration pour providers custom/enterprise
	customProviderUrl?: string;
	customProviderApiKey?: string;
	/**
	 * When each secret key above got its current value (ISO 8601). Written by
	 * the main process only (settings-utils), never from what the renderer sends.
	 */
	credentialsSetAt?: import("../utils/secret-age").SecretDates;
	customProviderModels?: import("../constants/models").ProviderModel[];
	// Active view persistence (restore last view on app reload)
	activeView?: import("../../renderer/components/Sidebar").SidebarView;
	// Context Mesh — Cross-Project Intelligence
	contextMeshEnabled?: boolean;
	// Live Development Companion — Real-time pair programming
	liveCompanionEnabled?: boolean;
	// Agent Time Travel — Temporal debugger for AI agents
	agentTimeTravelEnabled?: boolean;
}

// WorkPilot AI Source Environment Configuration
export interface SourceEnvConfig {
	// Claude Authentication (required for ideation, roadmap generation, etc.)
	// Whether a token is set; the token itself never reaches the renderer
	hasClaudeToken: boolean;

	// Source path info
	sourcePath?: string;
	envExists: boolean;
}

export interface SourceEnvCheckResult {
	hasToken: boolean;
	sourcePath?: string;
	error?: string;
}

/**
 * Remote "needs you" channels. The tokens are not here: they are secret
 * settings (`globalNtfyAccessToken`, `globalTelegramBotToken`), encrypted at
 * rest and masked for the renderer.
 */
export interface NeedsYouSettings {
	ntfy?: {
		enabled: boolean;
		/** https://ntfy.sh when empty. */
		server?: string;
		/** The topic is a password on a public server: pick a long random one. */
		topic: string;
	};
	telegram?: {
		enabled: boolean;
		/** Your user id, from a private chat with the bot. */
		chatId: string;
		/** Let a "plan waiting" message carry an Approve button. */
		remoteApproval: boolean;
	};
}

/** What a test send reached: "off" when the channel is not configured. */
export interface NeedsYouTestResult {
	ntfy: "sent" | "failed" | "off";
	telegram: "sent" | "failed" | "off";
}
