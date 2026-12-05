/**
 * The Jira form: each field saves as it is typed, the token can be shown, and
 * the connection test can only run once the three required fields are filled.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectEnvConfig } from "../../../../../shared/types";
import { useForgeAccountsStore } from "../../../../stores/forge-accounts-store";
import { JiraIntegration } from "../JiraIntegration";

const testJiraConnection = vi.fn();
const update = vi.fn();
const setShowJiraToken = vi.fn();
const filled = {
	jiraEnabled: true,
	jiraInstanceUrl: "https://acme.atlassian.net",
	jiraEmail: "dev@acme.test",
	jiraApiToken: "token",
} as Partial<ProjectEnvConfig>;

const show = (config: Partial<ProjectEnvConfig> | null, showJiraToken = false) =>
	render(
		<JiraIntegration
			projectId="p1"
			envConfig={config as ProjectEnvConfig | null}
			updateEnvConfig={update}
			showJiraToken={showJiraToken}
			setShowJiraToken={setShowJiraToken}
		/>,
	);
const testButton = () => screen.getByRole("button", { name: "Test Connection" });

let api: Record<string, unknown>;
beforeEach(() => {
	api = (globalThis as unknown as { electronAPI: Record<string, unknown> }).electronAPI;
	api.testJiraConnection = testJiraConnection;
	testJiraConnection.mockReset();
	update.mockReset();
	setShowJiraToken.mockReset();
});
afterEach(() => {
	delete api.testJiraConnection;
	useForgeAccountsStore.setState({ accounts: [], loaded: false, error: null });
});

describe("JiraIntegration — form", () => {
	it("renders nothing until the project's configuration is read", () => {
		const { container } = show(null);
		expect(container).toBeEmptyDOMElement();
	});

	it("shows only the switch while Jira is off, and turns it on", () => {
		show({});
		const enable = screen.getByRole("switch", { name: "Enable Jira Integration" });
		expect(enable).not.toBeChecked();
		expect(screen.queryByRole("button", { name: "Test Connection" })).not.toBeInTheDocument();
		fireEvent.click(enable);
		expect(update).toHaveBeenCalledWith({ jiraEnabled: true });
	});

	it("saves every field as it is typed", () => {
		show({ jiraEnabled: true, jiraInstanceUrl: "https://old.atlassian.net" });
		const typeIn = (label: RegExp, value: string) =>
			fireEvent.change(screen.getByLabelText(label), { target: { value } });
		typeIn(/Jira Instance URL/, "https://x.atlassian.net");
		expect(update).toHaveBeenLastCalledWith({ jiraInstanceUrl: "https://x.atlassian.net" });
		typeIn(/^Email/, "a@b.test");
		expect(update).toHaveBeenLastCalledWith({ jiraEmail: "a@b.test" });
		typeIn(/^API Token/, "t0k");
		expect(update).toHaveBeenLastCalledWith({ jiraApiToken: "t0k" });
		typeIn(/Default Project Key/, "WP");
		expect(update).toHaveBeenLastCalledWith({ jiraProjectKey: "WP" });
		// Nothing read an « auto-sync » switch: it is gone.
		expect(screen.queryByRole("switch", { name: "Auto-sync issues" })).not.toBeInTheDocument();
		expect(screen.getByRole("link", { name: "Atlassian API Tokens" })).toHaveAttribute(
			"href",
			"https://id.atlassian.com/manage-profile/security/api-tokens",
		);
	});

	it("asks Data Center for a personal access token and no e-mail", async () => {
		testJiraConnection.mockResolvedValue({ success: true, data: { connected: true } });
		show({ jiraEnabled: true, jiraInstanceUrl: "https://jira.acme.test", jiraApiToken: "pat" });
		expect(screen.queryByLabelText(/^Email/)).not.toBeInTheDocument();
		expect(screen.getByLabelText(/^Personal access token/)).toHaveAttribute("type", "password");
		expect(screen.getByText("Detected from the address: Jira Data Center / Server")).toBeInTheDocument();
		expect(screen.queryByRole("link", { name: "Atlassian API Tokens" })).not.toBeInTheDocument();
		const button = testButton();
		expect(button).toBeEnabled();
		await act(async () => {
			fireEvent.click(button);
		});
		expect(testJiraConnection).toHaveBeenCalledWith(expect.objectContaining({ deployment: "auto", email: "" }));
	});

	it("saves the instance type, and names Cloud an address Atlassian does not host", () => {
		show({ jiraEnabled: true, jiraInstanceUrl: "https://jira.acme.test", jiraDeployment: "cloud" });
		expect(screen.getByLabelText(/^Email/)).toBeInTheDocument();
		expect(screen.getByText(/expires after one year at most/)).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("Instance type"), { target: { value: "datacenter" } });
		expect(update).toHaveBeenLastCalledWith({ jiraDeployment: "datacenter" });
		update.mockClear();
		fireEvent.change(screen.getByLabelText("Instance type"), { target: { value: "mainframe" } });
		expect(update).not.toHaveBeenCalled();
	});

	it("uses a saved Jira account in place of the address and token fields", async () => {
		useForgeAccountsStore.setState({
			loaded: true,
			error: null,
			accounts: [
				{ id: "acc-1", forge: "jira", label: "Corp", host: "https://jira.corp.test", hasToken: true, createdAt: "" },
				{ id: "acc-2", forge: "gitlab", label: "GL", host: "https://gitlab.com", hasToken: true, createdAt: "" },
			],
		});
		testJiraConnection.mockResolvedValue({ success: true, data: { connected: true } });
		const { unmount } = show({ jiraEnabled: true });
		const picker = screen.getByLabelText("Account");
		expect([...picker.querySelectorAll("option")].map((option) => option.textContent)).toEqual([
			"This project's own token",
			"Corp",
		]);
		fireEvent.change(picker, { target: { value: "acc-1" } });
		expect(update).toHaveBeenLastCalledWith({ jiraAccountId: "acc-1" });
		unmount();

		show({ jiraEnabled: true, jiraAccountId: "acc-1", jiraProjectKey: "OPS" });
		expect(screen.queryByLabelText(/Jira Instance URL/)).not.toBeInTheDocument();
		expect(screen.queryByLabelText(/^API Token/)).not.toBeInTheDocument();
		expect(screen.queryByLabelText("Instance type")).not.toBeInTheDocument();
		expect(screen.getByLabelText(/Default Project Key/)).toHaveValue("OPS");
		await act(async () => {
			fireEvent.click(testButton());
		});
		expect(testJiraConnection).toHaveBeenCalledWith(expect.objectContaining({ accountId: "acc-1", projectKey: "OPS" }));
	});

	it("masks the token until asked, and asks the parent to flip it", () => {
		const { unmount } = show({ ...filled });
		expect(screen.getByLabelText(/^API Token/)).toHaveAttribute("type", "password");
		fireEvent.click(screen.getByRole("button", { name: "Show the value" }));
		expect(setShowJiraToken).toHaveBeenCalledWith(true);
		unmount();
		show({ ...filled }, true);
		expect(screen.getByLabelText(/^API Token/)).toHaveAttribute("type", "text");
		fireEvent.click(screen.getByRole("button", { name: "Hide the value" }));
		expect(setShowJiraToken).toHaveBeenCalledWith(false);
	});

	it("cannot test while a required field is empty", () => {
		show({ ...filled, jiraEmail: "" });
		expect(testButton()).toBeDisabled();
	});
});

describe("JiraIntegration — connection test", () => {
	it("names the instance and project Jira answered for, and locks the button meanwhile", async () => {
		let answer: (value: unknown) => void = () => undefined;
		testJiraConnection.mockReturnValue(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		show({ ...filled });
		fireEvent.click(testButton());
		expect(testButton()).toBeDisabled();
		await act(async () =>
			answer({
				success: true,
				data: { connected: true, instanceUrl: "https://acme.atlassian.net", projectKey: "WP" },
			}),
		);
		expect(screen.getByText("Connected")).toBeInTheDocument();
		expect(
			screen.getByText("Instance: https://acme.atlassian.net • Project: WP"),
		).toBeInTheDocument();
		expect(testButton()).toBeEnabled();
	});

	it("names the instance alone when Jira gave no project", async () => {
		testJiraConnection.mockResolvedValue({
			success: true,
			data: { connected: true, instanceUrl: "https://acme.atlassian.net" },
		});
		show({ ...filled });
		await act(async () => fireEvent.click(testButton()));
		expect(screen.getByText("Instance: https://acme.atlassian.net")).toBeInTheDocument();
	});

	it("says connected without an instance line when Jira did not name one", async () => {
		testJiraConnection.mockResolvedValue({ success: true, data: { connected: true } });
		show({ ...filled });
		await act(async () => fireEvent.click(testButton()));
		expect(screen.getByText("Connected")).toBeInTheDocument();
		expect(screen.queryByText(/^Instance:/)).not.toBeInTheDocument();
	});

	it("shows a refusal Jira sent back as data", async () => {
		testJiraConnection.mockResolvedValue({
			success: true,
			data: { connected: false, error: "Project WP not found" },
		});
		show({ ...filled });
		await act(async () => fireEvent.click(testButton()));
		expect(screen.getByText("Connection failed")).toBeInTheDocument();
		expect(screen.getByText("Project WP not found")).toBeInTheDocument();
	});

	it("words a refusal the main process named, and tests the key on screen", async () => {
		testJiraConnection.mockResolvedValue({
			success: true,
			data: { connected: false, error: "JIRA_AUTH_FAILED" },
		});
		show({ ...filled, jiraProjectKey: "WP" });
		await act(async () => fireEvent.click(testButton()));
		expect(screen.getByText(/Jira refuses these credentials/)).toBeInTheDocument();
		expect(testJiraConnection).toHaveBeenLastCalledWith(
			expect.objectContaining({ projectKey: "WP" }),
		);
	});

	it("shows why the bridge itself failed", async () => {
		testJiraConnection.mockRejectedValueOnce(new Error("socket hang up"));
		testJiraConnection.mockRejectedValueOnce("timeout");
		show({ ...filled });
		await act(async () => fireEvent.click(testButton()));
		expect(screen.getByText("socket hang up")).toBeInTheDocument();
		await act(async () => fireEvent.click(testButton()));
		expect(screen.getByText("timeout")).toBeInTheDocument();
		expect(screen.queryByText("socket hang up")).not.toBeInTheDocument();
	});
});
