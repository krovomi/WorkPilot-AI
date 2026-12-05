import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
	DEFAULT_FEATURE_MODELS,
	DEFAULT_FEATURE_THINKING,
} from "../../../../shared/constants";
import type { AppSettings } from "../../../../shared/types";
import { GeneralSettings } from "../GeneralSettings";
import { pick, selects } from "./select-stub";

vi.mock("../../ui/select", () => import("./select-stub"));
vi.mock("../../ProviderSelector", () => ({
	ProviderSelector: ({ onOpenAccountsSettings }: { onOpenAccountsSettings?: () => void }) => (
		<button type="button" onClick={onOpenAccountsSettings}>
			provider picker
		</button>
	),
}));
vi.mock("../AgentProfileSettings", () => ({ AgentProfileSettings: () => null }));
vi.mock("../CustomProviderConfig", () => ({ CustomProviderConfig: () => null }));
vi.mock("../InterruptedTasksSetting", () => ({ InterruptedTasksSetting: () => null }));

let selectedProvider: string | null = null;
vi.mock("../../ProviderContext", () => ({
	useProviderContext: () => ({ selectedProvider }),
}));
let models = [
	{ value: "claude-sonnet-5-5", label: "Sonnet" },
	{ value: "claude-haiku-5-5", label: "Haiku" },
];
vi.mock("../../../hooks/useProviderModelCatalog", () => ({
	useProviderModelCatalog: () => ({ models }),
}));

const getCliToolsInfo = vi.fn();
const features = Object.keys(DEFAULT_FEATURE_MODELS);

const tool = (path: string, source = "system-path", version?: string) => ({
	found: true,
	path,
	source,
	version,
});

beforeEach(() => {
	vi.clearAllMocks();
	selectedProvider = null;
	models = [
		{ value: "claude-sonnet-5-5", label: "Sonnet" },
		{ value: "claude-haiku-5-5", label: "Haiku" },
	];
	Object.assign(window.electronAPI, { getCliToolsInfo });
	getCliToolsInfo.mockResolvedValue({ success: false });
});

describe("GeneralSettings — agent", () => {
	it("switches terminal naming and opens the accounts page", () => {
		const change = vi.fn();
		const open = vi.fn();
		render(
			<GeneralSettings
				settings={{ autoNameTerminals: false } as AppSettings}
				onSettingsChange={change}
				section="agent"
				onOpenAccountsSettings={open}
			/>,
		);
		expect(getCliToolsInfo).not.toHaveBeenCalled();
		fireEvent.click(screen.getByRole("switch"));
		expect(change).toHaveBeenCalledWith({ autoNameTerminals: true });
		fireEvent.click(screen.getByText("provider picker"));
		expect(open).toHaveBeenCalled();
	});

	it("picks a model and a thinking level per feature, from the defaults", () => {
		const change = vi.fn();
		const view = render(
			<GeneralSettings settings={{} as AppSettings} onSettingsChange={change} section="agent" />,
		);
		const all = selects(view.container);
		expect(all).toHaveLength(features.length * 2);
		// A saved model the provider no longer lists falls back to its first model.
		const opusFeature = features.indexOf("ideation");
		expect(all[opusFeature * 2].dataset.value).toBe("claude-sonnet-5-5");
		act(() => pick(all[0], "claude-haiku-5-5"));
		expect(change).toHaveBeenLastCalledWith({
			featureModels: { ...DEFAULT_FEATURE_MODELS, [features[0]]: "claude-haiku-5-5" },
		});
		act(() => pick(all[1], "ultrathink"));
		expect(change).toHaveBeenLastCalledWith({
			featureThinking: { ...DEFAULT_FEATURE_THINKING, [features[0]]: "ultrathink" },
		});
	});

	it("keeps saved choices, reads a missing level as medium, and hides thinking when unsupported", () => {
		selectedProvider = "zai";
		models = [];
		const view = render(
			<GeneralSettings
				settings={
					{
						featureModels: DEFAULT_FEATURE_MODELS,
						featureThinking: {},
					} as unknown as AppSettings
				}
				onSettingsChange={vi.fn()}
				section="agent"
			/>,
		);
		const all = selects(view.container);
		expect(all).toHaveLength(features.length);
		expect(all[0].dataset.value).toBe("");
	});

	it("shows a saved thinking level", () => {
		const view = render(
			<GeneralSettings
				settings={{ featureThinking: { ...DEFAULT_FEATURE_THINKING, [features[0]]: "low" } } as unknown as AppSettings}
				onSettingsChange={vi.fn()}
				section="agent"
			/>,
		);
		expect(selects(view.container)[1].dataset.value).toBe("low");
		view.rerender(
			<GeneralSettings
				settings={{ featureThinking: {} } as unknown as AppSettings}
				onSettingsChange={vi.fn()}
				section="agent"
			/>,
		);
		expect(selects(view.container)[1].dataset.value).toBe("medium");
	});
});

