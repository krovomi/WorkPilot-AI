/** @vitest-environment jsdom */
/**
 * Forge accounts in the app settings: an account is added with its token sent
 * once, an edit sends no token unless one is typed, a test shows the login,
 * and an account is deleted after confirmation.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../shared/i18n";
import type { ForgeAccountView } from "../../../shared/types/forge-accounts";
import { useForgeAccountsStore } from "../../stores/forge-accounts-store";
import { ForgeAccountsSettings } from "./ForgeAccountsSettings";

const confirmAction = vi.fn();
vi.mock("@/components/ui/confirm-dialog", () => ({
	confirmAction: (...args: unknown[]) => confirmAction(...args),
}));

const WORK: ForgeAccountView = {
	id: "a1",
	forge: "gitlab",
	label: "Work",
	host: "https://gitlab.example.com",
	username: "me",
	hasToken: true,
	createdAt: "",
};

const bridge = {
	listForgeAccounts: vi.fn(),
	saveForgeAccount: vi.fn(),
	deleteForgeAccount: vi.fn(),
	testForgeAccount: vi.fn(),
};

beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	confirmAction.mockReset();
	bridge.listForgeAccounts.mockResolvedValue({ success: true, data: [WORK] });
	bridge.saveForgeAccount.mockResolvedValue({ success: true, data: WORK });
	bridge.deleteForgeAccount.mockResolvedValue({ success: true });
	bridge.testForgeAccount.mockResolvedValue({ success: true, data: { ok: true, username: "me" } });
	useForgeAccountsStore.setState({ accounts: [], loaded: false, error: null });
	(globalThis as { electronAPI?: unknown }).electronAPI = bridge;
});

afterEach(() => {
	cleanup();
	(globalThis as { electronAPI?: unknown }).electronAPI = undefined;
});

describe("ForgeAccountsSettings", () => {
	it("lists the saved accounts with whether a token is set", async () => {
		render(<ForgeAccountsSettings />);
		expect(await screen.findByText("Work")).toBeInTheDocument();
		expect(screen.getByText("https://gitlab.example.com")).toBeInTheDocument();
		expect(screen.getByText("Token saved")).toBeInTheDocument();
	});

	it("says when there is none", async () => {
		bridge.listForgeAccounts.mockResolvedValue({ success: true, data: [] });
		render(<ForgeAccountsSettings />);
		expect(await screen.findByText("No account saved yet.")).toBeInTheDocument();
	});

	it("adds an account, its address asked only where the token needs one", async () => {
		render(<ForgeAccountsSettings />);
		fireEvent.click(await screen.findByRole("button", { name: "Add an account" }));
		expect(screen.queryByLabelText("GitLab instance")).not.toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("Service"), { target: { value: "gitlab" } });
		fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Client" } });
		fireEvent.change(screen.getByLabelText("GitLab instance"), {
			target: { value: "gitlab.client.example" },
		});
		const token = screen.getByLabelText("Token");
		expect(token).toHaveAttribute("type", "password");
		fireEvent.change(token, { target: { value: "pat-test-0000" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(bridge.saveForgeAccount).toHaveBeenCalledWith({
				forge: "gitlab",
				label: "Client",
				host: "gitlab.client.example",
				username: undefined,
				token: "pat-test-0000",
			}),
		);
		await waitFor(() => expect(screen.queryByLabelText("Token")).not.toBeInTheDocument());
	});

	it("asks Bitbucket for the username its token signs in with", async () => {
		render(<ForgeAccountsSettings />);
		fireEvent.click(await screen.findByRole("button", { name: "Add an account" }));
		fireEvent.change(screen.getByLabelText("Service"), { target: { value: "bitbucket" } });
		expect(screen.getByLabelText("Username or email (optional)")).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("Service"), { target: { value: "azure_devops" } });
		expect(screen.getByLabelText("Azure DevOps organization")).toBeInTheDocument();
	});

	it("adds a Jira Cloud account with its e-mail, and a Data Center one without", async () => {
		render(<ForgeAccountsSettings />);
		fireEvent.click(await screen.findByRole("button", { name: "Add an account" }));
		fireEvent.change(screen.getByLabelText("Service"), { target: { value: "jira" } });
		fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Client" } });
		fireEvent.change(screen.getByLabelText("Jira site address"), {
			target: { value: "https://client.atlassian.net" },
		});
		const save = screen.getByRole("button", { name: "Save" });
		// Cloud signs in with the e-mail: nothing to save without it.
		expect(save).toBeDisabled();
		fireEvent.change(screen.getByLabelText("Atlassian account e-mail"), { target: { value: "me@client.test" } });
		expect(screen.getByLabelText("Token")).toHaveAttribute("placeholder", "Enter your Jira API token");
		fireEvent.change(screen.getByLabelText("Token"), { target: { value: "jira-test-0000" } });
		fireEvent.click(save);
		await waitFor(() =>
			expect(bridge.saveForgeAccount).toHaveBeenCalledWith({
				forge: "jira",
				label: "Client",
				host: "https://client.atlassian.net",
				username: "me@client.test",
				deployment: "auto",
				token: "jira-test-0000",
			}),
		);

		fireEvent.click(await screen.findByRole("button", { name: "Add an account" }));
		fireEvent.change(screen.getByLabelText("Service"), { target: { value: "jira" } });
		fireEvent.change(screen.getByLabelText("Jira site address"), { target: { value: "https://jira.corp.test" } });
		expect(screen.queryByLabelText("Atlassian account e-mail")).not.toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("Instance type"), { target: { value: "cloud" } });
		expect(screen.getByLabelText("Atlassian account e-mail")).toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("Instance type"), { target: { value: "mainframe" } });
		fireEvent.change(screen.getByLabelText("Instance type"), { target: { value: "datacenter" } });
		expect(screen.queryByLabelText("Atlassian account e-mail")).not.toBeInTheDocument();
	});

	it("edits a Jira account with its instance type, and words a Jira test failure", async () => {
		const jira: ForgeAccountView = {
			id: "j1",
			forge: "jira",
			label: "Corp",
			host: "https://jira.corp.test",
			deployment: "datacenter",
			hasToken: true,
			createdAt: "",
		};
		bridge.listForgeAccounts.mockResolvedValue({ success: true, data: [jira] });
		bridge.testForgeAccount.mockResolvedValue({ success: true, data: { ok: false, error: "JIRA_AUTH_FAILED" } });
		render(<ForgeAccountsSettings />);
		expect(await screen.findByText("Corp")).toBeInTheDocument();
		expect(screen.getByText("Jira")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Test" }));
		expect(await screen.findByRole("status")).toHaveTextContent(/^Connection failed: (?!JIRA_)/);
		bridge.testForgeAccount.mockResolvedValue({ success: true, data: { ok: false } });
		fireEvent.click(screen.getByRole("button", { name: "Test" }));
		await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent(/^Connection failed:$/));
		fireEvent.click(screen.getByRole("button", { name: "Edit Corp" }));
		expect(screen.getByLabelText("Instance type")).toHaveValue("datacenter");
	});

	it("saves the Bitbucket username typed with the account", async () => {
		render(<ForgeAccountsSettings />);
		fireEvent.click(await screen.findByRole("button", { name: "Add an account" }));
		fireEvent.change(screen.getByLabelText("Service"), { target: { value: "bitbucket" } });
		fireEvent.change(screen.getByLabelText("Name"), { target: { value: "Agency" } });
		fireEvent.change(screen.getByLabelText("Username or email (optional)"), {
			target: { value: "me@agency.test" },
		});
		fireEvent.change(screen.getByLabelText("Token"), { target: { value: "app-password" } });
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() => expect(bridge.saveForgeAccount).toHaveBeenCalled());
		expect(bridge.saveForgeAccount.mock.calls[0][0]).toMatchObject({
			forge: "bitbucket",
			label: "Agency",
			username: "me@agency.test",
			token: "app-password",
		});
	});

	it("edits an account without sending a token, and shows a refusal", async () => {
		bridge.saveForgeAccount.mockResolvedValue({ success: false, error: "Invalid address" });
		render(<ForgeAccountsSettings />);
		fireEvent.click(await screen.findByRole("button", { name: "Edit Work" }));
		expect(screen.getByLabelText("Token")).toHaveAttribute(
			"placeholder",
			"Leave empty to keep the saved token",
		);
		expect(screen.getByLabelText("Service")).toBeDisabled();
		fireEvent.click(screen.getByRole("button", { name: "Save" }));
		await waitFor(() =>
			expect(bridge.saveForgeAccount).toHaveBeenCalledWith(
				expect.objectContaining({ id: "a1", token: undefined, username: "me" }),
			),
		);
		expect(await screen.findByRole("alert")).toHaveTextContent("Invalid address");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("tests an account and shows the login or the reason", async () => {
		render(<ForgeAccountsSettings />);
		fireEvent.click(await screen.findByRole("button", { name: "Test" }));
		expect(await screen.findByRole("status")).toHaveTextContent("Connected as me");
		bridge.testForgeAccount.mockResolvedValue({ success: true, data: { ok: false, error: "Token refused" } });
		fireEvent.click(screen.getByRole("button", { name: "Test" }));
		await waitFor(() =>
			expect(screen.getByRole("status")).toHaveTextContent("Connection failed: Token refused"),
		);
	});

	it("deletes an account only once confirmed", async () => {
		confirmAction.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
		render(<ForgeAccountsSettings />);
		fireEvent.click(await screen.findByRole("button", { name: "Delete Work" }));
		await waitFor(() => expect(confirmAction).toHaveBeenCalledTimes(1));
		expect(bridge.deleteForgeAccount).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: "Delete Work" }));
		await waitFor(() => expect(bridge.deleteForgeAccount).toHaveBeenCalledWith("a1"));
	});

	it("shows why the accounts could not be read", async () => {
		bridge.listForgeAccounts.mockResolvedValue({ success: false, error: "Unreadable" });
		render(<ForgeAccountsSettings />);
		expect(await screen.findByRole("alert")).toHaveTextContent("Unreadable");
	});
});
