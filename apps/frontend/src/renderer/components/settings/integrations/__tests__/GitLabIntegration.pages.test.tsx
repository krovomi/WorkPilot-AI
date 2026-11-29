/**
 * The GitLab settings page as a person uses it: glab detection and install,
 * the glab sign-in (and its end), the project picker after it, the token and
 * project fields, the connection status, the default branch and auto-sync.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { GitLabSyncStatus, ProjectEnvConfig, ProjectSettings } from "../../../../../shared/types";
import { GitLabIntegration } from "../GitLabIntegration";

vi.mock("../ForgeAccountPicker", () => ({
	ForgeAccountPicker: (props: { onChange: (id: string) => void }) => (
		<button type="button" onClick={() => props.onChange("acc-1")}>
			use saved account
		</button>
	),
}));
vi.mock("../ForgeBindingNotice", () => ({ ForgeBindingNotice: () => null }));

const api = {
	checkGitLabCli: vi.fn(),
	installGitLabCli: vi.fn(),
	startGitLabAuth: vi.fn(),
	checkGitLabAuth: vi.fn(),
	getGitLabToken: vi.fn(),
	getGitLabUser: vi.fn(),
	listGitLabUserProjects: vi.fn(),
	getGitBranches: vi.fn(),
	detectMainBranch: vi.fn(),
};

type Options = {
	status?: GitLabSyncStatus | null;
	checking?: boolean;
	projectPath?: string;
	settings?: ProjectSettings;
	withSettings?: boolean;
};

const updates: Partial<ProjectEnvConfig>[] = [];
let latestSettings: ProjectSettings | undefined;

function Harness({ initial, options }: { initial: Partial<ProjectEnvConfig>; options: Options }) {
	const [env, setEnv] = useState(initial as ProjectEnvConfig);
	const [settings, setSettings] = useState<ProjectSettings>(options.settings ?? ({} as ProjectSettings));
	latestSettings = settings;
	return (
		<GitLabIntegration
			envConfig={env}
			updateEnvConfig={(u) => {
				updates.push(u);
				setEnv((prev) => ({ ...prev, ...u }));
			}}
			showGitLabToken={false}
			setShowGitLabToken={vi.fn()}
			gitLabConnectionStatus={options.status ?? null}
			isCheckingGitLab={options.checking ?? false}
			projectPath={options.projectPath}
			projectId="p1"
			settings={options.withSettings === false ? undefined : settings}
			setSettings={options.withSettings === false ? undefined : setSettings}
		/>
	);
}

async function show(initial: Partial<ProjectEnvConfig> = { gitlabEnabled: true }, options: Options = {}) {
	let view!: ReturnType<typeof render>;
	await act(async () => {
		view = render(<Harness initial={initial} options={options} />);
	});
	return view;
}

const click = (name: string | RegExp) =>
	act(async () => fireEvent.click(screen.getByRole("button", { name })));
const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	updates.length = 0;
	for (const fn of Object.values(api)) fn.mockReset();
	Object.assign(window.electronAPI, api);
	api.checkGitLabCli.mockResolvedValue({ success: true, data: { installed: true, version: "1.50.0" } });
	api.startGitLabAuth.mockResolvedValue({ success: true });
	api.checkGitLabAuth.mockResolvedValue({ success: true, data: { authenticated: true } });
	api.getGitLabToken.mockResolvedValue({ success: true, data: { token: "••••" } });
	api.getGitLabUser.mockResolvedValue({ success: true, data: { username: "ada" } });
	api.listGitLabUserProjects.mockResolvedValue({ success: true, data: { projects: [] } });
	api.getGitBranches.mockResolvedValue({ success: true, data: ["main", "develop", "feature/x"] });
	api.detectMainBranch.mockResolvedValue({ success: true, data: "main" });
});

afterEach(() => {
	vi.useRealTimers();
	vi.clearAllMocks();
});

describe("GitLab settings — page", () => {
	it("shows nothing before the configuration is read, and turns the sync on", async () => {
		const empty = render(
			<GitLabIntegration
				envConfig={null}
				updateEnvConfig={vi.fn()}
				showGitLabToken={false}
				setShowGitLabToken={vi.fn()}
				gitLabConnectionStatus={null}
				isCheckingGitLab={false}
			/>,
		);
		await act(async () => undefined);
		expect(empty.container).toBeEmptyDOMElement();
		empty.unmount();

		await show({ gitlabEnabled: false });
		expect(screen.queryByText("Personal Access Token")).not.toBeInTheDocument();
		await act(async () => fireEvent.click(screen.getByRole("switch")));
		expect(updates).toContainEqual({ gitlabEnabled: true });
		expect(screen.getByText("Personal Access Token")).toBeInTheDocument();
	});

	it("edits the instance, the token, the project and auto-sync", async () => {
		await show({ gitlabEnabled: true, gitlabInstanceUrl: "https://git.acme.dev" });
		expect(screen.getByText("GitLab Settings").closest("a")).toHaveAttribute(
			"href",
			"https://git.acme.dev/-/user_settings/personal_access_tokens",
		);
		fireEvent.change(screen.getByDisplayValue("https://git.acme.dev"), {
			target: { value: "https://gitlab.com" },
		});
		expect(updates).toContainEqual({ gitlabInstanceUrl: "https://gitlab.com" });
		fireEvent.change(screen.getByPlaceholderText("glpat-xxxxxxxxxxxxxxxxxxxx"), {
			target: { value: "glpat-test" },
		});
		expect(updates).toContainEqual({ gitlabToken: "glpat-test" });
		fireEvent.change(screen.getByPlaceholderText("group/project"), { target: { value: "acme/shop" } });
		expect(updates).toContainEqual({ gitlabProject: "acme/shop" });
		const switches = screen.getAllByRole("switch");
		await act(async () => fireEvent.click(switches[switches.length - 1]));
		expect(updates).toContainEqual({ gitlabAutoSync: true });
		// Token and project set: the connection status appears.
		expect(screen.getByText("Connection Status")).toBeInTheDocument();
	});

	it("shows the default instance when none is set", async () => {
		await show();
		expect(screen.getByDisplayValue("https://gitlab.com")).toBeInTheDocument();
		expect(screen.getByText("GitLab Settings").closest("a")).toHaveAttribute(
			"href",
			"https://gitlab.com/-/user_settings/personal_access_tokens",
		);
	});

	it("with a saved account, only asks for the project", async () => {
		await show({ gitlabEnabled: true });
		await click("use saved account");
		expect(updates).toContainEqual({ gitlabAccountId: "acc-1" });
		expect(screen.queryByText("Personal Access Token")).not.toBeInTheDocument();
		expect(screen.queryByText("GitLab Instance")).not.toBeInTheDocument();
		fireEvent.change(screen.getByPlaceholderText("group/project"), { target: { value: "acme/api" } });
		expect(screen.getByText("Connection Status")).toBeInTheDocument();
	});

	it.each<[string, Options, string]>([
		["while checking", { checking: true }, "Checking..."],
		["refused", { status: { connected: false, error: "401 Unauthorized" } as GitLabSyncStatus }, "401 Unauthorized"],
		["not connected", { status: null }, "Not connected"],
	])("says the connection state %s", async (_name, options, text) => {
		await show({ gitlabEnabled: true, gitlabToken: "t", gitlabProject: "acme/shop" }, options);
		expect(screen.getByText(text)).toBeInTheDocument();
		expect(screen.queryByText("Issues Available")).not.toBeInTheDocument();
	});

	it("says which project it is connected to, its description and that issues are there", async () => {
		await show(
			{ gitlabEnabled: true, gitlabToken: "t", gitlabProject: "acme/shop" },
			{
				status: {
					connected: true,
					projectPathWithNamespace: "acme/shop",
					projectDescription: "The shop",
				} as GitLabSyncStatus,
			},
		);
		expect(screen.getByText("Connected to acme/shop")).toBeInTheDocument();
		expect(screen.getByText("The shop")).toBeInTheDocument();
		expect(screen.getByText("Issues Available")).toBeInTheDocument();
	});

	it("leaves out a missing project description", async () => {
		await show(
			{ gitlabEnabled: true, gitlabToken: "t", gitlabProject: "acme/shop" },
			{ status: { connected: true, projectPathWithNamespace: "acme/shop" } as GitLabSyncStatus },
		);
		expect(screen.getByText("Connected to acme/shop")).toBeInTheDocument();
		expect(screen.queryByText("The shop")).not.toBeInTheDocument();
	});
});

describe("GitLab settings — glab", () => {
	it("shows the installed glab version", async () => {
		await show();
		expect(screen.getByText("1.50.0")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /Use OAuth Instead/ })).not.toBeDisabled();
	});

	it.each([
		["an installed glab without a version", () => Promise.resolve({ success: true, data: { installed: true } })],
	])("hides the version line for %s", async (_name, outcome) => {
		api.checkGitLabCli.mockImplementation(outcome);
		await show();
		expect(screen.queryByText("GitLab CLI installed:")).not.toBeInTheDocument();
		expect(screen.queryByText("GitLab CLI Required")).not.toBeInTheDocument();
	});

	it.each([
		["a missing glab", () => Promise.resolve({ success: true, data: { installed: false } })],
		["an unreadable answer", () => Promise.resolve({ success: false })],
		["a failed check", () => Promise.reject(new Error("ipc"))],
	])("asks to install glab for %s, and blocks OAuth", async (_name, outcome) => {
		api.checkGitLabCli.mockImplementation(outcome);
		await show();
		expect(screen.getByText("GitLab CLI Required")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: /Use OAuth Instead/ })).toBeDisabled();
		expect(screen.getByText("Learn more").closest("a")).toHaveAttribute(
			"href",
			"https://gitlab.com/-/../gitlab-org/cli#installation".replace("/-/..", ""),
		);
	});

	it("installs glab, then checks it again five seconds later", async () => {
		api.checkGitLabCli.mockResolvedValueOnce({ success: true, data: { installed: false } });
		await show();
		api.installGitLabCli.mockResolvedValueOnce({ success: true });
		await click(/Install glab/);
		expect(screen.getByText(/Installation started in your terminal/)).toBeInTheDocument();
		expect(api.checkGitLabCli).toHaveBeenCalledTimes(1);
		await wait(5000);
		expect(api.checkGitLabCli).toHaveBeenCalledTimes(2);
		expect(screen.queryByText("GitLab CLI Required")).not.toBeInTheDocument();
		expect(screen.getByText("1.50.0")).toBeInTheDocument();
	});

	it("checks glab again on demand after an install, and again by itself", async () => {
		let answer!: (value: unknown) => void;
		api.checkGitLabCli
			// on opening
			.mockResolvedValueOnce({ success: true, data: { installed: false } })
			// on demand, still running for a while
			.mockReturnValueOnce(
				new Promise((resolve) => {
					answer = resolve;
				}),
			)
			// by itself, five seconds after the install began
			.mockRejectedValueOnce(new Error("ipc"))
			// on demand, after a second install
			.mockResolvedValueOnce({ success: true, data: { installed: true } });
		await show();
		api.installGitLabCli.mockResolvedValue({ success: true });
		await click(/Install glab/);
		// While a check runs, the install panel waits for its answer.
		fireEvent.click(screen.getByRole("button", { name: "Refresh" }));
		expect(screen.queryByRole("button", { name: "Refresh" })).toBeNull();
		await act(async () => answer({ success: false }));
		expect(screen.getByText("GitLab CLI Required")).toBeInTheDocument();
		// The install still runs until its own check.
		expect(screen.getByRole("button", { name: /Installing/ })).toBeDisabled();
		await wait(5000);
		expect(screen.getByRole("button", { name: /Install glab/ })).not.toBeDisabled();
		expect(screen.getByText("GitLab CLI Required")).toBeInTheDocument();

		await click(/Install glab/);
		await click("Refresh");
		expect(screen.queryByText("GitLab CLI Required")).not.toBeInTheDocument();
		expect(screen.queryByText("GitLab CLI installed:")).not.toBeInTheDocument();
	});

	it.each([
		["refused", () => Promise.resolve({ success: false })],
		["failed", () => Promise.reject(new Error("no package manager"))],
	])("lets the person try the install again when it %s", async (_name, outcome) => {
		api.checkGitLabCli.mockResolvedValue({ success: true, data: { installed: false } });
		await show();
		api.installGitLabCli.mockImplementationOnce(outcome);
		await click(/Install glab/);
		expect(screen.getByRole("button", { name: /Install glab/ })).not.toBeDisabled();
		expect(screen.queryByText(/Installation started/)).not.toBeInTheDocument();
	});

	it("shows the install as running", async () => {
		api.checkGitLabCli.mockResolvedValue({ success: true, data: { installed: false } });
		await show();
		api.installGitLabCli.mockReturnValueOnce(new Promise(() => undefined));
		await click(/Install glab/);
		expect(screen.getByRole("button", { name: /Installing/ })).toBeDisabled();
	});
});

describe("GitLab settings — glab sign-in", () => {
	it("signs in, keeps glab's token mask, then lists the person's projects to pick one", async () => {
		api.listGitLabUserProjects.mockResolvedValue({
			success: true,
			data: {
				projects: [
					{ pathWithNamespace: "acme/shop", description: "The shop", visibility: "private" },
					{ pathWithNamespace: "acme/blog", description: null, visibility: "public" },
				],
			},
		});
		await show({ gitlabEnabled: true, gitlabInstanceUrl: "https://git.acme.dev/" });
		await click(/Use OAuth Instead/);
		expect(api.startGitLabAuth).toHaveBeenCalledWith("git.acme.dev");
		expect(screen.getByText("Authenticating with glab CLI...")).toBeInTheDocument();
		await wait(3000);
		expect(updates).toContainEqual({ gitlabToken: "••••", gitlabAuthMethod: "oauth" });
		expect(screen.getByText("Connected via GitLab CLI")).toBeInTheDocument();
		expect(screen.getByText("Authenticated as ada")).toBeInTheDocument();
		expect(api.listGitLabUserProjects).toHaveBeenCalledWith("git.acme.dev");

		await click(/Select a project/);
		expect(screen.getByText("The shop")).toBeInTheDocument();
		fireEvent.change(screen.getByPlaceholderText("Search projects..."), { target: { value: "zzz" } });
		expect(screen.getByText("No matching projects")).toBeInTheDocument();
		fireEvent.change(screen.getByPlaceholderText("Search projects..."), { target: { value: "SHOP" } });
		expect(screen.queryByText("acme/blog")).not.toBeInTheDocument();
		fireEvent.change(screen.getByPlaceholderText("Search projects..."), { target: { value: "the" } });
		await click(/acme\/shop/);
		expect(updates).toContainEqual({ gitlabProject: "acme/shop" });
		expect(screen.getByText(/^Selected/)).toBeInTheDocument();
		expect(screen.queryByPlaceholderText("Search projects...")).not.toBeInTheDocument();

		// The picked project stays marked when the list opens again.
		await click(/acme\/shop/);
		expect(screen.getByPlaceholderText("Search projects...")).toHaveValue("");
		await click(/acme\/blog/);
		expect(updates).toContainEqual({ gitlabProject: "acme/blog" });

		await click("Refresh the projects");
		expect(api.listGitLabUserProjects).toHaveBeenCalledTimes(2);
		await click("Enter Manually");
		expect(screen.getByText("Personal Access Token")).toBeInTheDocument();
	});

	it("keeps checking until glab says it is signed in, without a token or a name", async () => {
		api.checkGitLabAuth
			.mockResolvedValueOnce({ success: true, data: { authenticated: false } })
			.mockRejectedValueOnce(new Error("glab busy"))
			.mockResolvedValue({ success: true, data: { authenticated: true } });
		api.getGitLabToken.mockResolvedValue({ success: false });
		api.getGitLabUser.mockResolvedValue({ success: false });
		await show();
		await click(/Use OAuth Instead/);
		await wait(3000);
		expect(api.checkGitLabAuth).toHaveBeenCalledTimes(1);
		await wait(2000);
		await wait(2000);
		expect(api.checkGitLabAuth).toHaveBeenCalledTimes(3);
		expect(screen.getByText("Connected via GitLab CLI")).toBeInTheDocument();
		expect(screen.queryByText(/Authenticated as/)).not.toBeInTheDocument();
		expect(updates.some((u) => "gitlabToken" in u)).toBe(false);
		expect(api.startGitLabAuth).toHaveBeenCalledWith(undefined);
	});

	it("stays on the sign-in when reading the account throws", async () => {
		api.getGitLabToken.mockRejectedValue(new Error("ipc"));
		await show();
		await click(/Use OAuth Instead/);
		await wait(3000);
		expect(screen.getByText("Authenticating with glab CLI...")).toBeInTheDocument();
	});

	it("stops checking once the person goes back to the token", async () => {
		api.checkGitLabAuth.mockResolvedValue({ success: true, data: { authenticated: false } });
		await show();
		await click(/Use OAuth Instead/);
		await click("Use Manual Token");
		await wait(10_000);
		expect(api.checkGitLabAuth).not.toHaveBeenCalled();
		expect(screen.getByText("Personal Access Token")).toBeInTheDocument();
	});

	it("drops a check that answers after the person went back to the token", async () => {
		let answer!: (value: unknown) => void;
		api.checkGitLabAuth.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		await show();
		await click(/Use OAuth Instead/);
		await wait(3000);
		await click("Use Manual Token");
		await act(async () => answer({ success: true, data: { authenticated: true } }));
		expect(api.getGitLabToken).not.toHaveBeenCalled();
		expect(screen.getByText("Personal Access Token")).toBeInTheDocument();
	});

	it("stops checking when the page closes", async () => {
		api.checkGitLabAuth.mockResolvedValue({ success: true, data: { authenticated: false } });
		const view = await show();
		await click(/Use OAuth Instead/);
		await wait(3000);
		expect(api.checkGitLabAuth).toHaveBeenCalledTimes(1);
		view.unmount();
		await wait(10_000);
		expect(api.checkGitLabAuth).toHaveBeenCalledTimes(1);
	});

	it.each([
		["refused", () => Promise.resolve({ success: false })],
		["failed", () => Promise.reject(new Error("ipc"))],
	])("goes back to the token, saying why, when the sign-in %s to start", async (_name, outcome) => {
		api.startGitLabAuth.mockImplementationOnce(outcome);
		await show();
		await click(/Use OAuth Instead/);
		expect(screen.getByRole("alert")).toHaveTextContent("The glab sign-in could not start.");
		expect(screen.getByText("Personal Access Token")).toBeInTheDocument();
		await wait(10_000);
		expect(api.checkGitLabAuth).not.toHaveBeenCalled();

		// Trying again clears the message.
		await click(/Use OAuth Instead/);
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("goes back to a token of the person's choice after signing in", async () => {
		await show();
		await click(/Use OAuth Instead/);
		await wait(3000);
		await click("Use Different Token");
		expect(screen.getByText("Personal Access Token")).toBeInTheDocument();
	});

	it.each([
		["refused with a reason", () => Promise.resolve({ success: false, error: "403 Forbidden" }), "403 Forbidden"],
		["refused", () => Promise.resolve({ success: true, data: {} }), "Failed to load projects"],
		["failed", () => Promise.reject(new Error("timeout")), "timeout"],
		["failed oddly", () => Promise.reject("odd"), "Failed to load projects"],
	])("says why the projects could not be listed when the call %s", async (_name, outcome, message) => {
		api.listGitLabUserProjects.mockImplementation(outcome);
		await show();
		await click(/Use OAuth Instead/);
		await wait(3000);
		expect(screen.getByText(message)).toBeInTheDocument();
		await click(/Select a project/);
		expect(screen.getByText("No projects found")).toBeInTheDocument();
	});

	it("shows the projects as loading", async () => {
		await show();
		await click(/Use OAuth Instead/);
		api.listGitLabUserProjects.mockReturnValueOnce(new Promise(() => undefined));
		await wait(3000);
		expect(screen.getByText("Loading projects...").closest("button")).toBeDisabled();
		expect(screen.getByRole("button", { name: "Refresh the projects" })).toBeDisabled();
	});

	it("shows a picked project the list does not hold", async () => {
		await show({ gitlabEnabled: true, gitlabProject: "acme/old" });
		await click(/Use OAuth Instead/);
		await wait(3000);
		expect(screen.getAllByText("acme/old").length).toBeGreaterThan(0);
	});
});

describe("GitLab settings — default branch", () => {
	it("lists the branches, auto-detects the default and lets the person pick or reset it", async () => {
		await show({ gitlabEnabled: true }, { projectPath: "/p1" });
		expect(api.getGitBranches).toHaveBeenCalledWith("/p1");
		expect(api.detectMainBranch).toHaveBeenCalledWith("/p1");
		expect(updates).toContainEqual({ defaultBranch: "main" });
		expect(latestSettings?.mainBranch).toBe("main");
		expect(screen.getByText("All new tasks will branch from")).toBeInTheDocument();

		await click(/^main$/);
		fireEvent.change(screen.getByPlaceholderText("Search branches..."), { target: { value: "zzz" } });
		expect(screen.getByText("No matching branches")).toBeInTheDocument();
		fireEvent.change(screen.getByPlaceholderText("Search branches..."), { target: { value: "DEV" } });
		await click("develop");
		expect(updates).toContainEqual({ defaultBranch: "develop" });
		expect(latestSettings?.mainBranch).toBe("develop");

		await click(/develop/);
		await click("Auto-detect (main/master)");
		expect(updates).toContainEqual({ defaultBranch: "" });
		expect(screen.queryByText("All new tasks will branch from")).not.toBeInTheDocument();

		await click("Refresh the branches");
		expect(api.getGitBranches).toHaveBeenCalledTimes(2);
	});

	it("keeps a branch already chosen, and updates only the CLI value without project settings", async () => {
		await show({ gitlabEnabled: true, defaultBranch: "trunk" }, { projectPath: "/p1", withSettings: false });
		expect(api.detectMainBranch).not.toHaveBeenCalled();
		await click(/trunk/);
		await click("feature/x");
		expect(updates).toContainEqual({ defaultBranch: "feature/x" });
	});

	it("keeps the project's main branch over the CLI value", async () => {
		await show(
			{ gitlabEnabled: true, defaultBranch: "trunk" },
			{ projectPath: "/p1", settings: { mainBranch: "release" } as ProjectSettings },
		);
		expect(screen.getAllByText("release").length).toBeGreaterThan(0);
	});

	it("leaves the branch unset when none can be detected", async () => {
		api.detectMainBranch.mockResolvedValue({ success: false });
		api.getGitBranches.mockResolvedValue({ success: true, data: [] });
		await show({ gitlabEnabled: true }, { projectPath: "/p1" });
		expect(updates.some((u) => "defaultBranch" in u)).toBe(false);
		await click(/Auto-detect/);
		expect(screen.getByText("No branches found")).toBeInTheDocument();
	});

	it.each([
		["refused with a reason", () => Promise.resolve({ success: false, error: "not a git repository" }), "not a git repository"],
		["refused", () => Promise.resolve({ success: false }), "Failed to load branches"],
		["failed", () => Promise.reject(new Error("git missing")), "git missing"],
		["failed oddly", () => Promise.reject("odd"), "Failed to load branches"],
	])("says why the branches could not be read when the call %s", async (_name, outcome, message) => {
		api.getGitBranches.mockImplementation(outcome);
		await show({ gitlabEnabled: true }, { projectPath: "/p1" });
		expect(screen.getByText(message)).toBeInTheDocument();
	});

	it("shows the branches as loading, and reads none without a project folder or while off", async () => {
		api.getGitBranches.mockReturnValueOnce(new Promise(() => undefined));
		const view = await show({ gitlabEnabled: true }, { projectPath: "/p1" });
		expect(screen.getByText("Loading branches...").closest("button")).toBeDisabled();
		view.unmount();
		api.getGitBranches.mockClear();
		await show({ gitlabEnabled: true });
		expect(screen.queryByText("Default Branch")).not.toBeInTheDocument();
		await show({ gitlabEnabled: false }, { projectPath: "/p2" });
		expect(api.getGitBranches).not.toHaveBeenCalled();
	});
});
