/**
 * Project-related types
 */

import type { EngineTrio, TaskKind } from "./task";
import type { RemoteProvider } from "../utils/git-remote-provider";
import type { TestPlacementMode } from "./suite-placement";
import type { JiraMcpServer } from "../constants/jira";

export interface Project {
	id: string;
	name: string;
	path: string;
	autoBuildPath: string;
	settings: ProjectSettings;
	createdAt: Date;
	updatedAt: Date;
	/**
	 * Set on a project that lives on the WorkPilot server (server mode): its
	 * board is the server's, shared with the other members; `path` is only the
	 * app's read-only mirror of it. Absent on a project of this computer.
	 */
	remote?: RemoteProjectInfo;
}

/** What the app knows of a server project, as `/projects` lists it. */
export interface RemoteProjectInfo {
	repoUrl: string;
	defaultBranch: string;
	/** The caller's role on the project: viewer, member or owner. */
	role: "viewer" | "member" | "owner";
	/**
	 * The forge whose views the server relays for this project, as the server
	 * says (`server/forges.py`); absent from an older server.
	 */
	forge?: "github" | "gitlab" | null;
}

/** A shared view of a server project that follows the project's live stream. */
export type ServerLiveView = "roadmap" | "ideation" | "insights" | "context";

/**
 * What a teammate changed in a shared view of a server project: the view
 * reads itself again (`main/server-live-views.ts`).
 */
export interface ServerViewChange {
	projectId: string;
	view: ServerLiveView;
	/** Insights: the conversation that changed. */
	sessionId?: string;
	/** Context: only its memories may have changed (a run of the project ended). */
	memoriesOnly?: boolean;
}

export interface ProjectSettings {
	model: string;
	linearSync: boolean;
	linearTeamId?: string;
	notifications: NotificationSettings;
	/** Main branch name for worktree creation (default: auto-detected or 'main') */
	mainBranch?: string;
	/** Include CLAUDE.md instructions in agent system prompt (default: true) */
	useClaudeMd?: boolean;
	/** Enforce strict TDD (Red-Green-Refactor) when the agent implements tasks (default: false) */
	tddMode?: boolean;
	/** Run the verification loop after coding (launch, fix, drive, measure) (default: true) */
	verifyLoop?: boolean;
	/**
	 * The second engine that reads a finished task before its pull request
	 * (`cross_review/`). Absent means off; it must not be the build's provider.
	 */
	crossReview?: EngineTrio;
	/**
	 * ASP.NET Core Web APIs: write the spec's acceptance criteria as integration
	 * tests before any code, and make `dotnet test` the task's goal when they
	 * fail (`workflows/spec_by_example_phase.py`). Default: false.
	 */
	specByExample?: boolean;
	/** Maximum parallel tasks allowed (default: 3) */
	maxParallelTasks?: number;
	/**
	 * Where the long suites of this project's tasks run (`test_placement/`):
	 * `auto` (default) computes from the machine, `machine` or `ci` decide.
	 * A card's own `testPlacement` wins.
	 */
	testPlacement?: TestPlacementMode;
	/**
	 * Auto may push a task's branch without a pull request to run the forge's
	 * CI. Default: on when the project has a CI; `false` turns it off.
	 */
	testPlacementBranchPush?: boolean;
	/**
	 * Split a task whose plan is too big for one small pull request into
	 * several tasks (`apps/backend/task_split/`). On by default; the ceilings
	 * default to 400 changed lines and 25 files per pull request, and a task
	 * can set its own line ceiling (`splitMaxLines`) or opt out (`noSplit`).
	 */
	autoSplit?: AutoSplitSettings;
	/** Description utilisateur du projet (optionnel) */
	description?: string;
	/** Provider IA sélectionné (optionnel) */
	provider?: string;
	/**
	 * The AI account each provider runs on for this project's tasks
	 * (`ai-account-pins.ts`); a card's own pin wins. Absent = default account.
	 */
	aiAccounts?: import("./ai-accounts").AiAccountPins;
	/**
	 * Time ranges of this project's cards (agents, mix, manual): the team's
	 * scale and factors, all optional (`shared/utils/time-ranges.ts`).
	 */
	timeEstimates?: import("./time-ranges").TimeEstimateSettings;
}

