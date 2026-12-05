import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "@shared/types";
import { DEFAULT_PHASE_THINKING } from "@shared/constants";
import type { CatalogModel } from "../../../hooks/useProviderModelCatalog";
import { useSettingsStore } from "../../../stores/settings-store";
import { AgentProfileSettings } from "../AgentProfileSettings";
import { pick, selects } from "./select-stub";

vi.mock("../../ui/select", () => import("./select-stub"));

let selectedProvider: string | null = null;
vi.mock("../../ProviderContext", () => ({
	useProviderContext: () => ({ selectedProvider }),
}));

let catalog: CatalogModel[] = [];
vi.mock("../../../hooks/useProviderModelCatalog", () => ({
	useProviderModelCatalog: () => ({
		models: catalog,
		source: "static",
		fetchedAt: null,
		error: null,
		loading: false,
		refresh: () => undefined,
	}),
}));

vi.mock("../../ModelCatalogStatus", () => ({
	ModelCatalogStatus: () => null,
}));

const saveSettings = vi.fn();

function start(settings: Partial<AppSettings>) {
	useSettingsStore.setState({ settings: settings as AppSettings });
	return render(<AgentProfileSettings />);
}

function settings(): AppSettings {
	return useSettingsStore.getState().settings;
}

const claudeModels: CatalogModel[] = [
	{ value: "claude-opus-4-6", label: "Opus" },
	{ value: "claude-sonnet-4-5", label: "Sonnet" },
	{ value: "claude-haiku-4-5", label: "Haiku" },
];

beforeEach(() => {
	selectedProvider = null;
	catalog = claudeModels;
	saveSettings.mockReset();
	saveSettings.mockResolvedValue({ success: true });
	Object.assign(window.electronAPI, { saveSettings });
});

describe("AgentProfileSettings with Claude", () => {
	it("shows the profiles, picks one and drops the custom phases", async () => {
		start({
			selectedAgentProfile: "balanced",
			customPhaseModels: {
				spec: "opus",
				planning: "opus",
				coding: "opus",
				qa: "opus",
			},
		});
		expect(screen.getByText("Auto (Optimized)")).toBeInTheDocument();
		expect(screen.getByText("Customized")).toBeInTheDocument();
		expect(screen.getAllByText(/Ultra Think/).length).toBeGreaterThan(0);
		expect(
			screen.getByText(
				"These model settings apply to your Claude account. You can customize them per phase or reset to your profile defaults.",
			),
		).toBeInTheDocument();

		fireEvent.click(screen.getByText("Quick Edits"));
		await waitFor(() =>
			expect(saveSettings).toHaveBeenCalledWith({
				selectedAgentProfile: "quick",
				customPhaseModels: undefined,
				customPhaseThinking: undefined,
			}),
		);
		await waitFor(() =>
			expect(screen.queryByText("Customized")).not.toBeInTheDocument(),
		);
	});

	it("falls back to the first profile for an unknown id and saves a phase model and thinking level", async () => {
		const view = start({ selectedAgentProfile: "gone" });
		expect(screen.queryByText("Customized")).not.toBeInTheDocument();
		expect(screen.queryByText(/Reset to/)).not.toBeInTheDocument();

		const [specModel, specThinking] = selects(view.container);
		act(() => pick(specModel, "claude-haiku-4-5"));
		await waitFor(() =>
			expect(saveSettings).toHaveBeenCalledWith({
				customPhaseModels: expect.objectContaining({
					spec: "claude-haiku-4-5",
				}),
			}),
		);
		act(() => pick(specThinking, "none"));
		await waitFor(() =>
			expect(saveSettings).toHaveBeenLastCalledWith({
				customPhaseThinking: expect.objectContaining({ spec: "none" }),
			}),
		);

		fireEvent.click(
			await screen.findByRole("button", {
				name: /Reset to Auto \(Optimized\) defaults/,
			}),
		);
		await waitFor(() =>
			expect(saveSettings).toHaveBeenLastCalledWith({
				customPhaseModels: undefined,
				customPhaseThinking: undefined,
			}),
		);
	});

	it("treats custom phases equal to the profile as not customized", () => {
		start({ selectedAgentProfile: "balanced", customPhaseThinking: DEFAULT_PHASE_THINKING });
		expect(screen.queryByText("Customized")).not.toBeInTheDocument();
	});

	it("treats the claude id as Claude", () => {
		selectedProvider = "claude";
		start({});
		expect(screen.getByText("Auto (Optimized)")).toBeInTheDocument();
		expect(saveSettings).not.toHaveBeenCalled();
	});

	it("folds and unfolds the phase configuration", () => {
		const view = start({});
		expect(selects(view.container)).toHaveLength(8);
		fireEvent.click(screen.getByText("Phase Configuration"));
		expect(selects(view.container)).toHaveLength(0);
		fireEvent.click(screen.getByText("Phase Configuration"));
		expect(selects(view.container)).toHaveLength(8);
	});
});

