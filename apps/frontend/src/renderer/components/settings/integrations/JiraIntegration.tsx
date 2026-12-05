import {
	AlertCircle,
	CheckCircle2,
	ExternalLink,
	Eye,
	EyeOff,
	Loader2,
	RefreshCw,
} from "lucide-react";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { isJiraDeployment, type JiraDeployment, resolvedJiraDeployment } from "../../../../shared/constants/jira";
import type { ProjectEnvConfig } from "../../../../shared/types";
import { jiraErrorText } from "../../../lib/jira-errors";
import { GUIDE_ANCHORS } from "../../guided-tour/anchors";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { NativeSelect } from "../../ui/native-select";
import { Separator } from "../../ui/separator";
import { Switch } from "../../ui/switch";
import { ForgeAccountPicker } from "./ForgeAccountPicker";
import { JiraWriteBackSettings } from "./JiraWriteBackSettings";

interface JiraSyncStatus {
	connected: boolean;
	instanceUrl?: string;
	projectKey?: string;
	issueCount?: number;
	lastSyncedAt?: string;
	error?: string;
}

const DEPLOYMENT_LABELS: Record<JiraDeployment, string> = {
	auto: "jira.deploymentAuto",
	cloud: "jira.deploymentCloud",
	datacenter: "jira.deploymentDatacenter",
};

/**
 * Jira integration settings component.
 * Manages Jira instance URL, deployment (Cloud or Data Center / Server),
 * email (Cloud only), token, and project configuration.
 *
 * Connects to the backend JIRA connector at src/connectors/jira/.
 */
