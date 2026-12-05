/**
 * @vitest-environment node
 *
 * The write-back and MCP settings between the screen and `.workpilot/.env`:
 * only Jira status ids and listed server choices are written; defaults stay
 * out of the file.
 */
import { describe, expect, it } from "vitest";
import { jiraWriteBackConfig, jiraWriteBackVars } from "../jira-write-back-config";

const KEYS = {
	PR_COMMENT: "JIRA_PR_COMMENT",
	STATUS_ON_PR: "JIRA_STATUS_ON_PR",
	STATUS_ON_MERGE: "JIRA_STATUS_ON_MERGE",
	MCP_SERVER: "JIRA_MCP_SERVER",
	MCP_WRITE: "JIRA_MCP_WRITE",
};

describe("jiraWriteBackVars", () => {
	it("writes what was chosen, defaults as empty lines", () => {
		expect(
			jiraWriteBackVars(
				{
					jiraPrComment: false,
					jiraStatusOnPr: "3",
					jiraStatusOnMerge: "",
					jiraMcpServer: "community",
					jiraMcpWrite: true,
				},
				KEYS,
			),
		).toEqual({
			JIRA_PR_COMMENT: "false",
			JIRA_STATUS_ON_PR: "3",
			JIRA_STATUS_ON_MERGE: "",
			JIRA_MCP_SERVER: "community",
			JIRA_MCP_WRITE: "true",
		});
		expect(
			jiraWriteBackVars({ jiraPrComment: true, jiraMcpServer: "auto", jiraMcpWrite: false }, KEYS),
		).toEqual({ JIRA_PR_COMMENT: "", JIRA_MCP_SERVER: "", JIRA_MCP_WRITE: "" });
	});

	it("writes nothing the renderer made up", () => {
		expect(
			jiraWriteBackVars(
				{
					jiraStatusOnPr: "Done\nJIRA_API_TOKEN=x",
					jiraStatusOnMerge: "10001; x",
					jiraMcpServer: "evil" as never,
					jiraPrComment: "yes" as never,
				},
				KEYS,
			),
		).toEqual({});
	});
});

describe("jiraWriteBackConfig", () => {
	it("reads the file back, defaults when absent or malformed", () => {
		expect(jiraWriteBackConfig({}, KEYS)).toEqual({
			jiraPrComment: true,
			jiraStatusOnPr: "",
			jiraStatusOnMerge: "",
			jiraMcpServer: "auto",
			jiraMcpWrite: false,
		});
		expect(
			jiraWriteBackConfig(
				{
					JIRA_PR_COMMENT: "FALSE",
					JIRA_STATUS_ON_PR: "3",
					JIRA_STATUS_ON_MERGE: "Done",
					JIRA_MCP_SERVER: "Official",
					JIRA_MCP_WRITE: "true",
				},
				KEYS,
			),
		).toEqual({
			jiraPrComment: false,
			jiraStatusOnPr: "3",
			jiraStatusOnMerge: "",
			jiraMcpServer: "official",
			jiraMcpWrite: true,
		});
	});
});
