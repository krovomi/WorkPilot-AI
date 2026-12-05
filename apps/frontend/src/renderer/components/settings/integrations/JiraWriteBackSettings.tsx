import { Loader2, RefreshCw } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import {
	isJiraMcpServer,
	isJiraStatusId,
	type JiraMcpServer,
	type JiraProjectStatus,
	resolvedJiraDeployment,
} from "../../../../shared/constants/jira";
import type { ProjectEnvConfig } from "../../../../shared/types";
import { jiraErrorText } from "../../../lib/jira-errors";
import { Button } from "../../ui/button";
import { Label } from "../../ui/label";
import { NativeSelect } from "../../ui/native-select";
import { Separator } from "../../ui/separator";
import { Switch } from "../../ui/switch";

const MCP_LABELS: Record<JiraMcpServer, string> = {
	auto: "jira.writeBack.mcpAuto",
	official: "jira.writeBack.mcpOfficial",
	community: "jira.writeBack.mcpCommunity",
	off: "jira.writeBack.mcpOff",
};

/** The status a select shows: one of the project's, or the stored id until they are read. */
function StatusSelect({
	id,
	label,
	value,
	statuses,
	onChange,
}: {
	readonly id: string;
	readonly label: string;
	readonly value: string;
	readonly statuses: readonly JiraProjectStatus[];
	readonly onChange: (value: string) => void;
}) {
	const { t } = useTranslation("settings");
	const known = statuses.some((status) => status.id === value);
	return (
		<div className="space-y-2">
			<Label htmlFor={id} className="text-sm">
				{label}
			</Label>
			<NativeSelect
				id={id}
				value={value}
				onChange={(e) => {
					if (e.target.value === "" || isJiraStatusId(e.target.value)) onChange(e.target.value);
				}}
				className="w-full"
			>
				<option value="">{t("jira.writeBack.leaveStatus")}</option>
				{value && !known && <option value={value}>{t("jira.writeBack.statusById", { id: value })}</option>}
				{statuses.map((status) => (
					<option key={status.id} value={status.id}>
						{status.name}
					</option>
				))}
			</NativeSelect>
		</div>
	);
}

/**
 * What a card imported from Jira writes back to its issue (PR link and
 * comment, status when the PR opens and when it is merged), and the agents'
 * Jira MCP server. The statuses are read from the project's workflows with
 * what the screen holds, saved or not (`jira:listStatuses`).
 */