/** The kinds of task the automatic split measures (the others stay whole). */
export type SplitKind = Exclude<TaskKind, "investigation" | "spike" | "run">;

export interface AutoSplitSettings {
	enabled?: boolean;
	/** Lines to review per pull request, by kind; a missing kind is the default. */
	maxLinesByKind?: Partial<Record<SplitKind, number>>;
	maxFiles?: number;
}

export interface NotificationSettings {
	onTaskComplete: boolean;
	onTaskFailed: boolean;
	onReviewNeeded: boolean;
	sound: boolean;
}

// ============================================
// Context Types (Project Index & Memories)
// ============================================

export interface ProjectIndex {
	project_root: string;
	project_type: "single" | "monorepo";
	services: Record<string, ServiceInfo>;
	infrastructure: InfrastructureInfo;
	conventions: ConventionsInfo;
}

export interface ServiceInfo {
	name: string;
	path: string;
	language?: string;
	framework?: string;
	type?:
		| "backend"
		| "frontend"
		| "worker"
		| "scraper"
		| "library"
		| "proxy"
		| "mobile"
		| "desktop"
		| "unknown";
	package_manager?: string;
	default_port?: number;
	entry_point?: string;
	key_directories?: Record<string, { path: string; purpose: string }>;
	dependencies?: string[];
	dev_dependencies?: string[];
	testing?: string;
	e2e_testing?: string;
	test_directory?: string;
	orm?: string;
	task_queue?: string;
	styling?: string;
	state_management?: string;
	build_tool?: string;
	// iOS/Swift specific
	apple_frameworks?: string[];
	spm_dependencies?: string[];
	dockerfile?: string;
	consumes?: string[];
	environment?: {
		detected_count: number;
		variables: Record<
			string,
			{
				type: string;
				sensitive: boolean;
				required: boolean;
			}
		>;
	};
	api?: {
		total_routes: number;
		routes: Array<{
			path: string;
			methods: string[];
			requires_auth?: boolean;
		}>;
	};
	database?: {
		total_models: number;
		model_names: string[];
		models: Record<
			string,
			{
				orm: string;
				fields: Record<string, unknown>;
			}
		>;
	};
	services?: {
		databases?: Array<{
			type?: string;
			client?: string;
		}>;
		email?: Array<{
			provider?: string;
			client?: string;
		}>;
		payments?: Array<{
			provider?: string;
			client?: string;
		}>;
		cache?: Array<{
			type?: string;
			client?: string;
		}>;
	};
	monitoring?: {
		metrics_endpoint?: string;
		metrics_type?: string;
		health_checks?: string[];
	};
}

export interface InfrastructureInfo {
	docker_compose?: string;
	docker_services?: string[];
	dockerfile?: string;
	docker_directory?: string;
	dockerfiles?: string[];
	ci?: string;
	ci_workflows?: string[];
	deployment?: string;
}

export interface ConventionsInfo {
	python_linting?: string;
	python_formatting?: string;
	js_linting?: string;
	formatting?: string;
	typescript?: boolean;
	git_hooks?: string;
}

export interface MemoryStatus {
	enabled: boolean;
	available: boolean;
	database?: string;
	dbPath?: string;
	reason?: string;
	/** A server project's memory: its own brain, kept on the server. */
	onServer?: boolean;
}

export interface MemoryState {
	initialized: boolean;
	database?: string;
	indices_built: boolean;
	created_at?: string;
	last_session?: number;
	episode_count: number;
	error_log: Array<{ timestamp: string; error: string }>;
}

export type MemoryType =
	| "session_insight"
	| "codebase_discovery"
	| "codebase_map"
	| "pattern"
	| "gotcha"
	| "task_outcome"
	| "pr_review"
	| "pr_finding"
	| "pr_pattern"
	| "pr_gotcha";

