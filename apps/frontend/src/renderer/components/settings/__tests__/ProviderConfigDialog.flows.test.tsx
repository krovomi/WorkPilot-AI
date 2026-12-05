/**
 * The provider dialog end to end, with the real forms, tabs and auth hook:
 * what each provider saves, tests and deletes, and how a sign-in is checked.
 */
import type { ComponentProps, ReactNode } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ProviderConfigDialog } from "../ProviderConfigDialog";

const toast = vi.fn();
vi.mock("@/hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

const confirmAction = vi.fn();
vi.mock("../../ui/confirm-dialog", () => ({
	confirmAction: (options: unknown) => confirmAction(options),
}));

vi.mock("../../ui/dialog", () => {
	const Part = ({ children }: { children?: ReactNode }) => <div>{children}</div>;
	return {
		Dialog: ({ open, children }: { open: boolean; children: ReactNode }) =>
			open ? <div data-testid="dialog">{children}</div> : null,
		DialogContent: Part,
		DialogTitle: Part,
		DialogDescription: Part,
		DialogHeader: Part,
		DialogFooter: Part,
	};
});

vi.mock("../AuthTerminal", () => ({
	AuthTerminal: (props: {
		terminalId: string;
		onClose: () => void;
		onAuthSuccess: (email?: string) => void;
		onAuthError: (error: string) => void;
	}) => (
		<div data-testid="auth-terminal" data-id={props.terminalId}>
			<button type="button" onClick={() => props.onAuthSuccess("me@x.io")}>
				terminal success
			</button>
			<button type="button" onClick={() => props.onAuthError("bad")}>
				terminal error
			</button>
			<button type="button" onClick={props.onClose}>
				terminal close
			</button>
		</div>
	),
}));
vi.mock("../GitHubCopilotConfig", () => ({
	GitHubCopilotConfig: () => <div>copilot sign-in</div>,
}));
vi.mock("../OllamaInstalledModels", () => ({
	OllamaInstalledModels: ({ onSelectModel }: { onSelectModel: (m: string) => void }) => (
		<button type="button" onClick={() => onSelectModel("llama3:8b")}>
			installed model
		</button>
	),
}));
vi.mock("../HubDiscoveryWithCloud", () => ({
	HubDiscoveryWithCloud: ({ onSelectModel }: { onSelectModel: (m: string) => void }) => (
		<button type="button" onClick={() => onSelectModel("hf.co/x/y")}>
			hub model
		</button>
	),
}));

const api = globalThis.electronAPI as unknown as Record<string, unknown>;
const checkClaudeOAuth = vi.fn();
const checkOpenAICodexOAuth = vi.fn();
const getClaudeProfiles = vi.fn();
const authenticateClaudeProfile = vi.fn();
const detectWindsurfToken = vi.fn();
const saveDetectedWindsurfToken = vi.fn();

const onOpenChange = vi.fn();
const onSettingsChange = vi.fn();
const onProviderActivated = vi.fn();

type Props = Partial<ComponentProps<typeof ProviderConfigDialog>>;

function open(id: string, props: Props = {}) {
	return render(
		<ProviderConfigDialog
			isOpen
			useSheet
			provider={{ id, name: `${id}-name`, isConfigured: false }}
			settings={{ language: "en" }}
			onOpenChange={onOpenChange}
			onSettingsChange={onSettingsChange}
			onProviderActivated={onProviderActivated}
			{...props}
		/>,
	);
}

function tab(name: RegExp) {
	fireEvent.mouseDown(screen.getByRole("tab", { name }), { button: 0 });
}

const button = (name: string | RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(api, {
		checkClaudeOAuth,
		checkOpenAICodexOAuth,
		getClaudeProfiles,
		authenticateClaudeProfile,
		detectWindsurfToken,
		saveDetectedWindsurfToken,
	});
	checkOpenAICodexOAuth.mockResolvedValue({ isAuthenticated: false });
	checkClaudeOAuth.mockResolvedValue({ isAuthenticated: false });
	detectWindsurfToken.mockResolvedValue({ success: false });
	getClaudeProfiles.mockResolvedValue({ success: true, data: { activeProfileId: "p1" } });
	authenticateClaudeProfile.mockResolvedValue({
		success: true,
		data: { terminalId: "auth-claude-1", configDir: "/cfg" },
	});
	confirmAction.mockResolvedValue(true);
});

afterEach(() => vi.useRealTimers());