export function JiraWriteBackSettings({
	projectId,
	envConfig,
	updateEnvConfig,
}: {
	readonly projectId?: string;
	readonly envConfig: ProjectEnvConfig;
	readonly updateEnvConfig: (updates: Partial<ProjectEnvConfig>) => void;
}) {
	const { t } = useTranslation(["settings", "common"]);
	const [statuses, setStatuses] = useState<JiraProjectStatus[]>([]);
	const [loading, setLoading] = useState(false);
	const [error, setError] = useState<string | null>(null);

	const instanceUrl = envConfig.jiraInstanceUrl ?? "";
	const email = envConfig.jiraEmail ?? "";
	const apiToken = envConfig.jiraApiToken ?? "";
	const projectKey = envConfig.jiraProjectKey ?? "";
	const deployment = envConfig.jiraDeployment ?? "auto";
	// A saved Jira account brings its own address and token.
	const accountId = envConfig.jiraAccountId ?? "";
	const isCloud = resolvedJiraDeployment(instanceUrl, deployment) === "cloud";
	const ready = Boolean(projectKey && (accountId || (instanceUrl && apiToken && (!isCloud || email))));
	const mcpServer: JiraMcpServer = envConfig.jiraMcpServer ?? "auto";
	const mcpKind = mcpServer === "auto" ? (isCloud ? "official" : "community") : mcpServer;

	const loadStatuses = useCallback(async () => {
		const list = globalThis.electronAPI?.listJiraStatuses;
		if (typeof list !== "function") return;
		setLoading(true);
		setError(null);
		try {
			const result = await list({
				projectId,
				instanceUrl,
				email,
				apiToken,
				projectKey,
				deployment,
				...(accountId ? { accountId } : {}),
			});
			if (result.success && result.data) setStatuses(result.data);
			else setError(jiraErrorText(result.error, t) ?? null);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
		} finally {
			setLoading(false);
		}
	}, [projectId, instanceUrl, email, apiToken, projectKey, deployment, accountId, t]);

	// Read once, as soon as the configuration is complete; the button reads again.
	const readOnce = useRef(false);
	useEffect(() => {
		if (readOnce.current || !ready) return;
		readOnce.current = true;
		void loadStatuses();
	}, [ready, loadStatuses]);

	return (
		<div className="space-y-4">
			<Separator />
			<div className="space-y-0.5">
				<Label className="text-sm font-medium">{t("jira.writeBack.title")}</Label>
				<p className="text-xs text-muted-foreground">{t("jira.writeBack.description")}</p>
			</div>

			<div className="flex items-center justify-between gap-4">
				<div className="space-y-0.5">
					<Label className="text-sm">{t("jira.writeBack.comment")}</Label>
					<p className="text-xs text-muted-foreground">{t("jira.writeBack.commentDescription")}</p>
				</div>
				<Switch
					aria-label={t("jira.writeBack.comment")}
					checked={envConfig.jiraPrComment !== false}
					onCheckedChange={(checked) => updateEnvConfig({ jiraPrComment: checked })}
				/>
			</div>

			<StatusSelect
				id="jira-status-on-pr"
				label={t("jira.writeBack.statusOnPr")}
				value={envConfig.jiraStatusOnPr ?? ""}
				statuses={statuses}
				onChange={(value) => updateEnvConfig({ jiraStatusOnPr: value })}
			/>
			<StatusSelect
				id="jira-status-on-merge"
				label={t("jira.writeBack.statusOnMerge")}
				value={envConfig.jiraStatusOnMerge ?? ""}
				statuses={statuses}
				onChange={(value) => updateEnvConfig({ jiraStatusOnMerge: value })}
			/>
			<div className="flex items-center gap-3">
				<Button
					size="sm"
					variant="outline"
					onClick={() => void loadStatuses()}
					disabled={loading || !ready}
					className="gap-2"
				>
					{loading ? <Loader2 className="h-4 w-4 animate-spin" /> : <RefreshCw className="h-4 w-4" />}
					{t("jira.writeBack.loadStatuses")}
				</Button>
				<p className="text-xs text-muted-foreground">
					{ready ? t("jira.writeBack.statusesHint") : t("jira.writeBack.statusesNeedProject")}
				</p>
			</div>
			{error && <p className="text-xs text-destructive">{error}</p>}

			<Separator />
			<div className="space-y-2">
				<Label htmlFor="jira-mcp-server" className="text-sm font-medium">
					{t("jira.writeBack.mcpTitle")}
				</Label>
				<NativeSelect
					id="jira-mcp-server"
					value={mcpServer}
					onChange={(e) => {
						if (isJiraMcpServer(e.target.value)) updateEnvConfig({ jiraMcpServer: e.target.value });
					}}
					className="w-full"
				>
					{(Object.keys(MCP_LABELS) as JiraMcpServer[]).map((value) => (
						<option key={value} value={value}>
							{t(MCP_LABELS[value])}
						</option>
					))}
				</NativeSelect>
				<p className="text-xs text-muted-foreground">{t("jira.writeBack.mcpDescription")}</p>
				{mcpKind === "official" && isCloud && (
					<p className="text-xs text-muted-foreground">{t("jira.writeBack.mcpOfficialHint")}</p>
				)}
				{mcpKind === "official" && !isCloud && (
					<p className="text-xs text-destructive">{t("jira.writeBack.mcpOfficialCloudOnly")}</p>
				)}
				{mcpKind === "community" && (
					<p className="text-xs text-muted-foreground">{t("jira.writeBack.mcpCommunityHint")}</p>
				)}
			</div>
			{mcpKind !== "off" && (
				<div className="flex items-center justify-between gap-4">
					<div className="space-y-0.5">
						<Label className="text-sm">{t("jira.writeBack.mcpWrite")}</Label>
						<p className="text-xs text-muted-foreground">{t("jira.writeBack.mcpWriteDescription")}</p>
					</div>
					<Switch
						aria-label={t("jira.writeBack.mcpWrite")}
						checked={envConfig.jiraMcpWrite === true}
						onCheckedChange={(checked) => updateEnvConfig({ jiraMcpWrite: checked })}
					/>
				</div>
			)}
		</div>
	);
}