export interface MemoryEpisode {
	id: string;
	type: MemoryType;
	timestamp: string;
	content: string;
	session_number?: number;
	score?: number;
	/** The note's vault path: how the lifecycle actions name it. */
	path?: string;
	/** Pinned: no automatic removal (`brain/lifecycle/store.py`). */
	pinned?: boolean;
	/** Where the memory applies (a part of the code); empty: everywhere. */
	applies_to?: string;
	/** `false`: no trusted key signed its last change; kept from agents (`brain/lifecycle/provenance.py`). */
	verified?: boolean;
	// For PR reviews - extracted from content for quick access
	prNumber?: number;
	repo?: string;
	verdict?: "approve" | "request_changes" | "comment";
}

export interface ContextSearchResult {
	content: string;
	score: number;
	type: string;
	/** `false`: no trusted key signed its last change. */
	verified?: boolean;
}

export interface ProjectContextData {
	projectIndex: ProjectIndex | null;
	memoryStatus: MemoryStatus | null;
	memoryState: MemoryState | null;
	recentMemories: MemoryEpisode[];
	isLoading: boolean;
	error?: string;
}

// Environment Configuration for project .env files
export interface ProjectEnvConfig {
	// Claude Authentication
	claudeOAuthToken?: string;
	claudeAuthStatus: "authenticated" | "token_set" | "not_configured";
	// Indicates if the Claude token is from global settings (not project-specific)
	claudeTokenIsGlobal?: boolean;

	// Model Override
	autoBuildModel?: string;

	// Linear Integration
	linearEnabled: boolean;
	linearApiKey?: string;
	linearTeamId?: string;
	linearProjectId?: string;
	linearRealtimeSync?: boolean; // Enable real-time sync of new Linear tasks

	// GitHub Integration
	githubEnabled: boolean;
	githubToken?: string;
	githubRepo?: string; // Format: owner/repo
	/** A saved forge account (forge-accounts) whose token the project uses; "" = its own token. */
	githubAccountId?: string;
	githubAutoSync?: boolean; // Auto-sync issues on project load
	githubAuthMethod?: "oauth" | "pat"; // How the token was obtained

	// GitLab Integration
	gitlabEnabled: boolean;
	gitlabInstanceUrl?: string; // Default: https://gitlab.com, or self-hosted URL
	gitlabToken?: string;
	/** A saved GitLab account: its token and instance replace the project's. */
	gitlabAccountId?: string;
	gitlabProject?: string; // Format: group/project or numeric ID
	gitlabAutoSync?: boolean; // Auto-sync issues on project load
	gitlabAuthMethod?: "oauth" | "pat"; // How the token was obtained

	// Bitbucket Cloud Integration (main/ipc-handlers/bitbucket/env-config.ts)
	bitbucketEnabled?: boolean;
	bitbucketWorkspace?: string; // Workspace slug
	bitbucketRepo?: string; // Repository slug, `workspace/repo` or a clone URL
	bitbucketUsername?: string; // Atlassian account (Basic auth); empty = access token (Bearer)
	bitbucketToken?: string; // API token, app password or access token
	/** A saved Bitbucket account (Settings, Forge accounts); its username and token replace the two above. */
	bitbucketAccountId?: string;
	bitbucketAutoSync?: boolean;

	// Azure DevOps Integration
	azureDevOpsEnabled: boolean;
	azureDevOpsPat?: string; // Personal Access Token
	/** A saved Azure DevOps account: its PAT and organization replace the project's. */
	azureDevOpsAccountId?: string;
	azureDevOpsOrgUrl?: string; // Organization URL (e.g., https://dev.azure.com/your-org)
	azureDevOpsProject?: string; // Default project name
	azureDevOpsRepository?: string; // Repository name
	azureDevOpsAutoSync?: boolean; // Auto-sync work items on project load

