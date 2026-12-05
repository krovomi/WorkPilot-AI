/**
 * The project settings of the Jira write-back and of the agents' Jira MCP
 * server, between `ProjectEnvConfig` and `.workpilot/.env`
 * (docs/architecture/jira-integration.md). The renderer is not trusted: a
 * status that is not a Jira status id and a server choice outside the list
 * are not written.
 */
import {
	isJiraMcpServer,
	isJiraStatusId,
} from "../../shared/constants/jira";
import type { ProjectEnvConfig } from "../../shared/types";

export interface JiraWriteBackKeys {
	PR_COMMENT: string;
	STATUS_ON_PR: string;
	STATUS_ON_MERGE: string;
	MCP_SERVER: string;
	MCP_WRITE: string;
}

type WriteBackConfig = Pick<
	ProjectEnvConfig,
	"jiraPrComment" | "jiraStatusOnPr" | "jiraStatusOnMerge" | "jiraMcpServer" | "jiraMcpWrite"
>;

/** A status id, or "" (leave the issue where it is); anything else is not written. */
function statusValue(value: unknown): string | undefined {
	if (value === "") return "";
	return isJiraStatusId(value) ? value : undefined;
}

/** The variables a saved config changes; a value left undefined changes nothing. */
export function jiraWriteBackVars(
	config: WriteBackConfig,
	keys: JiraWriteBackKeys,
): Record<string, string> {
	const vars: Record<string, string> = {};
	if (typeof config.jiraPrComment === "boolean") {
		// On by default: only "false" is written.
		vars[keys.PR_COMMENT] = config.jiraPrComment ? "" : "false";
	}
	const onPr = statusValue(config.jiraStatusOnPr);
	if (onPr !== undefined) vars[keys.STATUS_ON_PR] = onPr;
	const onMerge = statusValue(config.jiraStatusOnMerge);
	if (onMerge !== undefined) vars[keys.STATUS_ON_MERGE] = onMerge;
	if (isJiraMcpServer(config.jiraMcpServer)) {
		vars[keys.MCP_SERVER] = config.jiraMcpServer === "auto" ? "" : config.jiraMcpServer;
	}
	if (typeof config.jiraMcpWrite === "boolean") {
		vars[keys.MCP_WRITE] = config.jiraMcpWrite ? "true" : "";
	}
	return vars;
}

/** The config the screen shows for the variables of a `.env`. */
export function jiraWriteBackConfig(
	vars: Record<string, string | undefined>,
	keys: JiraWriteBackKeys,
): WriteBackConfig {
	const server = vars[keys.MCP_SERVER]?.trim().toLowerCase();
	const onPr = vars[keys.STATUS_ON_PR]?.trim();
	const onMerge = vars[keys.STATUS_ON_MERGE]?.trim();
	return {
		jiraPrComment: vars[keys.PR_COMMENT]?.trim().toLowerCase() !== "false",
		jiraStatusOnPr: isJiraStatusId(onPr) ? onPr : "",
		jiraStatusOnMerge: isJiraStatusId(onMerge) ? onMerge : "",
		jiraMcpServer: isJiraMcpServer(server) ? server : "auto",
		jiraMcpWrite: vars[keys.MCP_WRITE]?.trim().toLowerCase() === "true",
	};
}