export function JiraIntegration({
	projectId,
	envConfig,
	updateEnvConfig,
	showJiraToken,
	setShowJiraToken,
}: {
	/** Lets the main process test with the stored token: the field only holds its mask. */
	readonly projectId?: string;
	readonly envConfig: ProjectEnvConfig | null;
	readonly updateEnvConfig: (updates: Partial<ProjectEnvConfig>) => void;
	readonly showJiraToken: boolean;
	readonly setShowJiraToken: React.Dispatch<React.SetStateAction<boolean>>;
}) {
	const { t } = useTranslation(["settings", "common"]);
	const [isTestingConnection, setIsTestingConnection] = useState(false);
	const [connectionStatus, setConnectionStatus] =
		useState<JiraSyncStatus | null>(null);

	// Guard: don't render until envConfig is loaded (matches AzureDevOpsIntegration pattern)
	if (!envConfig) {
		return null;
	}

	const jiraEnabled = envConfig.jiraEnabled ?? false;
	const jiraInstanceUrl = envConfig.jiraInstanceUrl ?? "";
	const jiraEmail = envConfig.jiraEmail ?? "";
	const jiraApiToken = envConfig.jiraApiToken ?? "";
	const jiraProjectKey = envConfig.jiraProjectKey ?? "";
	const jiraDeployment: JiraDeployment = envConfig.jiraDeployment ?? "auto";
	// Data Center reads a personal access token alone; Cloud also needs the e-mail.
	const isCloud = resolvedJiraDeployment(jiraInstanceUrl, jiraDeployment) === "cloud";
	// A saved Jira account brings its address, instance type, e-mail and token.
	const jiraAccountId = envConfig.jiraAccountId ?? "";
	const usesAccount = Boolean(jiraAccountId);
	const canTest = usesAccount || Boolean(jiraInstanceUrl && (!isCloud || jiraEmail) && jiraApiToken);

	const handleTestConnection = async () => {
		setIsTestingConnection(true);
		setConnectionStatus(null);

		// The button stays disabled until the three required fields are filled.
		try {
			// The bridge is `testJiraConnection` (preload/api/modules/jira-api.ts).
			// This used to call `jiraTestConnection` — a name only `window.d.ts`
			// ever declared — so the guard never matched and the fallback branch
			// reported `connected: true` on three filled fields, without once
			// contacting Jira. Announcing a connection nobody tested is worse
			// than announcing a failure.
			const test = globalThis.electronAPI?.testJiraConnection;
			if (typeof test !== "function") {
				setConnectionStatus({
					connected: false,
					error: t("jira.bridgeUnavailable", { ns: "settings" }),
				});
				return;
			}

			// The token field holds the mask unless a new token was typed: the
			// main process then tests with the project's stored token.
			const result = await test({
				projectId,
				instanceUrl: jiraInstanceUrl,
				email: jiraEmail,
				apiToken: jiraApiToken,
				projectKey: jiraProjectKey,
				deployment: jiraDeployment,
				...(usesAccount ? { accountId: jiraAccountId } : {}),
			});
			const status = result.data || { connected: false, error: result.error };
			setConnectionStatus({ ...status, error: jiraErrorText(status.error, t) });
		} catch (err) {
			setConnectionStatus({
				connected: false,
				error: err instanceof Error ? err.message : String(err),
			});
		} finally {
			setIsTestingConnection(false);
		}
	};

	return (
		<div className="space-y-6">
			{/* Enable/Disable Toggle */}
			<div className="flex items-center justify-between">
				<div className="space-y-0.5">
					<Label className="text-sm font-medium">
						{t("jira.enable", { ns: "settings" })}
					</Label>
					<p className="text-xs text-muted-foreground">
						{t("jira.enableDescription", { ns: "settings" })}
					</p>
				</div>
				<Switch
					aria-label={t("jira.enable", { ns: "settings" })}
					data-guide={GUIDE_ANCHORS.jira.enable}
					checked={jiraEnabled}
					onCheckedChange={(checked) =>
						updateEnvConfig({ jiraEnabled: checked })
					}
				/>
			</div>

			{jiraEnabled && (
				<>
					<Separator />

					{/* A saved Jira account of the app, or this project's own settings */}
					<ForgeAccountPicker
						forge="jira"
						value={jiraAccountId}
						onChange={(accountId) => updateEnvConfig({ jiraAccountId: accountId })}
					/>

					{!usesAccount && (
						<>
							{/* Instance URL */}
							<div className="space-y-2">
								<Label htmlFor="jira-url" className="text-sm">
									{t("jira.instanceUrl", { ns: "settings" })}{" "}
									<span className="text-destructive">
										{t("jira.required", { ns: "settings" })}
									</span>
								</Label>
								<Input
									id="jira-url"
									data-guide={GUIDE_ANCHORS.jira.instanceUrl}
									type="url"
									value={jiraInstanceUrl}
									onChange={(e) =>
										updateEnvConfig({ jiraInstanceUrl: e.target.value })
									}
									placeholder={t("jira.instanceUrlPlaceholder", { ns: "settings" })}
									className="font-mono text-sm"
								/>
								<p className="text-xs text-muted-foreground">
									{t("jira.instanceUrlDescription", { ns: "settings" })}
								</p>
							</div>

							{/* Deployment */}
							<div className="space-y-2">
								<Label htmlFor="jira-deployment" className="text-sm">
									{t("jira.deployment", { ns: "settings" })}
								</Label>
								<NativeSelect
									id="jira-deployment"
									value={jiraDeployment}
									onChange={(e) => {
										if (isJiraDeployment(e.target.value)) {
											updateEnvConfig({ jiraDeployment: e.target.value });
										}
									}}
									className="w-full"
								>
									{(Object.keys(DEPLOYMENT_LABELS) as JiraDeployment[]).map((value) => (
										<option key={value} value={value}>
											{t(DEPLOYMENT_LABELS[value], { ns: "settings" })}
										</option>
									))}
								</NativeSelect>
								<p className="text-xs text-muted-foreground">
									{jiraDeployment === "auto" && jiraInstanceUrl
										? t("jira.deploymentDetected", {
												ns: "settings",
												deployment: t(DEPLOYMENT_LABELS[isCloud ? "cloud" : "datacenter"], { ns: "settings" }),
											})
										: t("jira.deploymentDescription", { ns: "settings" })}
								</p>
							</div>

							{/* Email (Jira Cloud only) */}
							{isCloud && (
							<div className="space-y-2">
								<Label htmlFor="jira-email" className="text-sm">
									{t("jira.email", { ns: "settings" })}{" "}
									<span className="text-destructive">
										{t("jira.required", { ns: "settings" })}
									</span>
								</Label>
								<Input
									id="jira-email"
									data-guide={GUIDE_ANCHORS.jira.email}
									type="email"
									value={jiraEmail}
									onChange={(e) => updateEnvConfig({ jiraEmail: e.target.value })}
									placeholder={t("jira.emailPlaceholder", { ns: "settings" })}
									className="text-sm"
								/>
								<p className="text-xs text-muted-foreground">
									{t("jira.emailDescription", { ns: "settings" })}
								</p>
							</div>
							)}

							{/* API Token */}
							<div className="space-y-2">
								<Label htmlFor="jira-token" className="text-sm">
									{t(isCloud ? "jira.apiToken" : "jira.personalToken", { ns: "settings" })}{" "}
									<span className="text-destructive">
										{t("jira.required", { ns: "settings" })}
									</span>
								</Label>
								<div className="flex gap-2">
									<div className="relative flex-1">
										<Input
											id="jira-token"
											data-guide={GUIDE_ANCHORS.jira.token}
											type={showJiraToken ? "text" : "password"}
											value={jiraApiToken}
											onChange={(e) =>
												updateEnvConfig({ jiraApiToken: e.target.value })
											}
											placeholder={t(isCloud ? "jira.apiTokenPlaceholder" : "jira.personalTokenPlaceholder", {
												ns: "settings",
											})}
											className="pr-10 font-mono text-sm"
										/>
										<button
											type="button"
											onClick={() => setShowJiraToken(!showJiraToken)}
											aria-label={t(
												showJiraToken
													? "common:accessibility.hideSecretAriaLabel"
													: "common:accessibility.showSecretAriaLabel",
											)}
											className="absolute right-2 top-1/2 -translate-y-1/2 text-muted-foreground hover:text-foreground"
										>
											{showJiraToken ? (
												<EyeOff className="h-4 w-4" />
											) : (
												<Eye className="h-4 w-4" />
											)}
										</button>
									</div>
								</div>
								{isCloud ? (
									<>
										<p className="text-xs text-muted-foreground">
											{t("jira.apiTokenDescription", { ns: "settings" })}{" "}
											<a
												href="https://id.atlassian.com/manage-profile/security/api-tokens"
												target="_blank"
												rel="noopener noreferrer"
												className="text-primary hover:underline inline-flex items-center gap-0.5"
											>
												{t("jira.apiTokenLink", { ns: "settings" })}
												<ExternalLink className="h-3 w-3" />
											</a>
										</p>
										<p className="text-xs text-muted-foreground">
											{t("jira.apiTokenExpiry", { ns: "settings" })}
										</p>
							</>
						) : (
							<p className="text-xs text-muted-foreground">
								{t("jira.personalTokenDescription", { ns: "settings" })}
							</p>
						)}
					</div>

						</>
					)}

					{/* Project Key */}
					<div className="space-y-2">
						<Label htmlFor="jira-project" className="text-sm">
							{t("jira.projectKey", { ns: "settings" })}
						</Label>
						<Input
							id="jira-project"
							data-guide={GUIDE_ANCHORS.jira.projectKey}
							value={jiraProjectKey}
							onChange={(e) =>
								updateEnvConfig({ jiraProjectKey: e.target.value })
							}
							placeholder={t("jira.projectKeyPlaceholder", { ns: "settings" })}
							className="font-mono text-sm uppercase"
						/>
						<p className="text-xs text-muted-foreground">
							{t("jira.projectKeyDescription", { ns: "settings" })}
						</p>
					</div>

					<Separator />

					{/* Test Connection */}
					<div className="space-y-3">
						<Button
							size="sm"
							variant="outline"
							onClick={handleTestConnection}
							disabled={isTestingConnection || !canTest}
							className="gap-2"
						>
							{isTestingConnection ? (
								<Loader2 className="h-4 w-4 animate-spin" />
							) : (
								<RefreshCw className="h-4 w-4" />
							)}
							{t("jira.testConnection", { ns: "settings" })}
						</Button>

						{/* Connection Status */}
						{connectionStatus && (
							<div
								className={`rounded-lg border p-3 ${
									connectionStatus.connected
										? "border-success/30 bg-success/5"
										: "border-destructive/30 bg-destructive/5"
								}`}
							>
								<div className="flex items-center gap-2">
									{connectionStatus.connected ? (
										<CheckCircle2 className="h-4 w-4 text-success" />
									) : (
										<AlertCircle className="h-4 w-4 text-destructive" />
									)}
									<span
										className={`text-sm font-medium ${
											connectionStatus.connected
												? "text-success"
												: "text-destructive"
										}`}
									>
										{connectionStatus.connected
											? t("jira.connected", { ns: "settings" })
											: t("jira.connectionFailed", { ns: "settings" })}
									</span>
								</div>
								{connectionStatus.connected && connectionStatus.instanceUrl && (
									<p className="text-xs text-muted-foreground mt-1">
										{t("settings:jira.instanceLabel", {
											url: connectionStatus.instanceUrl,
										})}
										{connectionStatus.projectKey &&
											t("settings:jira.projectSuffix", {
												project: connectionStatus.projectKey,
											})}
									</p>
								)}
								{connectionStatus.error && (
									<p className="text-xs text-destructive mt-1">
										{connectionStatus.error}
									</p>
								)}
							</div>
						)}
					</div>

					<JiraWriteBackSettings
						projectId={projectId}
						envConfig={envConfig}
						updateEnvConfig={updateEnvConfig}
					/>
				</>
			)}
		</div>
	);
}