	// Jira Integration
	jiraEnabled: boolean;
	jiraInstanceUrl?: string; // Jira Cloud instance URL (e.g., https://your-domain.atlassian.net)
	jiraEmail?: string; // Atlassian account email (Jira Cloud only)
	/** A Jira account saved for the app (Settings, Accounts): its address and token replace the fields above. */
	jiraAccountId?: string;
	/** Jira Cloud, Data Center / Server, or chosen from the address (`auto`, the default). */
	jiraDeployment?: "auto" | "cloud" | "datacenter";
	jiraApiToken?: string; // Jira API token
	jiraProjectKey?: string; // Jira project key (e.g., PROJ)
	/** Comment the issue with the PR link when its card's PR opens (on unless false). */
	jiraPrComment?: boolean;
	/** The Jira status id an issue moves to when its card's PR opens; "" leaves it. */
	jiraStatusOnPr?: string;
	/** The Jira status id an issue moves to when its card's PR is merged; "" leaves it. */
	jiraStatusOnMerge?: string;
	/** The agents' Jira MCP server (`apps/backend/core/jira_mcp.py`). */
	jiraMcpServer?: JiraMcpServer;
	/** Whether the agents' Jira MCP server may change Jira (read-only otherwise). */
	jiraMcpWrite?: boolean;

	// CI/CD pipeline loop (« Build rouge » — see ci-pipeline-service.ts)
	// Azure DevOps / GitHub / GitLab credentials are reused from the sections
	// above; only the provider choice, the loop knobs and Jenkins live here.
	cicdProvider?: "" | "azure" | "github" | "gitlab" | "bitbucket" | "jenkins" | "none"; // "" = auto-detect
	cicdAutoFix?: boolean; // default true: agent repairs red builds automatically
	cicdPollSeconds?: number; // default 60
	cicdJenkinsUrl?: string; // Jenkins base URL
	cicdJenkinsJob?: string; // Multibranch pipeline job name
	cicdJenkinsUser?: string; // User for basic auth (with API token)
	cicdJenkinsToken?: string; // Jenkins API token

	// Git/Worktree Settings
	defaultBranch?: string; // Base branch for worktree creation (e.g., 'main', 'develop')

	openaiApiKey?: string;
	// Indicates if the OpenAI key is from global settings (not project-specific)
	openaiKeyIsGlobal?: boolean;

	// UI Settings
	enableFancyUi: boolean;

	// MCP Server Configuration (per-project overrides)
	mcpServers?: {
		/** Context7 documentation lookup - default: true */
		context7Enabled?: boolean;
		/** Context7 API key - optional, raises the quota above anonymous */
		context7ApiKey?: string;
		/** Linear MCP integration - default: follows linearEnabled */
		linearMcpEnabled?: boolean;
		/** Electron desktop automation (QA only) - default: false */
		electronEnabled?: boolean;
		/** Puppeteer browser automation (QA only) - default: false */
		puppeteerEnabled?: boolean;
		/** Chrome DevTools MCP for browser automation (coder + QA) - default: false */
		chromeDevtoolsEnabled?: boolean;
	};

	// Token savings (rtk) — the CLI proxy that condenses command output before
	// an agent reads it. Not an MCP server: it is a binary on the machine, and
	// a project that does not have it simply behaves as it always did.
	tokenSavings?: {
		/**
		 * Route agent shell commands through rtk - default: true.
		 * Costs nothing when rtk is not installed.
		 */
		rtkEnabled?: boolean;
		/**
		 * Also condense the captures WorkPilot itself puts in a prompt
		 * (a diff handed to a reviewer, for instance) - default: true.
		 * Separate from the switch above because it changes what a WorkPilot
		 * code path receives, not only what a model reads.
		 */
		rtkModelFacing?: boolean;
	};

	// UI/UX design intelligence (ui-ux-pro-max). Not an MCP toggle either: the
	// server it offers is decided per task, by whether the task touches the
	// interface. These two switches decide whether it may run at all, and
	// whether a generated design system is written into the worktree.
	uiux?: {
		/** Use ui-ux-pro-max on UI tasks - default: true. Backend tasks never pay for it. */
		enabled?: boolean;
		/** Write `design-system/<project>/MASTER.md` when the project has none - default: true. */
		persistMaster?: boolean;
	};

