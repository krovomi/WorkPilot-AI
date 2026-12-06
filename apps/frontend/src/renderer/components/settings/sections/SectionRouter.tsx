import { useTranslation } from "react-i18next";
import type {
	AutoBuildVersionInfo,
	AzureDevOpsSyncStatus,
	GitHubSyncStatus,
	GitLabSyncStatus,
	InitializationBlocker,
	LinearSyncStatus,
	Project,
	ProjectEnvConfig,
	ProjectSettings as ProjectSettingsType,
} from "../../../../shared/types";
import { GeneralSettings } from "../../project-settings/GeneralSettings";
import { CapturesSettings } from "../CapturesSettings";
import { InitializationGuard } from "../common/InitializationGuard";
import { AutomationsIntegration } from "../integrations/AutomationsIntegration";
import { BoardMcpIntegration } from "../integrations/BoardMcpIntegration";
import { AzureDevOpsIntegration } from "../integrations/AzureDevOpsIntegration";
import { BitbucketIntegration } from "../integrations/BitbucketIntegration";
import { ChannelNotificationsIntegration } from "../integrations/ChannelNotificationsIntegration";
import { CICDPipelineIntegration } from "../integrations/CICDPipelineIntegration";
import { GitHubIntegration } from "../integrations/GitHubIntegration";
import { GitLabIntegration } from "../integrations/GitLabIntegration";
import { FigmaIntegration } from "../integrations/FigmaIntegration";
import { JiraIntegration } from "../integrations/JiraIntegration";
import { LinearIntegration } from "../integrations/LinearIntegration";
import type { ProjectSettingsSection } from "../ProjectSettingsContent";
import { SettingsSection } from "../SettingsSection";
import { TimeEstimatesSettings } from "../time-estimates/TimeEstimatesSettings";

interface SectionRouterProps {
	activeSection: ProjectSettingsSection;
	project: Project;
	settings: ProjectSettingsType;
	setSettings: React.Dispatch<React.SetStateAction<ProjectSettingsType>>;
	versionInfo: AutoBuildVersionInfo | null;
	isCheckingVersion: boolean;
	isUpdating: boolean;
	envConfig: ProjectEnvConfig | null;
	isLoadingEnv: boolean;
	envError: string | null;
	updateEnvConfig: (updates: Partial<ProjectEnvConfig>) => void;
	showLinearKey: boolean;
	setShowLinearKey: React.Dispatch<React.SetStateAction<boolean>>;
	showGitHubToken: boolean;
	setShowGitHubToken: React.Dispatch<React.SetStateAction<boolean>>;
	gitHubConnectionStatus: GitHubSyncStatus | null;
	isCheckingGitHub: boolean;
	showGitLabToken: boolean;
	setShowGitLabToken: React.Dispatch<React.SetStateAction<boolean>>;
	gitLabConnectionStatus: GitLabSyncStatus | null;
	isCheckingGitLab: boolean;
	linearConnectionStatus: LinearSyncStatus | null;
	isCheckingLinear: boolean;
	showAzureDevOpsToken: boolean;
	setShowAzureDevOpsToken: React.Dispatch<React.SetStateAction<boolean>>;
	azureDevOpsConnectionStatus: AzureDevOpsSyncStatus | null;
	isCheckingAzureDevOps: boolean;
	initBlocker: InitializationBlocker | null;
	isRepairingGit: boolean;
	handleInitialize: () => Promise<void>;
	handleRepairGit: (identity?: { name: string; email: string }) => Promise<void>;
	onOpenLinearImport: () => void;
	onOpenAzureDevOpsImport: () => void;
}

/**
 * Routes to the appropriate settings section based on activeSection.
 * Handles initialization guards and section-specific configurations.
 */