describe("a provider with an API key only", () => {
	it("saves the typed key, activates the provider and says so", () => {
		open("mistral");
		expect(screen.queryByRole("tab")).not.toBeInTheDocument();
		fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "sk-m" } });
		const field = screen.getByLabelText("API Key");
		expect(field).toHaveAttribute("type", "password");
		fireEvent.click(field.parentElement?.querySelector("button") as HTMLElement);
		expect(screen.getByLabelText("API Key")).toHaveAttribute("type", "text");
		fireEvent.click(button("Save"));
		expect(onSettingsChange).toHaveBeenCalledWith({
			language: "en",
			globalMistralApiKey: "sk-m",
			globalMistralApiKeyEnabled: true,
		});
		expect(onProviderActivated).toHaveBeenCalledWith("mistral");
		expect(toast).toHaveBeenCalledWith({
			title: "Provider saved",
			description: "mistral-name saved and set as the active provider.",
		});
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("clears an empty key and disables testing until something is typed", () => {
		open("mistral", { settings: { globalMistralApiKey: "old" } });
		expect(screen.getByLabelText("API Key")).toHaveValue("old");
		fireEvent.change(screen.getByLabelText("API Key"), { target: { value: "" } });
		expect(button("Test")).toBeDisabled();
		fireEvent.click(button("Save"));
		expect(onSettingsChange).toHaveBeenCalledWith({
			globalMistralApiKey: "",
			globalMistralApiKeyEnabled: false,
		});
		fireEvent.click(button("Cancel"));
		expect(onOpenChange).toHaveBeenLastCalledWith(false);
	});

	it("runs the parent test and shows its outcome", async () => {
		const onTest = vi.fn().mockResolvedValueOnce(undefined);
		open("mistral", { onTest, settings: { globalMistralApiKey: "k" } });
		await act(async () => fireEvent.click(button("Test")));
		expect(onTest).toHaveBeenCalledWith("mistral");
		expect(screen.getByText("Test successful")).toBeInTheDocument();

		onTest.mockRejectedValueOnce(new Error("401 unauthorized"));
		await act(async () => fireEvent.click(button("Test")));
		expect(screen.getByText("401 unauthorized")).toBeInTheDocument();

		onTest.mockRejectedValueOnce("odd");
		await act(async () => fireEvent.click(button("Test")));
		expect(
			screen.getByText(
				"The mistral-name provider failed: Connection failed. Check your settings.",
			),
		).toBeInTheDocument();
	});

	it("does nothing on Test without a parent handler", async () => {
		open("mistral", { settings: { globalMistralApiKey: "k" } });
		await act(async () => fireEvent.click(button("Test")));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
		expect(button("Test")).not.toBeDisabled();
	});

	it("deletes a configured provider after confirmation only", async () => {
		const provider = { id: "azure-openai", name: "Azure", isConfigured: true };
		open("azure-openai", {
			provider,
			settings: {
				globalAzureOpenAIApiKey: "k",
				globalAzureOpenAIEndpoint: "https://res.openai.azure.com",
				globalAzureOpenAIDeployments: "gpt-5",
			},
		});
		confirmAction.mockResolvedValueOnce(false);
		await act(async () => fireEvent.click(button("Delete")));
		expect(onSettingsChange).not.toHaveBeenCalled();

		await act(async () => fireEvent.click(button("Delete")));
		expect(confirmAction).toHaveBeenCalledWith(
			expect.objectContaining({ destructive: true }),
		);
		expect(onSettingsChange).toHaveBeenCalledWith({
			globalAzureOpenAIApiKey: "",
			globalAzureOpenAIApiKeyEnabled: false,
			globalAzureOpenAIEndpoint: "",
			globalAzureOpenAIDeployments: "",
		});
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("renders as a dialog outside a sheet, and nothing without a known provider", () => {
		const view = open("mistral", { useSheet: false });
		expect(screen.getByTestId("dialog")).toBeInTheDocument();
		expect(screen.getAllByText("mistral-name")).toHaveLength(2);
		view.rerender(
			<ProviderConfigDialog
				isOpen
				provider={{ id: "nope", name: "Nope", isConfigured: false }}
				settings={{}}
				onOpenChange={onOpenChange}
				onSettingsChange={onSettingsChange}
			/>,
		);
		expect(screen.queryByTestId("dialog")).not.toBeInTheDocument();
		view.rerender(
			<ProviderConfigDialog
				isOpen
				provider={null}
				settings={{}}
				onOpenChange={onOpenChange}
				onSettingsChange={onSettingsChange}
			/>,
		);
		expect(screen.queryByText("Nope")).not.toBeInTheDocument();
	});

	it("opens a coding-agent CLI in a dialog too", async () => {
		api.checkAgentCli = vi.fn().mockResolvedValue({ tool: "pi", installed: true });
		await act(async () => {
			open("pi", { useSheet: false });
		});
		expect(screen.getByTestId("dialog")).toBeInTheDocument();
		fireEvent.click(button("Close"));
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});
});

describe("a local server", () => {
	it("tests without a key and saves the URL and the picked model", async () => {
		const onTest = vi.fn().mockResolvedValue(undefined);
		open("ollama", { onTest, provider: { id: "ollama", name: "Ollama", isConfigured: true } });
		expect(button("Test")).not.toBeDisabled();
		fireEvent.change(screen.getByLabelText("API URL"), {
			target: { value: "http://localhost:11434" },
		});
		fireEvent.click(button("installed model"));
		expect(screen.getByLabelText("Default model")).toHaveValue("llama3:8b");
		fireEvent.click(button("hub model"));
		fireEvent.change(screen.getByLabelText("Default model"), {
			target: { value: " qwen3 " },
		});
		fireEvent.click(button("Save"));
		expect(onSettingsChange).toHaveBeenCalledWith({
			language: "en",
			globalOllamaApiUrl: "http://localhost:11434",
			globalOllamaModel: " qwen3 ",
		});
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({
				description: "Ollama saved (model: qwen3) and set as the active provider.",
			}),
		);
	});

	it("saves empty URL and model when left blank, and clears them on delete", async () => {
		open("ollama", { provider: { id: "ollama", name: "Ollama", isConfigured: true } });
		fireEvent.click(button("Save"));
		expect(onSettingsChange).toHaveBeenLastCalledWith({
			language: "en",
			globalOllamaApiUrl: "",
			globalOllamaModel: "",
		});
		await act(async () => fireEvent.click(button("Delete")));
		expect(onSettingsChange).toHaveBeenLastCalledWith({
			language: "en",
			globalOllamaApiUrl: "",
			globalOllamaModel: "",
		});
	});
});