describe("AgentProfileSettings with another provider", () => {
	it("saves the flagship defaults of a new provider, with thinking when it supports it", async () => {
		selectedProvider = "openai";
		catalog = [
			{ value: "gpt-5", label: "GPT-5", tier: "flagship", supportsThinking: true },
			{ value: "gpt-5-mini", label: "GPT-5 mini", tier: "fast" },
		];
		start({ providerPhaseThinking: { other: DEFAULT_PHASE_THINKING } });
		expect(screen.getByText("Active provider: Openai")).toBeInTheDocument();
		expect(screen.getByText("Flagship model: GPT-5")).toBeInTheDocument();
		await waitFor(() => expect(saveSettings).toHaveBeenCalled());
		const saved = saveSettings.mock.calls[0][0];
		expect(Object.keys(saved.providerPhaseModels)).toEqual(["openai"]);
		expect(saved.providerPhaseThinking.other).toEqual(DEFAULT_PHASE_THINKING);
		expect(saved.providerPhaseThinking.openai).toEqual(DEFAULT_PHASE_THINKING);
		await waitFor(() =>
			expect(screen.getByText("Reset to provider defaults")).toBeInTheDocument(),
		);
		expect(screen.getAllByText("Flagship").length).toBeGreaterThan(0);
	});

	it("saves only models for a provider without thinking, and resets them", async () => {
		catalog = [{ value: "glm-4.6", label: "GLM" }];
		const view = start({
			selectedProvider: "zai",
			providerPhaseModels: { openai: { spec: "a", planning: "a", coding: "a", qa: "a" } },
		});
		await waitFor(() => expect(saveSettings).toHaveBeenCalled());
		const saved = saveSettings.mock.calls[0][0];
		expect(saved.providerPhaseThinking).toBeUndefined();
		expect(saved.providerPhaseModels.openai).toBeDefined();
		expect(screen.queryByText(/Flagship model/)).not.toBeInTheDocument();
		await waitFor(() => expect(selects(view.container)).toHaveLength(4));

		act(() => pick(selects(view.container)[1], "glm-4.6"));
		await waitFor(() =>
			expect(saveSettings).toHaveBeenLastCalledWith({
				providerPhaseModels: expect.objectContaining({
					zai: expect.objectContaining({ planning: "glm-4.6" }),
				}),
			}),
		);

		fireEvent.click(screen.getByText("Reset to provider defaults"));
		await waitFor(() =>
			expect(saveSettings).toHaveBeenLastCalledWith({
				providerPhaseModels: expect.not.objectContaining({ zai: expect.anything() }),
				providerPhaseThinking: {},
			}),
		);
		expect(settings().providerPhaseModels?.openai).toBeDefined();
	});

	it("lets Ollama take a typed model name for a custom phase", async () => {
		selectedProvider = "ollama";
		catalog = [
			{ value: "llama3", label: "Llama 3" },
			{ value: "custom", label: "Custom" },
		];
		const view = start({
			providerPhaseModels: {
				ollama: { spec: "custom", planning: "llama3", coding: "llama3", qa: "llama3" },
			},
			providerPhaseThinking: { ollama: DEFAULT_PHASE_THINKING },
		});
		expect(saveSettings).not.toHaveBeenCalled();
		const field = screen.getByPlaceholderText(
			"Enter model name (e.g. llama3.3:latest)",
		);
		fireEvent.change(field, { target: { value: "qwen3:8b" } });
		await waitFor(() =>
			expect(saveSettings).toHaveBeenLastCalledWith({
				providerPhaseModels: {
					ollama: expect.objectContaining({ spec: "qwen3:8b" }),
				},
			}),
		);

		const [, , planningModel, planningThinking] = selects(view.container);
		act(() => pick(planningModel, "custom"));
		await waitFor(() =>
			expect(saveSettings).toHaveBeenLastCalledWith({
				providerPhaseModels: {
					ollama: expect.objectContaining({ planning: "custom" }),
				},
			}),
		);
		act(() => pick(planningThinking, "high"));
		await waitFor(() =>
			expect(saveSettings).toHaveBeenLastCalledWith({
				providerPhaseThinking: {
					ollama: expect.objectContaining({ planning: "high" }),
				},
			}),
		);
	});

	it("reuses the typed name when the custom entry is picked again", async () => {
		selectedProvider = "ollama";
		catalog = [{ value: "custom", label: "Custom" }];
		const view = start({
			providerPhaseModels: {
				ollama: { spec: "custom", planning: "x", coding: "x", qa: "x" },
			},
		});
		fireEvent.change(
			screen.getByPlaceholderText("Enter model name (e.g. llama3.3:latest)"),
			{ target: { value: "phi4" } },
		);
		await waitFor(() => expect(saveSettings).toHaveBeenCalled());
		act(() => pick(selects(view.container)[0], "custom"));
		await waitFor(() =>
			expect(saveSettings).toHaveBeenLastCalledWith({
				providerPhaseModels: {
					ollama: expect.objectContaining({ spec: "phi4" }),
				},
			}),
		);
	});
});
