/**
 * The settings dialog as a container: which page each section shows, what
 * Save, Cancel and closing do, and the navigation around the pages. The pages
 * themselves are stand-ins here; each has its own tests.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "@shared/types/settings";
import { useGuidedTourStore } from "../../guided-tour/guided-tour-store";
import { useProjectStore } from "../../../stores/project-store";
import { useServerSessionStore } from "../../../stores/server-session-store";
import { type AppSection, AppSettingsDialog } from "../AppSettings";

const page = vi.hoisted(
	() =>
		(name: string) =>
		(props: Record<string, unknown>) => (
			<div data-testid={`page-${name}`} data-section={String(props.section ?? "")}>
				{typeof props.onOpenAccountsSettings === "function" && (
					<button type="button" onClick={props.onOpenAccountsSettings as () => void}>
						open accounts
					</button>
				)}
				{typeof props.onConnect === "function" && (
					<button type="button" onClick={props.onConnect as () => void}>
						connected
					</button>
				)}
				{typeof props.onSettingsChange === "function" && (
					<button
						type="button"
						onClick={() =>
							(props.onSettingsChange as (s: unknown) => void)({
								...(props.settings as object),
								theme: "dark",
							})
						}
					>
						change setting
					</button>
				)}
			</div>
		),
);

vi.mock("../JevSettings", () => ({ JevSettings: page("jev") }));
vi.mock("../BrainSettings", () => ({ BrainSettings: page("brain") }));
vi.mock("../ThemeSettings", () => ({ ThemeSettings: page("appearance") }));
vi.mock("../DisplaySettings", () => ({ DisplaySettings: page("display") }));
vi.mock("../LanguageSettings", () => ({ LanguageSettings: page("language") }));
vi.mock("../VoiceAssistantSettings", () => ({ VoiceAssistantSettings: page("voice") }));
vi.mock("../DevToolsSettings", () => ({ DevToolsSettings: page("devtools") }));
vi.mock("@/components/settings/terminal-font-settings", () => ({
	TerminalFontSettings: page("terminal-fonts"),
}));
vi.mock("../GeneralSettings", () => ({ GeneralSettings: page("general") }));
vi.mock("../CleanProviderSection", () => ({ CleanProviderSection: page("accounts") }));
vi.mock("../ForgeAccountsSettings", () => ({ ForgeAccountsSettings: page("forge") }));
vi.mock("../AdvancedSettings", () => ({ AdvancedSettings: page("advanced") }));
vi.mock("../DebugSettings", () => ({ DebugSettings: page("debug") }));
vi.mock("../SandboxSettings", () => ({ SandboxSettings: page("sandbox") }));
vi.mock("../CodeModeSettings", () => ({ CodeModeSettings: page("code-mode") }));
vi.mock("../GuardrailsSettings", () => ({ GuardrailsSettings: page("guardrails") }));
vi.mock("../AnomalyDetectionSettings", () => ({
	AnomalyDetectionSettings: page("anomaly"),
}));
vi.mock("../ApprovalTiersSettings", () => ({ ApprovalTiersSettings: page("approvals") }));
vi.mock("../SchedulerSettings", () => ({ SchedulerSettings: page("scheduler") }));
vi.mock("../SwarmModeSettings", () => ({ SwarmModeSettings: page("swarm") }));
vi.mock("../../auth/InvitationsAdmin", () => ({ InvitationsAdmin: page("invitations") }));
vi.mock("../ServerSessionSettings", () => ({ ServerSessionSettings: page("server-session") }));
vi.mock("../ServerConnectSettings", () => ({ ServerConnectSettings: page("server-connect") }));
vi.mock("../MyUsageSettings", () => ({ MyUsageSettings: page("my-usage") }));
vi.mock("../ServerTokensSettings", () => ({ ServerTokensSettings: page("server-tokens") }));
vi.mock("../ServerMcpSettings", () => ({ ServerMcpSettings: page("server-mcp") }));
vi.mock("../ServerNeedsYouSettings", () => ({ ServerNeedsYouSettings: page("server-needs-you") }));
vi.mock("../../collaboration/CollaborationSettings", () => ({
	CollaborationSettings: page("collaboration"),
}));
vi.mock("../ServerReplayLinksSettings", () => ({
	ServerReplayLinksSettings: page("replay-links"),
}));

type Hook = {
	error: string | null;
	envError: string | null;
	isSaving: boolean;
	handleSave: (done: () => void) => Promise<void>;
};
let projectHook: Hook | null = null;
vi.mock("../ProjectSettingsContent", async () => {
	const { useEffect } = await import("react");
	return {
		ProjectSettingsContent: (props: {
			activeSection: string;
			project?: { id: string };
			onHookReady: (hook: Hook | null) => void;
		}) => {
			useEffect(() => {
				props.onHookReady(projectHook);
				return () => props.onHookReady(null);
			}, [props.onHookReady]);
			return (
				<div data-testid="page-project" data-section={props.activeSection}>
					{props.project?.id ?? "no project"}
				</div>
			);
		},
	};
});

const settingsHook = {
	settings: { theme: "light" } as AppSettings,
	setSettings: vi.fn(),
	isSaving: false,
	error: null as string | null,
	saveSettings: vi.fn(),
	revertTheme: vi.fn(),
	commitTheme: vi.fn(),
};
vi.mock("../hooks/useSettings", () => ({ useSettings: () => settingsHook }));

const onOpenChange = vi.fn();

function openAt(section?: AppSection, props: Record<string, unknown> = {}) {
	return render(
		<AppSettingsDialog open onOpenChange={onOpenChange} initialSection={section} {...props} />,
	);
}

function nav() {
	return within(screen.getByRole("navigation"));
}

function navigate(detail: Record<string, string>) {
	act(() => {
		window.dispatchEvent(new CustomEvent("app-settings:navigate", { detail }));
	});
}

beforeEach(() => {
	vi.clearAllMocks();
	projectHook = null;
	settingsHook.isSaving = false;
	settingsHook.error = null;
	settingsHook.saveSettings.mockResolvedValue(true);
	Object.assign(window.electronAPI, { getAppVersion: vi.fn().mockResolvedValue("1.6.1") });
	useProjectStore.setState({ projects: [], selectedProjectId: null });
	useServerSessionStore.setState({ mode: "local", user: null });
	useGuidedTourStore.setState({ isActive: false });
});

describe("AppSettings — pages", () => {
	it.each<[AppSection, string, string?]>([
		["jev", "jev"],
		["brain", "brain"],
		["display", "display"],
		["language", "language"],
		["voice-assistant", "voice"],
		["devtools", "devtools"],
		["terminal-fonts", "terminal-fonts"],
		["agent", "general", "agent"],
		["paths", "general", "paths"],
		["accounts", "accounts"],
		["forge-accounts", "forge"],
		["updates", "advanced", "updates"],
		["notifications", "advanced", "notifications"],
		["debug", "debug"],
		["sandbox", "sandbox"],
		["code-mode", "code-mode"],
		["guardrails", "guardrails"],
		["anomaly-detection", "anomaly"],
		["approvals", "approvals"],
		["scheduler", "scheduler"],
		["swarm-mode", "swarm"],
		["server-session", "server-connect"],
	])("shows the %s page", (section, name, sub) => {
		openAt(section);
		expect(screen.getByTestId(`page-${name}`).dataset.section).toBe(sub ?? "");
	});

	it("opens on the appearance page by default and keeps a setting change", () => {
		openAt();
		expect(screen.getByTestId("page-appearance")).toBeInTheDocument();
		fireEvent.click(screen.getByText("change setting"));
		expect(settingsHook.setSettings).toHaveBeenCalledWith({ theme: "dark" });
	});

	it("shows nothing for server pages in local mode, and each server page in server mode", () => {
		const view = openAt("server-tokens");
		expect(screen.queryByTestId("page-server-tokens")).not.toBeInTheDocument();
		for (const section of [
			"team-invitations",
			"server-my-usage",
			"server-mcp",
			"server-needs-you",
			"server-collaboration",
			"server-replay-links",
		]) {
			navigate({ section });
		}
		expect(screen.queryByTestId(/^page-/)).not.toBeInTheDocument();
		view.unmount();

		useServerSessionStore.setState({
			mode: "server",
			user: { role: "admin" } as never,
		});
		openAt("server-session");
		expect(screen.getByTestId("page-server-session")).toBeInTheDocument();
		for (const [section, name] of [
			["team-invitations", "invitations"],
			["server-my-usage", "my-usage"],
			["server-tokens", "server-tokens"],
			["server-mcp", "server-mcp"],
			["server-needs-you", "server-needs-you"],
			["server-collaboration", "collaboration"],
			["server-replay-links", "replay-links"],
		]) {
			navigate({ section });
			expect(screen.getByTestId(`page-${name}`)).toBeInTheDocument();
		}
		navigate({ section: "nothing-like-this" });
		expect(screen.queryByTestId(/^page-/)).not.toBeInTheDocument();
	});

	it("closes after connecting to a server, and jumps to the accounts page on request", () => {
		openAt("server-session");
		fireEvent.click(screen.getByText("connected"));
		expect(onOpenChange).toHaveBeenCalledWith(false);
		navigate({ section: "agent" });
		fireEvent.click(screen.getByText("open accounts"));
		expect(screen.getByTestId("page-accounts")).toBeInTheDocument();
	});
});

describe("AppSettings — saving", () => {
	it("saves, commits the theme and closes", async () => {
		openAt("display");
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save Settings" })));
		expect(settingsHook.saveSettings).toHaveBeenCalled();
		expect(settingsHook.commitTheme).toHaveBeenCalled();
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("stays open when the app settings fail to save, and shows why", async () => {
		settingsHook.saveSettings.mockResolvedValue(false);
		settingsHook.error = "Failed to save settings";
		openAt("display");
		expect(screen.getByRole("alert")).toHaveTextContent("Failed to save settings");
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save Settings" })));
		expect(settingsHook.commitTheme).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalled();
	});

	it("shows a saving state", () => {
		settingsHook.isSaving = true;
		openAt("display");
		expect(screen.getByRole("button", { name: /Saving/ })).toBeDisabled();
	});

	it("cancels, and reverts the theme when the dialog closes, unless the tour runs", () => {
		openAt("display");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(onOpenChange).toHaveBeenCalledWith(false);

		fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
		expect(settingsHook.revertTheme).toHaveBeenCalled();
	});

	it("ignores a close request while the guided tour drives the dialog", () => {
		useGuidedTourStore.setState({ isActive: true });
		openAt("display");
		fireEvent.keyDown(document.activeElement ?? document.body, { key: "Escape" });
		expect(settingsHook.revertTheme).not.toHaveBeenCalled();
		expect(onOpenChange).not.toHaveBeenCalled();
	});
});

describe("AppSettings — project pages", () => {
	const project = { id: "p1", name: "Shop", path: "/p1" };

	beforeEach(() => {
		useProjectStore.setState({ projects: [project] as never, selectedProjectId: "p1" });
	});

	it("lands on the project general page and saves the project too", async () => {
		const handleSave = vi.fn().mockResolvedValue(undefined);
		projectHook = { error: null, envError: null, isSaving: false, handleSave };
		render(<AppSettingsDialog open onOpenChange={onOpenChange} />);
		expect(screen.getByTestId("page-project")).toHaveAttribute("data-section", "general");
		expect(screen.getByTestId("page-project")).toHaveTextContent("p1");
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save Settings" })));
		expect(handleSave).toHaveBeenCalled();
		handleSave.mock.calls[0][0]();
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("keeps the dialog open on a project error and shows it", async () => {
		projectHook = {
			error: null,
			envError: "env refused",
			isSaving: false,
			handleSave: vi.fn().mockResolvedValue(undefined),
		};
		render(<AppSettingsDialog open onOpenChange={onOpenChange} initialProjectSection="jira" />);
		expect(screen.getByTestId("page-project")).toHaveAttribute("data-section", "jira");
		expect(screen.getByRole("alert")).toHaveTextContent("env refused");
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save Settings" })));
		expect(onOpenChange).not.toHaveBeenCalled();

		projectHook = { ...projectHook, envError: null, error: "bad config" };
		navigate({ section: "display" });
		navigate({ projectSection: "github" });
		expect(screen.getByRole("alert")).toHaveTextContent("bad config");
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Save Settings" })));
		expect(onOpenChange).not.toHaveBeenCalled();
	});

	it("shows the project saving state", () => {
		projectHook = { error: null, envError: null, isSaving: true, handleSave: vi.fn() };
		render(<AppSettingsDialog open onOpenChange={onOpenChange} initialProjectSection="general" />);
		expect(screen.getByRole("button", { name: /Saving/ })).toBeDisabled();
	});

	it("moves to the project once one appears, then stays where the person went", () => {
		useProjectStore.setState({ projects: [], selectedProjectId: null });
		const view = render(<AppSettingsDialog open onOpenChange={onOpenChange} />);
		expect(screen.getByTestId("page-appearance")).toBeInTheDocument();
		act(() =>
			useProjectStore.setState({ projects: [project] as never, selectedProjectId: "p1" }),
		);
		expect(screen.getByTestId("page-project")).toHaveAttribute("data-section", "general");
		navigate({ section: "debug" });
		act(() => useProjectStore.setState({ selectedProjectId: null }));
		act(() => useProjectStore.setState({ selectedProjectId: "p1" }));
		expect(screen.getByTestId("page-debug")).toBeInTheDocument();
		view.unmount();
	});

	it("selects the project the caller names", () => {
		const selectProject = vi.fn();
		useProjectStore.setState({ selectProject });
		render(<AppSettingsDialog open onOpenChange={onOpenChange} initialProjectId="p2" />);
		expect(selectProject).toHaveBeenCalledWith("p2");
	});

	it("ignores navigation events once closed, and empty ones while open", () => {
		const view = render(<AppSettingsDialog open onOpenChange={onOpenChange} initialSection="display" />);
		navigate({});
		expect(screen.getByTestId("page-display")).toBeInTheDocument();
		view.rerender(<AppSettingsDialog open={false} onOpenChange={onOpenChange} />);
		navigate({ section: "debug" });
		view.rerender(<AppSettingsDialog open onOpenChange={onOpenChange} initialSection="display" />);
		expect(screen.getByTestId("page-display")).toBeInTheDocument();
	});
});

describe("AppSettings — navigation", () => {
	it("folds a group, folds the whole navigation and navigates from the icons", () => {
		useProjectStore.setState({
			projects: [{ id: "p1", name: "Shop", path: "/p1" }] as never,
			selectedProjectId: "p1",
		});
		openAt("display");
		expect(nav().getByRole("button", { name: "Language" })).toBeInTheDocument();
		const display = nav().getByRole("button", { name: "Display" });
		expect(display).toHaveAttribute("aria-current", "page");
		fireEvent.click(nav().getByRole("button", { name: "Language" }));
		expect(screen.getByTestId("page-language")).toBeInTheDocument();
		fireEvent.click(nav().getByRole("button", { name: "General" }));
		expect(screen.getByTestId("page-project")).toBeInTheDocument();

		const groupHeader = nav().getByText("Language").closest("div.space-y-1")
			?.parentElement?.querySelector("button.wp-kicker") as HTMLElement;
		fireEvent.click(groupHeader);
		expect(nav().queryByRole("button", { name: "Language" })).not.toBeInTheDocument();
		fireEvent.click(groupHeader);
		expect(nav().getByRole("button", { name: "Language" })).toBeInTheDocument();

		const buttons = nav().getAllByRole("button");
		const foldAll = buttons.find((b) => b.querySelector(".rotate-180")) as HTMLElement;
		fireEvent.click(foldAll);
		const icons = nav()
			.getAllByRole("button")
			.filter((b) => b.getAttribute("title"));
		for (const icon of icons) fireEvent.click(icon);
		expect(screen.getByTestId(/^page-/)).toBeInTheDocument();
		fireEvent.click(nav().getAllByRole("button")[0]);
		expect(nav().getByRole("button", { name: "Language" })).toBeInTheDocument();
	});

	it("opens the setup hub and the wizard from the navigation", () => {
		const onOpenSetupHub = vi.fn();
		const onRerunWizard = vi.fn();
		openAt("display", { onOpenSetupHub, onRerunWizard });
		fireEvent.click(nav().getByRole("button", { name: /Re-run|Relancer/ }));
		expect(onRerunWizard).toHaveBeenCalled();
		const hub = nav()
			.getAllByRole("button")
			.find((b) => b.className.includes("wp-tone-accent")) as HTMLElement;
		fireEvent.click(hub);
		expect(onOpenSetupHub).toHaveBeenCalled();
		expect(onOpenChange).toHaveBeenCalledTimes(2);
	});

	it("clears the filter with its button, then with Escape, and closes it on blur when empty", async () => {
		openAt("display");
		fireEvent.click(nav().getByRole("button", { name: /Search settings/ }));
		await act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
		const input = nav().getByRole("textbox", { name: /Search settings/ });
		fireEvent.change(input, { target: { value: "zzzz-nothing" } });
		expect(nav().getByText(/No settings|Aucun/)).toBeInTheDocument();
		fireEvent.mouseDown(nav().getByRole("button", { name: /Clear/ }));
		fireEvent.click(nav().getByRole("button", { name: /Clear/ }));
		expect(input).toHaveValue("");
		fireEvent.change(input, { target: { value: "lang" } });
		input.focus();
		fireEvent.keyDown(input, { key: "Escape" });
		expect(nav().queryByRole("textbox")).not.toBeInTheDocument();
		expect(onOpenChange).not.toHaveBeenCalled();

		fireEvent.click(nav().getByRole("button", { name: /Search settings/ }));
		fireEvent.change(nav().getByRole("textbox"), { target: { value: "lang" } });
		fireEvent.blur(nav().getByRole("textbox"));
		expect(nav().getByRole("textbox")).toBeInTheDocument();
		fireEvent.change(nav().getByRole("textbox"), { target: { value: " " } });
		fireEvent.blur(nav().getByRole("textbox"));
		expect(nav().queryByRole("textbox")).not.toBeInTheDocument();
	});
});