describe("GeneralSettings — paths", () => {
	it("shows what was detected for each tool and adopts the Claude CLI found", async () => {
		const change = vi.fn();
		getCliToolsInfo.mockResolvedValue({
			success: true,
			data: {
				python: tool("/venv/bin/python", "venv", "3.12.1"),
				git: tool("/usr/bin/git"),
				gh: { found: false },
				glab: tool("/opt/glab", "mystery"),
				claude: tool("/usr/local/bin/claude", "homebrew"),
			},
		});
		render(<GeneralSettings settings={{} as AppSettings} onSettingsChange={change} section="paths" />);
		expect(screen.getAllByText("Detecting...").length).toBeGreaterThan(0);
		await waitFor(() => expect(screen.getByText("/venv/bin/python")).toBeInTheDocument());
		expect(screen.getByText("3.12.1")).toBeInTheDocument();
		expect(screen.getByText("Virtual Environment")).toBeInTheDocument();
		expect(screen.getByText("Not detected")).toBeInTheDocument();
		expect(screen.getByText("mystery")).toBeInTheDocument();
		expect(change).toHaveBeenCalledWith({ claudePath: "/usr/local/bin/claude" });
	});

	it("leaves a Claude path that already matches, or none found, alone", async () => {
		const change = vi.fn();
		getCliToolsInfo.mockResolvedValueOnce({
			success: true,
			data: { python: tool("/p"), git: tool("/g"), gh: tool("/h"), glab: tool("/l"), claude: tool("/c") },
		});
		const view = render(
			<GeneralSettings settings={{ claudePath: "/c" } as AppSettings} onSettingsChange={change} section="paths" />,
		);
		await waitFor(() => expect(screen.getByText("/p")).toBeInTheDocument());
		view.unmount();
		getCliToolsInfo.mockResolvedValueOnce({
			success: true,
			data: { python: tool("/p"), git: tool("/g"), gh: tool("/h"), glab: tool("/l"), claude: { found: false } },
		});
		render(<GeneralSettings settings={{} as AppSettings} onSettingsChange={change} section="paths" />);
		await waitFor(() => expect(screen.getByText("/p")).toBeInTheDocument());
		expect(change).not.toHaveBeenCalled();
	});

	it("edits each path and hides detection once a path is typed", async () => {
		const change = vi.fn();
		const settings = {
			pythonPath: "py",
			gitPath: "git",
			githubCLIPath: "gh",
			gitlabCLIPath: "glab",
			claudePath: "claude",
			autoBuildPath: "/wp",
		} as AppSettings;
		render(<GeneralSettings settings={settings} onSettingsChange={change} section="paths" />);
		await waitFor(() => expect(getCliToolsInfo).toHaveBeenCalled());
		expect(screen.queryByText("Not detected")).not.toBeInTheDocument();
		for (const [id, value] of [
			["pythonPath", "python3"],
			["gitPath", "/usr/bin/git"],
			["githubCLIPath", "/usr/bin/gh"],
			["gitlabCLIPath", "/usr/bin/glab"],
			["claudePath", "/usr/bin/claude"],
			["autoBuildPath", "/opt/wp"],
		]) {
			fireEvent.change(document.getElementById(id) as HTMLElement, { target: { value } });
			expect(change).toHaveBeenLastCalledWith({ ...settings, [id]: value });
		}
	});

	it("survives a failed detection and ignores one answering after unmount", async () => {
		getCliToolsInfo.mockRejectedValueOnce(new Error("ipc"));
		const view = render(
			<GeneralSettings settings={{} as AppSettings} onSettingsChange={vi.fn()} section="paths" />,
		);
		await waitFor(() => expect(screen.getAllByText("Not detected").length).toBe(5));
		view.unmount();

		let answer!: (value: unknown) => void;
		getCliToolsInfo.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const change = vi.fn();
		render(<GeneralSettings settings={{} as AppSettings} onSettingsChange={change} section="paths" />).unmount();
		await act(async () =>
			answer({ success: true, data: { claude: tool("/c") } }),
		);
		expect(change).not.toHaveBeenCalled();
	});
});