export function SectionRouter({
	activeSection,
	project,
	settings,
	setSettings,
	versionInfo,
	isCheckingVersion,
	isUpdating,
	envConfig,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: parameter kept for API compatibility
	isLoadingEnv,
	// biome-ignore lint/correctness/noUnusedFunctionParameters: parameter kept for API compatibility
	envError,
	updateEnvConfig,
	showLinearKey,
	setShowLinearKey,
	showGitHubToken,
	setShowGitHubToken,
	gitHubConnectionStatus,
	isCheckingGitHub,
	showGitLabToken,
	setShowGitLabToken,
	gitLabConnectionStatus,
	isCheckingGitLab,
	linearConnectionStatus,
	isCheckingLinear,
	showAzureDevOpsToken,
	setShowAzureDevOpsToken,
	azureDevOpsConnectionStatus,
	isCheckingAzureDevOps,
	initBlocker,
	isRepairingGit,
	handleInitialize,
	handleRepairGit,
	onOpenLinearImport,
	onOpenAzureDevOpsImport,
}: SectionRouterProps) {
	const { t } = useTranslation("settings");

	switch (activeSection) {
		case "general":
			return (
				<SettingsSection
					title={t("projectSections.general.title")}
					description={t("projectSections.general.configureFor", {
						projectName: project.name,
					})}
				>
					<GeneralSettings
						project={project}
						settings={settings}
						setSettings={setSettings}
						versionInfo={versionInfo}
						isCheckingVersion={isCheckingVersion}
						isUpdating={isUpdating}
						initBlocker={initBlocker}
						isRepairingGit={isRepairingGit}
						handleInitialize={handleInitialize}
						handleRepairGit={handleRepairGit}
					/>
				</SettingsSection>
			);

		case "captures":
			return (
				<SettingsSection
					title={t("captures.title")}
					description={t("captures.description")}
				>
					<InitializationGuard
						initialized={!!project.autoBuildPath}
						title={t("captures.title")}
						description={t("captures.description")}
					>
						<CapturesSettings
							envConfig={envConfig}
							updateEnvConfig={updateEnvConfig}
						/>
					</InitializationGuard>
				</SettingsSection>
			);

		case "time-estimates":
			return (
				<SettingsSection title={t("timeEstimates.title")} description={t("timeEstimates.description")}>
					<TimeEstimatesSettings project={project} settings={settings} setSettings={setSettings} />
				</SettingsSection>
			);

		case "linear":
			return (
				<SettingsSection
					title={t("projectSections.linear.integrationTitle")}
					description={t("projectSections.linear.integrationDescription")}
				>
					<InitializationGuard
						initialized={!!project.autoBuildPath}
						title={t("projectSections.linear.integrationTitle")}
						description={t("projectSections.linear.syncDescription")}
					>
						<LinearIntegration
							envConfig={envConfig}
							updateEnvConfig={updateEnvConfig}
							showLinearKey={showLinearKey}
							setShowLinearKey={setShowLinearKey}
							linearConnectionStatus={linearConnectionStatus}
							isCheckingLinear={isCheckingLinear}
							onOpenLinearImport={onOpenLinearImport}
						/>
					</InitializationGuard>
				</SettingsSection>
			);

		case "github":
			return (
				<SettingsSection
					title={t("projectSections.github.integrationTitle")}
					description={t("projectSections.github.integrationDescription")}
				>
					<InitializationGuard
						initialized={!!project.autoBuildPath}
						title={t("projectSections.github.integrationTitle")}
						description={t("projectSections.github.syncDescription")}
					>
						<GitHubIntegration
							envConfig={envConfig}
							updateEnvConfig={updateEnvConfig}
							showGitHubToken={showGitHubToken}
							setShowGitHubToken={setShowGitHubToken}
							gitHubConnectionStatus={gitHubConnectionStatus}
							isCheckingGitHub={isCheckingGitHub}
							projectPath={project.path}
							projectId={project.id}
							settings={settings}
							setSettings={setSettings}
						/>
					</InitializationGuard>
				</SettingsSection>
			);

		case "gitlab":
			return (
				<SettingsSection
					title={t("projectSections.gitlab.integrationTitle")}
					description={t("projectSections.gitlab.integrationDescription")}
				>
					<InitializationGuard
						initialized={!!project.autoBuildPath}
						title={t("projectSections.gitlab.integrationTitle")}
						description={t("projectSections.gitlab.syncDescription")}
					>
						<GitLabIntegration
							envConfig={envConfig}
							updateEnvConfig={updateEnvConfig}
							showGitLabToken={showGitLabToken}
							setShowGitLabToken={setShowGitLabToken}
							gitLabConnectionStatus={gitLabConnectionStatus}
							isCheckingGitLab={isCheckingGitLab}
							projectPath={project.path}
							projectId={project.id}
							settings={settings}
							setSettings={setSettings}
						/>
					</InitializationGuard>
				</SettingsSection>
			);

		case "bitbucket":
			return (
				<SettingsSection
					title={t("bitbucket:settings.title")}
					description={t("bitbucket:settings.description")}
				>
					<InitializationGuard
						initialized={!!project.autoBuildPath}
						title={t("bitbucket:settings.title")}
						description={t("bitbucket:settings.description")}
					>
						<BitbucketIntegration
							projectId={project.id}
							projectPath={project.path}
							envConfig={envConfig}
							updateEnvConfig={updateEnvConfig}
						/>
					</InitializationGuard>
				</SettingsSection>
			);

		case "azure-devops":
			return (
				<SettingsSection
					title={t("settings:azureDevOps.integrationTitle")}
					description={t("settings:azureDevOps.integrationDescription")}
				>
					<InitializationGuard
						initialized={!!project.autoBuildPath}
						title={t("settings:azureDevOps.integrationTitle")}
						description={t("settings:azureDevOps.enableDescription")}
					>
						<AzureDevOpsIntegration
							projectId={project.id}
							envConfig={envConfig}
							updateEnvConfig={updateEnvConfig}
							showAzureDevOpsPat={showAzureDevOpsToken}
							setShowAzureDevOpsPat={setShowAzureDevOpsToken}
							azureDevOpsConnectionStatus={azureDevOpsConnectionStatus}
							isCheckingAzureDevOps={isCheckingAzureDevOps}
							onOpenAzureDevOpsImport={onOpenAzureDevOpsImport}
						/>
					</InitializationGuard>
				</SettingsSection>
			);

		case "cicd":
			return (
				<SettingsSection
					title={t("cicd.title")}
					description={t("cicd.description")}
				>
					<InitializationGuard
						initialized={!!project.autoBuildPath}
						title={t("cicd.title")}
						description={t("cicd.initGuardDescription")}
					>
						<CICDPipelineIntegration
							envConfig={envConfig}
							updateEnvConfig={updateEnvConfig}
						/>
					</InitializationGuard>
				</SettingsSection>
			);

		case "automations":
			return (
				<SettingsSection
					title={t("automations.title")}
					description={t("automations.description")}
				>
					<InitializationGuard
						initialized={!!project.autoBuildPath}
						title={t("automations.title")}
						description={t("automations.description")}
					>
						<AutomationsIntegration projectId={project.id} />
					</InitializationGuard>
				</SettingsSection>
			);

		case "board-mcp":
			return (
				<SettingsSection
					title={t("boardMcp.title")}
					description={t("boardMcp.description")}
				>
					{project.remote ? (
						<p className="text-sm text-muted-foreground">
							{t("boardMcp.errors.server_project")}
						</p>
					) : (
						<BoardMcpIntegration projectId={project.id} />
					)}
				</SettingsSection>
			);

		case "jira":
			return (
				<SettingsSection
					title={t("jira.title")}
					description={t("jira.description")}
				>
					<InitializationGuard
						initialized={!!project.autoBuildPath}
						title={t("jira.title")}
						description={t("settings:jira.initGuardDescription")}
					>
						<JiraIntegration
							projectId={project.id}
							envConfig={envConfig}
							updateEnvConfig={updateEnvConfig}
							showJiraToken={showAzureDevOpsToken}
							setShowJiraToken={setShowAzureDevOpsToken}
						/>
					</InitializationGuard>
				</SettingsSection>
			);

		case "figma":
			return (
				<SettingsSection
					title={t("integrations.figma.title")}
					description={t("integrations.figma.subtitle")}
				>
					<InitializationGuard
						initialized={!!project.autoBuildPath}
						title={t("integrations.figma.title")}
						description={t("integrations.figma.subtitle")}
					>
						<FigmaIntegration projectId={project.id} />
					</InitializationGuard>
				</SettingsSection>
			);

		case "teams":
			return (
				<SettingsSection
					title={t("settings:channelNotifications.title")}
					description={t("settings:channelNotifications.description")}
				>
					<InitializationGuard
						initialized={!!project.autoBuildPath}
						title={t("settings:channelNotifications.title")}
						description={t("settings:channelNotifications.initGuardDescription")}
					>
						<ChannelNotificationsIntegration
							projectId={project.id}
							envConfig={envConfig}
							updateEnvConfig={updateEnvConfig}
						/>
					</InitializationGuard>
				</SettingsSection>
			);

		default:
			return null;
	}
}
