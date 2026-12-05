import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { ProviderModel } from "../../../../shared/constants/models";
import type { AppSettings } from "../../../../shared/types";
import { useSettingsStore } from "../../../stores/settings-store";
import { CustomProviderConfig } from "../CustomProviderConfig";

const toast = vi.fn();
vi.mock("../../../hooks/use-toast", () => ({ toast: (arg: unknown) => toast(arg) }));

let selectedProvider: string | null = "custom";
vi.mock("../../ProviderContext", () => ({
	useProviderContext: () => ({ selectedProvider }),
}));

const saveSettings = vi.fn();
const discoverCustomProviderModels = vi.fn();

const lastToast = () => toast.mock.lastCall?.[0] as { title: string; description: string; variant?: string };
const savedModels = () => useSettingsStore.getState().settings.customProviderModels;
const discover = () =>
	act(async () => fireEvent.click(screen.getByRole("button", { name: /Discover models/ })));

function show(settings: Partial<AppSettings> = {}) {
	useSettingsStore.setState({ settings: settings as AppSettings });
	return render(<CustomProviderConfig />);
}

beforeEach(() => {
	vi.clearAllMocks();
	selectedProvider = "custom";
	saveSettings.mockResolvedValue({ success: true });
	Object.assign(window.electronAPI, { saveSettings, discoverCustomProviderModels });
});

describe("CustomProviderConfig — endpoint", () => {
	it("shows nothing for another provider", () => {
		selectedProvider = "anthropic";
		const view = show();
		expect(view.container).toBeEmptyDOMElement();
	});

	it("saves the URL and the key as they are typed, and needs a URL to discover", async () => {
		show();
		expect(screen.getByRole("button", { name: /Discover models/ })).toBeDisabled();
		expect(screen.getByText("No model configured")).toBeInTheDocument();
		await act(async () =>
			fireEvent.change(screen.getByLabelText("API URL"), { target: { value: "https://llm.local/v1" } }),
		);
		expect(saveSettings).toHaveBeenLastCalledWith({ customProviderUrl: "https://llm.local/v1" });
		expect(screen.getByRole("button", { name: /Discover models/ })).not.toBeDisabled();
		await act(async () =>
			fireEvent.change(screen.getByLabelText("API key"), { target: { value: "sk-test-0000" } }),
		);
		expect(saveSettings).toHaveBeenLastCalledWith({ customProviderApiKey: "sk-test-0000" });
		expect(screen.getByLabelText("API key")).toHaveValue("sk-test-0000");
	});
});

describe("CustomProviderConfig — discovery", () => {
	const url = { customProviderUrl: "https://llm.local/v1" };

	it("reads an OpenAI-style list, guessing each model's tier and thinking", async () => {
		discoverCustomProviderModels.mockResolvedValueOnce({
			success: true,
			data: {
				data: [
					{ id: "gpt-4o" },
					{ id: "gemini-flash" },
					{ id: "deepseek-chat" },
					{ id: "qwen-thinking" },
					{ id: "o-reasoning" },
					{},
				],
			},
		});
		show(url);
		let resolve!: () => void;
		discoverCustomProviderModels.mockImplementationOnce(
			() => new Promise((r) => (resolve = () => r({ success: true, data: { data: [] } }))),
		);
		await discover();
		expect(savedModels()).toEqual<ProviderModel[]>([
			{ value: "gpt-4o", label: "gpt-4o", tier: "flagship", supportsThinking: false },
			{ value: "gemini-flash", label: "gemini-flash", tier: "standard", supportsThinking: false },
			{ value: "deepseek-chat", label: "deepseek-chat", tier: "fast", supportsThinking: true },
			{ value: "qwen-thinking", label: "qwen-thinking", tier: "fast", supportsThinking: true },
			{ value: "o-reasoning", label: "o-reasoning", tier: "fast", supportsThinking: true },
			{ value: "model-5", label: "Model 6", tier: "fast", supportsThinking: undefined },
		]);
		expect(lastToast()).toEqual({ title: "Models found", description: "6 models found." });
		expect(screen.getByText("Available models (6)")).toBeInTheDocument();

		// While a discovery runs the button says so and waits.
		fireEvent.click(screen.getByRole("button", { name: /Discover models/ }));
		expect(screen.getByRole("button", { name: /Discovering/ })).toBeDisabled();
		await act(async () => resolve());
		expect(screen.getByRole("button", { name: /Discover models/ })).not.toBeDisabled();
	});

	it("reads a plain list of models, by name or by id", async () => {
		discoverCustomProviderModels.mockResolvedValueOnce({
			success: true,
			data: [
				{ name: "Claude-Instant", id: "ci" },
				{ id: "mixtral-reasoning" },
				{ name: "Thinking One" },
				{ id: "deepseek-v3" },
				{},
			],
		});
		show(url);
		await discover();
		expect(savedModels()).toEqual<ProviderModel[]>([
			{ value: "ci", label: "Claude-Instant", tier: "standard", supportsThinking: false },
			{ value: "mixtral-reasoning", label: "mixtral-reasoning", tier: "flagship", supportsThinking: true },
			{ value: "Thinking One", label: "Thinking One", tier: "fast", supportsThinking: true },
			{ value: "deepseek-v3", label: "deepseek-v3", tier: "fast", supportsThinking: true },
			{ value: "model-4", label: "Model 5", tier: "fast", supportsThinking: false },
		]);
	});

	it.each([
		["an empty list", { data: [] }],
		["an unknown shape", { models: "x" }],
	])("says no model was found for %s", async (_name, data) => {
		discoverCustomProviderModels.mockResolvedValueOnce({ success: true, data });
		show(url);
		await discover();
		expect(saveSettings).not.toHaveBeenCalled();
		expect(lastToast()).toMatchObject({ title: "No models found", variant: "destructive" });
	});

	it.each([
		["a refusal", () => Promise.resolve({ success: false, error: "401 from endpoint" }), "401 from endpoint"],
		[
			"an odd failure",
			() => Promise.reject("odd"),
			"Could not reach the endpoint. Check the URL and the key.",
		],
	])("explains %s", async (_name, outcome, description) => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		discoverCustomProviderModels.mockImplementationOnce(outcome);
		show(url);
		await discover();
		expect(lastToast()).toEqual({ title: "Discovery failed", description, variant: "destructive" });
		error.mockRestore();
	});

	it("says when the discovered models could not be saved", async () => {
		discoverCustomProviderModels.mockResolvedValueOnce({ success: true, data: { data: [{ id: "m" }] } });
		saveSettings.mockResolvedValueOnce({ success: false });
		show(url);
		await discover();
		expect(toast).toHaveBeenCalledTimes(1);
		expect(lastToast()).toMatchObject({ title: "Models not saved", variant: "destructive" });
		expect(screen.getByRole("button", { name: /Discover models/ })).not.toBeDisabled();
	});
});