	// Captures of a task for its pull request (`apps/backend/pr_captures/`,
	// docs/architecture/pr-captures.md). The CAPTURES_* keys of this file.
	captures?: ProjectCapturesConfig;

	// Channel Notifications (task done → PR ready announcement)
	// Microsoft Teams
	teamsNotificationsEnabled?: boolean;
	teamsWebhookUrl?: string; // Incoming Webhook URL from Teams channel connector
	// Slack
	slackNotificationsEnabled?: boolean;
	slackWebhookUrl?: string; // Slack Incoming Webhook URL
	// Discord
	discordNotificationsEnabled?: boolean;
	discordWebhookUrl?: string; // Discord channel webhook URL
	// Google Chat
	googleChatNotificationsEnabled?: boolean;
	googleChatWebhookUrl?: string; // Google Chat space webhook URL
	// Generic webhook (flat JSON POST)
	notifyWebhookEnabled?: boolean;
	notifyWebhookUrl?: string;
	/** Also announce a memory conflict a teammate's sync queued (`WORKPILOT_MEMORY_CONFLICT_NOTIFY`). */
	memoryConflictNotify?: boolean;

	// Per-agent MCP overrides (add/remove MCPs from specific agents)
	agentMcpOverrides?: AgentMcpOverrides;

	// Custom MCP servers defined by the user
	customMcpServers?: CustomMcpServer[];
}

/**
 * Per-agent MCP override configuration.
 * Stored in .workpilot/.env as AGENT_MCP_<agent>_ADD and AGENT_MCP_<agent>_REMOVE
 */
export interface AgentMcpOverride {
	/** MCP servers to add beyond the agent's defaults */
	add?: string[];
	/** MCP servers to remove from the agent's defaults */
	remove?: string[];
}

/**
 * Map of agent type to their MCP overrides.
 * Agent types match backend AGENT_CONFIGS keys (e.g., 'planner', 'coder', 'qa_reviewer')
 */
export interface AgentMcpOverrides {
	[agentType: string]: AgentMcpOverride;
}

/**
 * Custom MCP server configuration.
 * Users can add command-based (npx/npm) or HTTP-based servers.
 */
export interface CustomMcpServer {
	/** Unique identifier (used for agent overrides: AGENT_MCP_<agent>_ADD=myserver) */
	id: string;
	/** Display name shown in UI */
	name: string;
	/** Server type */
	type: "command" | "http";
	/** Command to execute (for type: 'command'). e.g., 'npx', 'npm', 'node' */
	command?: string;
	/** Arguments for the command (for type: 'command'). e.g., ['-y', 'my-mcp-server'] */
	args?: string[];
	/**
	 * Environment of the process (for type: 'command'), e.g. the API key a
	 * catalog server reads. The backend refuses loader variables (PATH,
	 * NODE_OPTIONS, LD_*…): see `core.client._valid_mcp_server_env`.
	 */
	env?: Record<string, string>;
	/** HTTP URL (for type: 'http'). e.g., 'https://mcp.example.com/mcp' */
	url?: string;
	/** HTTP headers (for type: 'http'). e.g., { "Authorization": "Bearer ..." } */
	headers?: Record<string, string>;
	/** Optional description shown in UI */
	description?: string;
	/**
	 * Run in the OS sandbox with only these hosts on the network, plus the
	 * registry its launcher installs from (type 'command' only). The main
	 * writes it when the project's MCP policy has `confineBelow`; the backend
	 * never starts the server another way (`core/mcp_confinement.py`).
	 */
	confine?: McpServerConfinement;
}

/** The network a confined custom MCP server may reach. */
export interface McpServerConfinement {
	/** `api.example.com`, `*.example.com`, or a local `127.0.0.1:5432`; 32 at most. */
	hosts: string[];
}

/**
 * MCP server health check status.
 */
