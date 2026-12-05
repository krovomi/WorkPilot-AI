/**
 * « Back to Jira »: the statuses are read from the project's workflows with
 * what the screen holds, each choice saved as a status id, and the agents'
 * MCP server chosen with the hint that fits it.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import type { ProjectEnvConfig } from "../../../../../shared/types";
import { JiraWriteBackSettings } from "../JiraWriteBackSettings";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) => (options?.id ? `${key}:${options.id}` : key),
		i18n: { language: "en" },
	}),
}));

const cloud = {
	jiraEnabled: true,
	jiraInstanceUrl: "https://example.atlassian.net",
	jiraEmail: "someone@example.com",
	jiraApiToken: "••••",
	jiraProjectKey: "WP",
} as ProjectEnvConfig;

const STATUSES = [
	{ id: "3", name: "In Review", category: "indeterminate" },
	{ id: "10001", name: "Done", category: "done" },
];

function setElectronAPI(value: unknown): void {
	Object.defineProperty(globalThis, "electronAPI", { value, writable: true, configurable: true });
}

describe("JiraWriteBackSettings", () => {
	let listJiraStatuses: Mock<(settings: unknown) => Promise<{ success: boolean; data?: unknown; error?: string }>>;
	let update: Mock<(updates: Partial<ProjectEnvConfig>) => void>;

	beforeEach(() => {
		listJiraStatuses = vi.fn(async () => ({ success: true, data: STATUSES }));
		update = vi.fn<(updates: Partial<ProjectEnvConfig>) => void>();
		setElectronAPI({ listJiraStatuses });
	});

	it("reads the statuses once with the screen's settings and saves a choice as its id", async () => {
		render(<JiraWriteBackSettings projectId="p1" envConfig={cloud} updateEnvConfig={update} />);

		await waitFor(() => expect(screen.getAllByText("In Review")).toHaveLength(2));
		expect(listJiraStatuses).toHaveBeenCalledTimes(1);
		expect(listJiraStatuses).toHaveBeenCalledWith({
			projectId: "p1",
			instanceUrl: cloud.jiraInstanceUrl,
			email: cloud.jiraEmail,
			apiToken: "••••",
			projectKey: "WP",
			deployment: "auto",
		});

		fireEvent.change(screen.getByLabelText("jira.writeBack.statusOnMerge"), { target: { value: "10001" } });
		expect(update).toHaveBeenCalledWith({ jiraStatusOnMerge: "10001" });
		fireEvent.change(screen.getByLabelText("jira.writeBack.statusOnPr"), { target: { value: "" } });
		expect(update).toHaveBeenCalledWith({ jiraStatusOnPr: "" });
	});

	it("keeps a stored status the list has not named yet", () => {
		listJiraStatuses.mockImplementation(() => new Promise(() => undefined));
		render(
			<JiraWriteBackSettings
				projectId="p1"
				envConfig={{ ...cloud, jiraStatusOnPr: "42" }}
				updateEnvConfig={update}
			/>,
		);
		expect(screen.getByText("jira.writeBack.statusById:42")).toBeTruthy();
	});

	it("does not read without a project key, and says why", () => {
		render(<JiraWriteBackSettings envConfig={{ ...cloud, jiraProjectKey: "" }} updateEnvConfig={update} />);
		expect(listJiraStatuses).not.toHaveBeenCalled();
		expect(screen.getByText("jira.writeBack.statusesNeedProject")).toBeTruthy();
	});

	it("shows Jira's refusal in the app's words", async () => {
		listJiraStatuses.mockResolvedValue({ success: false, error: "JIRA_AUTH_FAILED" });
		render(<JiraWriteBackSettings envConfig={cloud} updateEnvConfig={update} />);
		await waitFor(() => expect(screen.getByText("settings:jiraErrors.JIRA_AUTH_FAILED")).toBeTruthy());
	});

	it("turns the PR comment off and lets the agents write only when asked", () => {
		render(<JiraWriteBackSettings envConfig={cloud} updateEnvConfig={update} />);
		fireEvent.click(screen.getByLabelText("jira.writeBack.comment"));
		expect(update).toHaveBeenCalledWith({ jiraPrComment: false });
		fireEvent.click(screen.getByLabelText("jira.writeBack.mcpWrite"));
		expect(update).toHaveBeenCalledWith({ jiraMcpWrite: true });
	});

	it("explains the server each choice starts", () => {
		const { rerender } = render(<JiraWriteBackSettings envConfig={cloud} updateEnvConfig={update} />);
		expect(screen.getByText("jira.writeBack.mcpOfficialHint")).toBeTruthy();

		const dataCenter = { ...cloud, jiraInstanceUrl: "https://jira.example.com" };
		rerender(<JiraWriteBackSettings envConfig={dataCenter} updateEnvConfig={update} />);
		expect(screen.getByText("jira.writeBack.mcpCommunityHint")).toBeTruthy();

		rerender(
			<JiraWriteBackSettings envConfig={{ ...dataCenter, jiraMcpServer: "official" }} updateEnvConfig={update} />,
		);
		expect(screen.getByText("jira.writeBack.mcpOfficialCloudOnly")).toBeTruthy();

		rerender(<JiraWriteBackSettings envConfig={{ ...cloud, jiraMcpServer: "off" }} updateEnvConfig={update} />);
		expect(screen.queryByLabelText("jira.writeBack.mcpWrite")).toBeNull();

		fireEvent.change(screen.getByLabelText("jira.writeBack.mcpTitle"), { target: { value: "community" } });
		expect(update).toHaveBeenCalledWith({ jiraMcpServer: "community" });
	});
});