describe("CustomProviderConfig — models by hand", () => {
	const existing: ProviderModel = { value: "a", label: "Alpha", tier: "flagship", supportsThinking: true };

	const fill = (name: string, id: string) => {
		fireEvent.change(screen.getByLabelText("Model name"), { target: { value: name } });
		fireEvent.change(screen.getByLabelText("Model ID"), { target: { value: id } });
	};
	const add = () => act(async () => fireEvent.click(screen.getByRole("button", { name: /Add model/ })));

	it("needs a name and an id", async () => {
		show();
		await add();
		fill("Only a name", "");
		await add();
		expect(toast).toHaveBeenCalledTimes(2);
		expect(lastToast()).toMatchObject({ title: "Model details required", variant: "destructive" });
		expect(saveSettings).not.toHaveBeenCalled();
	});

	it("adds a model with its tier and thinking, then clears the form", async () => {
		show({ customProviderModels: [existing] });
		expect(screen.getByText("Flagship", { selector: "span" })).toBeInTheDocument();
		expect(screen.getByText("Thinking", { selector: "span" })).toBeInTheDocument();

		fill("Beta", "b");
		fireEvent.change(screen.getByLabelText("Tier"), { target: { value: "fast" } });
		fireEvent.click(screen.getByLabelText("Supports extended thinking"));
		await add();
		expect(savedModels()).toEqual([
			existing,
			{ value: "b", label: "Beta", tier: "fast", supportsThinking: true },
		]);
		expect(lastToast()).toEqual({ title: "Model added", description: "Beta was added." });
		expect(screen.getByLabelText("Model name")).toHaveValue("");
		expect(screen.getByLabelText("Model ID")).toHaveValue("");
		expect(screen.getByLabelText("Tier")).toHaveValue("standard");
		expect(screen.getByLabelText("Supports extended thinking")).not.toBeChecked();
		expect(screen.getByText("Fast", { selector: "span" })).toBeInTheDocument();
	});

	it("keeps the form when the new model could not be saved", async () => {
		saveSettings.mockResolvedValueOnce({ success: false });
		show();
		fill("Beta", "b");
		await add();
		expect(lastToast()).toMatchObject({ title: "Models not saved" });
		expect(screen.getByLabelText("Model name")).toHaveValue("Beta");
	});

	it("removes a model, unless the removal could not be saved", async () => {
		const other: ProviderModel = { value: "s", label: "Std", tier: "standard", supportsThinking: false };
		show({ customProviderModels: [existing, other] });
		expect(screen.getByText("Standard", { selector: "span" })).toBeInTheDocument();

		saveSettings.mockResolvedValueOnce({ success: false });
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove Alpha" })));
		expect(lastToast()).toMatchObject({ title: "Models not saved" });
		expect(screen.getByText("Alpha")).toBeInTheDocument();

		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Remove Alpha" })));
		expect(savedModels()).toEqual([other]);
		expect(lastToast()).toEqual({
			title: "Model removed",
			description: "The model was removed from the list.",
		});
		expect(screen.queryByText("Alpha")).not.toBeInTheDocument();
	});
});