export type McpHealthStatus =
	| "healthy"
	| "unhealthy"
	| "needs_auth"
	| "unknown"
	| "checking";

/**
 * Result of a quick health check for a custom MCP server.
 */
export interface McpHealthCheckResult {
	/** Server ID */
	serverId: string;
	/** Health status */
	status: McpHealthStatus;
	/** HTTP status code (for HTTP servers) */
	statusCode?: number;
	/** Human-readable message */
	message?: string;
	/** Response time in milliseconds */
	responseTime?: number;
	/** Timestamp of the check */
	checkedAt: string;
}

/**
 * Result of a full MCP connection test.
 */
export interface McpTestConnectionResult {
	/** Server ID */
	serverId: string;
	/** Whether the connection was successful */
	success: boolean;
	/** Human-readable message */
	message: string;
	/** Detailed error if any */
	error?: string;
	/** List of tools discovered (for successful connections) */
	tools?: string[];
	/** Response time in milliseconds */
	responseTime?: number;
	/** Not tested: the server runs confined, started only by an agent (#369 lot 5). */
	confined?: boolean;
}

// WorkPilot AI Initialization Types
export interface AutoBuildVersionInfo {
	isInitialized: boolean;
	updateAvailable: boolean; // Always false - .workpilot only contains data, no code to update
}

/**
 * Why an initialization could not proceed, as a value the UI can branch on.
 *
 * The message alone was not enough: two of these — a folder that is not a git
 * repository, and one with no commit yet — are one click away from being
 * fixed, and the settings screen was reduced to printing an English sentence
 * because it could not tell them from the reasons it cannot fix.
 */
export type InitializationBlocker =
	| "path-missing"
	| "not-a-git-repo"
	| "no-commits"
	| "already-initialized"
	/** Git has no author name/email, so the first commit cannot be made. */
	| "git-identity-missing";

export interface InitializationResult {
	success: boolean;
	error?: string;
	blocker?: InitializationBlocker;
}

export interface GitStatus {
	isGitRepo: boolean;
	hasCommits: boolean;
	currentBranch: string | null;
	error?: string;
}

export interface RepoProviderDetectionResult {
	provider: RemoteProvider;
	remoteName?: string;
	remoteUrl?: string;
}

export interface CreateProjectFolderResult {
	path: string;
	name: string;
	gitInitialized: boolean;
}

// File Explorer Types
export interface FileNode {
	path: string;
	name: string;
	isDirectory: boolean;
}

/**
 * A single match returned by the recursive project path search used to power
 * file-path autocomplete inputs. `relativePath` is POSIX-style (forward
 * slashes) and relative to the project root, matching how paths are typed
 * into the agent inputs (e.g. `src/connectors/jira/connector.py`).
 */
export interface FileSearchResult {
	relativePath: string;
	name: string;
	isDirectory: boolean;
}

/** The team's captures settings, as `pr_captures/settings.py` reads them. */
export interface ProjectCapturesConfig {
	/** `CAPTURES_MODE`: `auto` (a screen is touched), `always`, `never`. */
	mode?: "auto" | "always" | "never";
	/** `CAPTURES_COMPARE`: take the "before" on the base branch - default: true. */
	compare?: boolean;
	/** `CAPTURES_MASK`: replace personal data with fakes - default: true. */
	mask?: boolean;
	/** `CAPTURES_MASK_SELECTORS`: extra CSS selectors, comma-separated. */
	maskSelectors?: string;
	/** `CAPTURES_PUBLISH`: `auto`, `review`, `never`. */
	publish?: "auto" | "review" | "never";
	/** `CAPTURES_PUBLISH_UNCHECKED`: publish a capture no pass could check - default: false. */
	publishUnchecked?: boolean;
	/** `CAPTURES_RETENTION_DAYS`: 0 keeps them; default 30. */
	retentionDays?: number;
	/** `CAPTURES_BRANCH`: the images' branch on GitHub, GitLab, Bitbucket. */
	branch?: string;
}