describe("Claude", () => {
	it("opens on its OAuth tab and checks the session on Test", async () => {
		open("anthropic");
		expect(
			screen.getByText(
				"Use Claude Code OAuth authentication to easily connect with your Claude account.",
			),
		).toBeInTheDocument();
		checkClaudeOAuth.mockResolvedValueOnce({ isAuthenticated: true, profileName: "Work" });
		await act(async () => fireEvent.click(button("Test")));
		expect(screen.getByText("OAuth authentication active (Work)")).toBeInTheDocument();

		checkClaudeOAuth.mockResolvedValueOnce({ isAuthenticated: true });
		await act(async () => fireEvent.click(button("Test")));
		expect(screen.getByText("OAuth authentication active")).toBeInTheDocument();

		checkClaudeOAuth.mockResolvedValueOnce({ isAuthenticated: false });
		await act(async () => fireEvent.click(button("Test")));
		expect(
			screen.getByText("No OAuth authentication found. Sign in first."),
		).toBeInTheDocument();
		fireEvent.click(button("Close"));
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("saves the checked session as the OAuth token", async () => {
		open("claude");
		checkClaudeOAuth.mockResolvedValueOnce({ isAuthenticated: true, profileName: "Work" });
		await act(async () => fireEvent.click(button("Test")));
		await act(async () => fireEvent.click(button("Save")));
		expect(onSettingsChange).toHaveBeenCalledWith({
			language: "en",
			globalClaudeOAuthToken: "OAuth authentication active (Work)",
		});
		expect(onProviderActivated).toHaveBeenCalledWith("claude");
	});

	it("reads the session from the main process when saving untested", async () => {
		const view = open("anthropic");
		checkClaudeOAuth.mockResolvedValueOnce({ isAuthenticated: true, profileName: "Home" });
		await act(async () => fireEvent.click(button("Save")));
		expect(onSettingsChange).toHaveBeenLastCalledWith({
			language: "en",
			globalClaudeOAuthToken: "Home",
		});
		checkClaudeOAuth.mockResolvedValueOnce({ isAuthenticated: true });
		await act(async () => fireEvent.click(button("Save")));
		expect(onSettingsChange).toHaveBeenLastCalledWith({
			language: "en",
			globalClaudeOAuthToken: "oauth-authenticated",
		});
		checkClaudeOAuth.mockResolvedValueOnce({ isAuthenticated: false });
		await act(async () => fireEvent.click(button("Save")));
		expect(onSettingsChange).toHaveBeenLastCalledWith({ language: "en" });
		checkClaudeOAuth.mockRejectedValueOnce(new Error("ipc"));
		await act(async () => fireEvent.click(button("Save")));
		expect(onSettingsChange).toHaveBeenLastCalledWith({ language: "en" });

		view.unmount();
		open("anthropic", { settings: { globalClaudeOAuthToken: "kept" } });
		checkClaudeOAuth.mockClear();
		await act(async () => fireEvent.click(button("Save")));
		expect(checkClaudeOAuth).not.toHaveBeenCalled();
		expect(onSettingsChange).toHaveBeenLastCalledWith({ globalClaudeOAuthToken: "kept" });
	});

	it("starts the login terminal on demand, records its success and closes it", async () => {
		open("anthropic", { autoStartOAuth: true });
		await waitFor(() => expect(screen.getByTestId("auth-terminal")).toBeInTheDocument());
		expect(authenticateClaudeProfile).toHaveBeenCalledWith("p1");
		fireEvent.click(button("terminal success"));
		expect(onSettingsChange).toHaveBeenCalledWith({
			language: "en",
			globalClaudeOAuthToken: "me@x.io",
		});
		fireEvent.click(button("terminal error"));
		expect(screen.queryByTestId("auth-terminal")).not.toBeInTheDocument();

		fireEvent.click(button("Connect with Claude Code"));
		await waitFor(() => expect(screen.getByTestId("auth-terminal")).toBeInTheDocument());
		await act(async () => fireEvent.click(button("terminal close")));
		expect(screen.queryByTestId("auth-terminal")).not.toBeInTheDocument();
	});

	it("clears the key and the OAuth token on delete, and saves the key from the API tab", async () => {
		open("claude", {
			provider: { id: "claude", name: "Claude", isConfigured: true },
			settings: { globalAnthropicApiKey: "k", globalClaudeOAuthToken: "t" },
		});
		await act(async () => fireEvent.click(button("Delete")));
		expect(onSettingsChange).toHaveBeenCalledWith({
			globalAnthropicApiKey: "",
			globalAnthropicApiKeyEnabled: false,
			globalClaudeOAuthToken: "",
		});
		tab(/API Key/);
		fireEvent.click(button("Save"));
		expect(onSettingsChange).toHaveBeenLastCalledWith(
			expect.objectContaining({ globalAnthropicApiKey: "k", globalAnthropicApiKeyEnabled: true }),
		);
	});
});

describe("OpenAI", () => {
	it("saves an API key in key mode and clears Codex on delete", async () => {
		open("openai", {
			provider: { id: "openai", name: "OpenAI", isConfigured: true },
			settings: {
				globalOpenAIApiKey: "sk-o",
				globalOpenAIApiBaseUrl: "https://proxy",
				globalOpenAIModel: "gpt-5",
			},
		});
		expect(screen.getByRole("tab", { name: /OAuth \/ Codex/ })).toBeInTheDocument();
		const key = document.getElementById("apiKey") as HTMLElement;
		fireEvent.click(key.parentElement?.querySelector("button") as HTMLElement);
		expect(document.getElementById("apiKey")).toHaveAttribute("type", "text");
		fireEvent.click(button("Save"));
		expect(onSettingsChange).toHaveBeenLastCalledWith({
			globalOpenAIApiKey: "sk-o",
			globalOpenAIApiKeyEnabled: true,
			globalOpenAIAuthMode: "api-key",
			globalOpenAIApiBaseUrl: "https://proxy",
			globalOpenAIModel: "gpt-5",
		});
		await act(async () => fireEvent.click(button("Delete")));
		expect(onSettingsChange).toHaveBeenLastCalledWith(
			expect.objectContaining({ globalOpenAICodexOAuthToken: "", globalOpenAIApiKey: "" }),
		);
	});

	it("opens on the Codex tab in Codex mode and reports each check outcome", async () => {
		open("openai", { settings: { globalOpenAIAuthMode: "codex-cli" } });
		await act(async () => undefined);
		expect(
			screen.getByText("Reuse the ChatGPT session managed by Codex CLI."),
		).toBeInTheDocument();

		checkOpenAICodexOAuth.mockResolvedValueOnce({ isAuthenticated: true });
		await act(async () => fireEvent.click(button("Test")));
		expect(
			screen.getByText("Codex CLI authentication active (OpenAI Codex CLI)"),
		).toBeInTheDocument();

		await act(async () => fireEvent.click(button("Test")));
		expect(
			screen.getByText("No active Codex CLI authentication. Sign in first."),
		).toBeInTheDocument();

		checkOpenAICodexOAuth.mockRejectedValueOnce(new Error("ipc"));
		await act(async () => fireEvent.click(button("Test")));
		expect(
			screen.getByText("Could not verify Codex CLI authentication."),
		).toBeInTheDocument();
	});

	it("says a sign-in is in progress while its terminal is open", async () => {
		vi.useFakeTimers();
		open("openai", { settings: { globalOpenAIAuthMode: "codex-cli" } });
		await act(async () => undefined);
		fireEvent.click(button("Sign in with ChatGPT"));
		expect(screen.getByTestId("auth-terminal").dataset.id).toMatch(/^auth-codex-/);
		await act(async () => fireEvent.click(button("Test")));
		expect(
			screen.getByText("Codex CLI authentication is in progress…"),
		).toBeInTheDocument();
	});

	it("gives up polling a sign-in after two minutes", async () => {
		vi.useFakeTimers();
		open("openai", { settings: { globalOpenAIAuthMode: "codex-cli" } });
		await act(async () => undefined);
		fireEvent.click(button("Sign in with ChatGPT"));
		await act(async () => {
			await vi.advanceTimersByTimeAsync(121_000);
		});
		expect(screen.queryByTestId("auth-terminal")).not.toBeInTheDocument();
		expect(
			screen.getByText("Codex CLI authentication timed out. Try again."),
		).toBeInTheDocument();
	});

	it("checks the session when the terminal reports a success", async () => {
		vi.useFakeTimers();
		open("openai", { settings: { globalOpenAIAuthMode: "codex-cli" } });
		await act(async () => undefined);
		fireEvent.click(button("Sign in with ChatGPT"));
		checkOpenAICodexOAuth.mockResolvedValue({ isAuthenticated: true, profileName: "me" });
		await act(async () => fireEvent.click(button("terminal success")));
		expect(onSettingsChange).toHaveBeenCalledWith(
			expect.objectContaining({ globalOpenAICodexOAuthToken: "me" }),
		);
		expect(onProviderActivated).toHaveBeenCalledWith("openai");
	});

	it("shares one verification between two quick saves", async () => {
		open("openai", { settings: { globalOpenAIAuthMode: "codex-cli" } });
		await act(async () => undefined);
		checkOpenAICodexOAuth.mockClear();
		checkOpenAICodexOAuth.mockResolvedValue({ isAuthenticated: true });
		await act(async () => {
			fireEvent.click(button("Save"));
			fireEvent.click(button("Save"));
		});
		expect(checkOpenAICodexOAuth).toHaveBeenCalledTimes(1);
		expect(onOpenChange).toHaveBeenCalledTimes(2);
	});

	it("stops after saving the session when the dialog went away meanwhile", async () => {
		let finish!: () => void;
		const slowSave = vi.fn(
			() =>
				new Promise<void>((resolve) => {
					finish = resolve;
				}),
		);
		const view = open("openai", {
			settings: { globalOpenAIAuthMode: "codex-cli" },
			onSettingsChange: slowSave,
		});
		await act(async () => undefined);
		checkOpenAICodexOAuth.mockResolvedValue({ isAuthenticated: true });
		await act(async () => fireEvent.click(button("Save")));
		expect(slowSave).toHaveBeenCalled();
		view.unmount();
		await act(async () => finish());
		expect(onProviderActivated).not.toHaveBeenCalled();
	});

	it("reports a failed save of the Codex session", async () => {
		const failing = vi.fn().mockRejectedValue(new Error("disk"));
		open("openai", {
			settings: { globalOpenAIAuthMode: "codex-cli" },
			onSettingsChange: failing,
		});
		await act(async () => undefined);
		checkOpenAICodexOAuth.mockResolvedValue({ isAuthenticated: true });
		await act(async () => fireEvent.click(button("Save")));
		expect(
			screen.getByText("Could not verify Codex CLI authentication."),
		).toBeInTheDocument();
		expect(onOpenChange).not.toHaveBeenCalled();
	});

	it("drops a verification answering after the dialog closed", async () => {
		const view = open("openai", { settings: { globalOpenAIAuthMode: "codex-cli" } });
		await act(async () => undefined);
		let answer!: (value: unknown) => void;
		checkOpenAICodexOAuth.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		fireEvent.click(button("Save"));
		view.rerender(
			<ProviderConfigDialog
				isOpen={false}
				useSheet
				provider={{ id: "openai", name: "OpenAI", isConfigured: false }}
				settings={{ globalOpenAIAuthMode: "codex-cli" }}
				onOpenChange={onOpenChange}
				onSettingsChange={onSettingsChange}
			/>,
		);
		await act(async () => answer({ isAuthenticated: true }));
		expect(onSettingsChange).not.toHaveBeenCalled();
		expect(
			screen.getByText("No active Codex CLI authentication. Sign in first."),
		).toBeInTheDocument();
	});

	it("keeps a failed check silent once the dialog is gone, and a status read failing", async () => {
		checkOpenAICodexOAuth.mockRejectedValueOnce(new Error("ipc"));
		const view = open("openai", { settings: { globalOpenAIAuthMode: "codex-cli" } });
		await act(async () => undefined);
		expect(screen.getByText("Sign in with ChatGPT")).toBeInTheDocument();

		let fail!: (reason: unknown) => void;
		checkOpenAICodexOAuth.mockReturnValueOnce(
			new Promise((_, reject) => {
				fail = reject;
			}),
		);
		fireEvent.click(button("Save"));
		view.unmount();
		await act(async () => fail(new Error("late")));
		expect(onSettingsChange).not.toHaveBeenCalled();
	});

	it("ignores a status read that answers after leaving the tab", async () => {
		let answer!: (value: unknown) => void;
		let fail!: (reason: unknown) => void;
		checkOpenAICodexOAuth
			.mockReturnValueOnce(
				new Promise((resolve) => {
					answer = resolve;
				}),
			)
			.mockReturnValueOnce(
				new Promise((_, reject) => {
					fail = reject;
				}),
			);
		const view = open("openai", { settings: { globalOpenAIAuthMode: "codex-cli" } });
		tab(/API Key/);
		await act(async () => answer({ isAuthenticated: true }));
		tab(/OAuth \/ Codex/);
		view.unmount();
		await act(async () => fail(new Error("late")));
		expect(onSettingsChange).not.toHaveBeenCalled();
	});
});

describe("Copilot and Windsurf", () => {
	it("signs Copilot in on its own tab and activates it on save", () => {
		open("copilot");
		expect(screen.getByText("copilot sign-in")).toBeInTheDocument();
		expect(screen.queryByRole("tab", { name: /API Key/ })).not.toBeInTheDocument();
		fireEvent.click(button("Save"));
		expect(onSettingsChange).toHaveBeenCalledWith({ language: "en" });
		expect(onProviderActivated).toHaveBeenCalledWith("copilot");
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("opens the Windsurf account page and its login terminal", async () => {
		const openWindow = vi.spyOn(window, "open").mockReturnValue(null);
		open("windsurf");
		tab(/SSO/);
		fireEvent.click(button("windsurf.com/account"));
		expect(openWindow).toHaveBeenCalledWith("https://windsurf.com/account", "_blank");
		fireEvent.click(button("Connect with Claude Code"));
		expect(screen.getByTestId("auth-terminal").dataset.id).toMatch(/^auth-windsurf-/);
		fireEvent.click(button("terminal success"));
		expect(onSettingsChange).not.toHaveBeenCalled();
		openWindow.mockRestore();
	});

	it("says when the detected Windsurf key could not be saved", async () => {
		detectWindsurfToken.mockResolvedValue({ success: true, userName: "Ada" });
		saveDetectedWindsurfToken.mockResolvedValue({ success: false });
		open("windsurf");
		tab(/SSO/);
		await act(async () => fireEvent.click(button("Detect from Windsurf IDE")));
		await act(async () => fireEvent.click(button("Save & Connect")));
		expect(
			screen.getByText(
				"Could not save the detected Windsurf token. Detect it again, or paste a key in the API Key tab.",
			),
		).toBeInTheDocument();
	});
});
