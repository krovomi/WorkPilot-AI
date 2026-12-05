/**
 * The "Discover models" panel: a debounced Hub search with its filters, the
 * verdict of each repo, and the "Download & start" pipeline (prepare Ollama,
 * pull with progress), plus the cloud and copy actions of a row.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { HuggingFaceModelInfo } from "../../../../shared/types/mcp-marketplace";
import type { CatalogModel } from "../../../hooks/useProviderModelCatalog";
import { HuggingFaceModelDiscovery } from "../HuggingFaceModelDiscovery";

type Progress = (p: { phase: string; percentage: number; message: string }) => void;
type Download = (d: { modelName: string; percentage: number }) => void;

let installProgress: Progress | undefined;
let downloadProgress: Download | undefined;
const unsubInstall = vi.fn();
const unsubDownload = vi.fn();

const api = {
	searchHuggingFaceModels: vi.fn(),
	pullOllamaModel: vi.fn(),
	ensureOllama: vi.fn(),
	installOllama: vi.fn(),
	openExternal: vi.fn(),
	onOllamaInstallProgress: vi.fn((cb: Progress) => {
		installProgress = cb;
		return unsubInstall;
	}),
	onDownloadProgress: vi.fn((cb: Download) => {
		downloadProgress = cb;
		return unsubDownload;
	}),
};

const repo = (id: string, extra: Partial<HuggingFaceModelInfo> = {}): HuggingFaceModelInfo => ({
	id,
	url: `https://huggingface.co/${id}`,
	...extra,
});

const QWEN = repo("Qwen/Qwen2.5-Coder-32B-Instruct-GGUF", {
	downloads: 2_500_000,
	likes: 1_200,
	pipelineTag: "text-generation",
	library: "gguf",
});
const SMALL = repo("acme/Qwen2.5-Coder-7B-Instruct-GGUF", { downloads: 42 });
const PLAIN = repo("acme/mystery-model-GGUF");
const EMBED = repo("acme/nomic-embed-text-GGUF");
const ALL = [QWEN, SMALL, PLAIN, EMBED];

type Props = Parameters<typeof HuggingFaceModelDiscovery>[0];

async function show(props: Props = {}) {
	let view!: ReturnType<typeof render>;
	await act(async () => {
		view = render(<HuggingFaceModelDiscovery {...props} />);
	});
	await act(async () => vi.advanceTimersByTimeAsync(350));
	return view;
}

const row = (id: string) => screen.getByText(id).closest('[role="button"]') as HTMLElement;
const download = (id: string) =>
	within(row(id)).getByRole("button", { name: /Download & start/ });

beforeEach(() => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	for (const fn of Object.values(api)) fn.mockClear();
	api.searchHuggingFaceModels.mockReset().mockResolvedValue({ success: true, data: ALL });
	api.pullOllamaModel.mockReset().mockResolvedValue({ success: true });
	api.ensureOllama.mockReset().mockResolvedValue({ success: true });
	api.installOllama.mockReset();
	unsubInstall.mockClear();
	unsubDownload.mockClear();
	installProgress = undefined;
	downloadProgress = undefined;
	Object.assign(window.electronAPI, api);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("HuggingFaceModelDiscovery — search", () => {
	it("searches the Hub once typing settles, with the filters and the token", async () => {
		await show({ hfToken: "hf_test" });
		expect(api.searchHuggingFaceModels).toHaveBeenCalledTimes(1);
		expect(api.searchHuggingFaceModels).toHaveBeenCalledWith({
			query: "",
			task: "text-generation",
			library: "gguf",
			language: "",
			license: "",
			sort: "trending",
			limit: 30,
			token: "hf_test",
		});

		fireEvent.change(screen.getByPlaceholderText(/Search \(e\.g\./), { target: { value: " q" } });
		fireEvent.change(screen.getByPlaceholderText(/Search \(e\.g\./), { target: { value: " qwen " } });
		await act(async () => vi.advanceTimersByTimeAsync(350));
		expect(api.searchHuggingFaceModels).toHaveBeenCalledTimes(2);
		expect(api.searchHuggingFaceModels).toHaveBeenLastCalledWith(expect.objectContaining({ query: "qwen" }));

		for (const [label, value, key] of [
			["Task", "image-text-to-text", "task"],
			["Library", "", "library"],
			["Language", "fr", "language"],
			["License", "mit", "license"],
			["Sort", "likes", "sort"],
		] as const) {
			fireEvent.change(screen.getByRole("combobox", { name: new RegExp(label, "i") }), { target: { value } });
			await act(async () => vi.advanceTimersByTimeAsync(350));
			expect(api.searchHuggingFaceModels).toHaveBeenLastCalledWith(expect.objectContaining({ [key]: value }));
		}
	});

	it("shows the loader while searching", async () => {
		api.searchHuggingFaceModels.mockReturnValueOnce(new Promise(() => undefined));
		const view = await show();
		expect(view.container.querySelector(".relative .animate-spin")).not.toBeNull();
	});

	it.each([
		["no results", () => Promise.resolve({ success: true, data: [] }), "No models found for these filters."],
		["a refusal with a reason", () => Promise.resolve({ success: false, error: "rate limited" }), "rate limited"],
		["a refusal", () => Promise.resolve({ success: false }), "Hugging Face search failed."],
		["a failure", () => Promise.reject(new Error("offline")), "offline"],
		["an odd failure", () => Promise.reject("odd"), "Unexpected error."],
	])("says what happened for %s", async (_name, outcome, message) => {
		api.searchHuggingFaceModels.mockImplementation(outcome);
		await show();
		expect(screen.getByText(message)).toBeInTheDocument();
		expect(screen.queryByText(QWEN.id)).not.toBeInTheDocument();
	});
});

describe("HuggingFaceModelDiscovery — rows", () => {
	it("shows each repo's verdict, size and counts, and hides unsuitable ones until asked", async () => {
		await show();
		const qwen = row(QWEN.id);
		expect(within(qwen).getByText("Recommended · 32B · ~19.2 GB")).toHaveAttribute(
			"title",
			expect.stringContaining("Large enough (32 billion parameters)"),
		);
		expect(within(qwen).getByText("2.5M")).toBeInTheDocument();
		expect(within(qwen).getByText("1.2k")).toBeInTheDocument();
		expect(within(qwen).getByText("text-generation")).toBeInTheDocument();
		expect(within(qwen).getByText("gguf")).toBeInTheDocument();
		expect(within(row(SMALL.id)).getByText("Too small to plan · 7B · ~4.2 GB")).toHaveAttribute(
			"title",
			expect.stringContaining("small (7B)"),
		);
		expect(within(row(SMALL.id)).getByText("42")).toBeInTheDocument();
		expect(within(row(PLAIN.id)).getByText("Tool-calling to verify")).toBeInTheDocument();
		expect(within(row(PLAIN.id)).getAllByText("—")).toHaveLength(2);
		expect(screen.queryByText(EMBED.id)).not.toBeInTheDocument();

		fireEvent.click(screen.getByRole("checkbox"));
		expect(within(row(EMBED.id)).getByText("Unsuitable")).toHaveAttribute(
			"title",
			"Embedding model: not for agentic work.",
		);
	});

	it("filters by parameters and disk size, always keeping the default", async () => {
		await show({ selectedModel: `hf.co/${PLAIN.id}` });
		const params = screen.getByRole("combobox", { name: /parameters/i });
		fireEvent.change(params, { target: { value: "14" } });
		expect(screen.getByText(QWEN.id)).toBeInTheDocument();
		expect(screen.queryByText(SMALL.id)).not.toBeInTheDocument();
		// Unknown size, but it is the default: it stays.
		expect(screen.getByText(PLAIN.id)).toBeInTheDocument();
		expect(within(row(PLAIN.id)).getByText("(default)")).toBeInTheDocument();
		expect(row(PLAIN.id)).toHaveAttribute("aria-pressed", "true");

		fireEvent.change(params, { target: { value: "" } });
		fireEvent.change(screen.getByRole("combobox", { name: /disk/i }), { target: { value: "6" } });
		expect(screen.queryByText(QWEN.id)).not.toBeInTheDocument();
		expect(screen.getByText(SMALL.id)).toBeInTheDocument();
		expect(screen.getByText(PLAIN.id)).toBeInTheDocument();
	});

	it("hides a repo of unknown size once a size filter is set", async () => {
		await show();
		fireEvent.change(screen.getByRole("combobox", { name: /disk/i }), { target: { value: "48" } });
		expect(screen.queryByText(PLAIN.id)).not.toBeInTheDocument();
		fireEvent.change(screen.getByRole("combobox", { name: /disk/i }), { target: { value: "" } });
		fireEvent.change(screen.getByRole("combobox", { name: /parameters/i }), { target: { value: "7" } });
		expect(screen.queryByText(PLAIN.id)).not.toBeInTheDocument();
	});

	it("sets a repo as the default on click, Enter or Space", async () => {
		const onSelectModel = vi.fn();
		await show({ onSelectModel });
		const target = row(SMALL.id);
		fireEvent.click(target);
		fireEvent.keyDown(target, { key: "Enter" });
		fireEvent.keyDown(target, { key: " " });
		fireEvent.keyDown(target, { key: "Tab" });
		expect(onSelectModel).toHaveBeenCalledTimes(3);
		expect(onSelectModel).toHaveBeenCalledWith(`hf.co/${SMALL.id}`);
	});

	it("does nothing on a row without a selection handler", async () => {
		await show();
		fireEvent.click(row(SMALL.id));
		fireEvent.keyDown(row(SMALL.id), { key: "Enter" });
		expect(api.pullOllamaModel).not.toHaveBeenCalled();
	});

	it("copies the pull command, confirming it briefly, and ignores a missing clipboard", async () => {
		const writeText = vi.fn().mockResolvedValue(undefined);
		Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
		const onSelectModel = vi.fn();
		await show({ onSelectModel });
		const copy = within(row(SMALL.id)).getByTitle(`Copy: ollama pull hf.co/${SMALL.id}`);
		await act(async () => fireEvent.click(copy));
		expect(writeText).toHaveBeenCalledWith(`ollama pull hf.co/${SMALL.id}`);
		expect(copy.querySelector(".text-success")).not.toBeNull();
		expect(onSelectModel).not.toHaveBeenCalled();
		// Another copy in the meantime keeps its own confirmation.
		await act(async () => fireEvent.click(within(row(QWEN.id)).getByTitle(`Copy: ollama pull hf.co/${QWEN.id}`)));
		await act(async () => vi.advanceTimersByTimeAsync(1500));
		expect(copy.querySelector(".text-success")).toBeNull();

		writeText.mockRejectedValueOnce(new Error("denied"));
		await act(async () => fireEvent.click(copy));
		expect(copy.querySelector(".text-success")).toBeNull();
	});

	it("opens the model card", async () => {
		const onSelectModel = vi.fn();
		await show({ onSelectModel });
		fireEvent.click(within(row(SMALL.id)).getByTitle(`Open the model card: ${SMALL.url}`));
		expect(api.openExternal).toHaveBeenCalledWith(SMALL.url);
		expect(onSelectModel).not.toHaveBeenCalled();
	});

	it("offers a router-served repo in the cloud, with its price, and marks the current one", async () => {
		const cloudIndex = new Map<string, CatalogModel>([
			[QWEN.id.toLowerCase(), { value: QWEN.id, label: "Qwen", inputPrice: 0.2, outputPrice: 0.6 } as CatalogModel],
			[SMALL.id.toLowerCase(), { value: SMALL.id, label: "Small" } as CatalogModel],
		]);
		const onTryInCloud = vi.fn();
		const onSelectModel = vi.fn();
		await show({ cloudIndex, cloudModel: ` ${SMALL.id.toUpperCase()} `, onTryInCloud, onSelectModel });
		expect(within(row(QWEN.id)).getByText(/Cloud · \$0\.2 \/ \$0\.6 per M tokens/)).toBeInTheDocument();
		expect(within(row(SMALL.id)).getByText("Cloud")).toBeInTheDocument();
		expect(within(row(SMALL.id)).getByRole("button", { name: /Cloud model/ })).toBeInTheDocument();
		fireEvent.click(within(row(QWEN.id)).getByRole("button", { name: /Try in the cloud/ }));
		expect(onTryInCloud).toHaveBeenCalledWith(QWEN.id);
		expect(onSelectModel).not.toHaveBeenCalled();
		expect(within(row(PLAIN.id)).queryByText("Cloud")).not.toBeInTheDocument();
	});

	it("shows the cloud badge without a try button when nothing can take it", async () => {
		const cloudIndex = new Map<string, CatalogModel>([
			[QWEN.id.toLowerCase(), { value: QWEN.id, label: "Qwen" } as CatalogModel],
		]);
		await show({ cloudIndex });
		expect(within(row(QWEN.id)).getByText("Cloud")).toBeInTheDocument();
		expect(within(row(QWEN.id)).queryByRole("button", { name: /Try in the cloud/ })).not.toBeInTheDocument();
	});
});

describe("HuggingFaceModelDiscovery — download & start", () => {
	it("prepares Ollama, pulls with progress and says the model is ready", async () => {
		const onSelectModel = vi.fn();
		const view = await show({ onSelectModel, baseUrl: "http://localhost:11434" });
		let ensure!: (value: unknown) => void;
		api.ensureOllama.mockReturnValueOnce(
			new Promise((resolve) => {
				ensure = resolve;
			}),
		);
		let pull!: (value: unknown) => void;
		api.pullOllamaModel.mockReturnValueOnce(
			new Promise((resolve) => {
				pull = resolve;
			}),
		);
		const model = `hf.co/${QWEN.id}`;
		await act(async () => fireEvent.click(download(QWEN.id)));
		expect(onSelectModel).toHaveBeenCalledWith(model);
		expect(screen.getByText("Preparing Ollama…")).toBeInTheDocument();
		expect(download(QWEN.id)).toBeDisabled();
		// Another row waits while this one is busy.
		expect(download(SMALL.id)).toBeDisabled();

		act(() => installProgress?.({ phase: "downloading", percentage: -1, message: "Fetching Ollama" }));
		expect(screen.getByText("Fetching Ollama")).toBeInTheDocument();
		expect(view.container.querySelector(".animate-indeterminate")).not.toBeNull();
		act(() => installProgress?.({ phase: "starting", percentage: 90, message: "Starting the server" }));
		expect(screen.getByText("Starting the server")).toBeInTheDocument();
		await act(async () => ensure({ success: true }));
		expect(unsubInstall).toHaveBeenCalled();
		expect(api.ensureOllama).toHaveBeenCalledWith("http://localhost:11434");

		expect(screen.getByText(`Downloading ${model}…`)).toBeInTheDocument();
		act(() => downloadProgress?.({ modelName: "other", percentage: 10 }));
		act(() => downloadProgress?.({ modelName: model, percentage: 140 }));
		expect((view.container.querySelector('[style*="width"]') as HTMLElement).style.width).toBe("100%");
		await act(async () => pull({ success: true }));
		expect(api.pullOllamaModel).toHaveBeenCalledWith(model, "http://localhost:11434");
		expect(unsubDownload).toHaveBeenCalled();
		expect(screen.getByText(`${model} is ready and served locally.`)).toBeInTheDocument();
		expect(download(SMALL.id)).not.toBeDisabled();
	});

	it("ignores progress meant for another model or a finished pull", async () => {
		await show();
		let ensure!: (value: unknown) => void;
		api.ensureOllama.mockReturnValueOnce(
			new Promise((resolve) => {
				ensure = resolve;
			}),
		);
		await act(async () => fireEvent.click(download(QWEN.id)));
		const firstInstall = installProgress;
		await act(async () => ensure({ success: false }));
		// A late install event of the first model must not touch the second one's status.
		api.ensureOllama.mockResolvedValueOnce({ success: true });
		api.pullOllamaModel.mockResolvedValueOnce({ success: true });
		await act(async () => fireEvent.click(download(SMALL.id)));
		act(() => firstInstall?.({ phase: "starting", percentage: 5, message: "stale" }));
		expect(screen.queryByText("stale")).not.toBeInTheDocument();
		act(() => downloadProgress?.({ modelName: `hf.co/${SMALL.id}`, percentage: 50 }));
		expect(screen.getByText(`hf.co/${SMALL.id} is ready and served locally.`)).toBeInTheDocument();
	});

	it.each([
		["a reason", { success: false, error: "no disk space" }, "no disk space"],
		["no reason", { success: false }, /Failed to download hf\.co\/acme/],
		["no answer", undefined, /Failed to download hf\.co\/acme/],
	])("says why the pull failed, with %s", async (_name, answer, message) => {
		api.pullOllamaModel.mockResolvedValueOnce(answer);
		await show();
		await act(async () => fireEvent.click(download(SMALL.id)));
		expect(screen.getByText(message)).toBeInTheDocument();
	});

	it.each([
		[new Error("pull crashed"), "pull crashed"],
		["odd", "Unexpected error."],
	])("says why the pull threw (%s)", async (failure, message) => {
		api.pullOllamaModel.mockRejectedValueOnce(failure);
		await show();
		await act(async () => fireEvent.click(download(SMALL.id)));
		expect(screen.getByText(message)).toBeInTheDocument();
		expect(unsubDownload).toHaveBeenCalled();
	});

	it("offers to install Ollama when it could not be prepared, and opens its site", async () => {
		api.ensureOllama.mockResolvedValueOnce({ success: false, error: "no binary for this CPU" });
		await show();
		await act(async () => fireEvent.click(download(SMALL.id)));
		expect(screen.getByText("no binary for this CPU")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "ollama.com" }));
		expect(api.openExternal).toHaveBeenCalledWith("https://ollama.com");

		api.installOllama.mockResolvedValueOnce({ success: true });
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Install Ollama/ })));
		expect(screen.getByText(/Installation launched in a terminal/)).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Install Ollama/ })).not.toBeInTheDocument();
	});

	it.each([
		["refused with a reason", () => Promise.resolve({ success: false, error: "no terminal" }), "no terminal"],
		["refused", () => Promise.resolve({ success: false }), "Could not launch the Ollama installation."],
		["failed", () => Promise.reject(new Error("spawn")), "spawn"],
		["failed oddly", () => Promise.reject("odd"), "Unexpected error."],
	])("says why the Ollama install %s", async (_name, outcome, message) => {
		api.ensureOllama.mockResolvedValueOnce({ success: false });
		await show();
		await act(async () => fireEvent.click(download(SMALL.id)));
		expect(screen.getByText(/Could not prepare Ollama automatically/)).toBeInTheDocument();
		api.installOllama.mockImplementationOnce(outcome);
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Install Ollama/ })));
		expect(screen.getByText(message)).toBeInTheDocument();
	});

	it("says it cannot download without the Ollama API", async () => {
		Object.assign(window.electronAPI, { pullOllamaModel: undefined });
		await show();
		await act(async () => fireEvent.click(download(SMALL.id)));
		expect(screen.getByText("Unavailable: Ollama API not loaded.")).toBeInTheDocument();
	});

	it("goes on without progress events, and fails cleanly without a way to prepare Ollama", async () => {
		Object.assign(window.electronAPI, {
			onOllamaInstallProgress: undefined,
			onDownloadProgress: undefined,
			ensureOllama: undefined,
			installOllama: undefined,
		});
		await show();
		await act(async () => fireEvent.click(download(SMALL.id)));
		expect(screen.getByText(/Could not prepare Ollama automatically/)).toBeInTheDocument();
		await act(async () => fireEvent.click(screen.getByRole("button", { name: /Install Ollama/ })));
		expect(screen.getByText("Could not launch the Ollama installation.")).toBeInTheDocument();

		Object.assign(window.electronAPI, { ensureOllama: api.ensureOllama });
		await act(async () => fireEvent.click(download(SMALL.id)));
		expect(screen.getByText(`hf.co/${SMALL.id} is ready and served locally.`)).toBeInTheDocument();
	});

	it.each([
		["LM Studio", "http://localhost:1234", "LM Studio"],
		["an unknown server", "http://localhost:9999", "a non-Ollama local server"],
	])("does not drive %s, only names the model as default", async (_name, baseUrl, server) => {
		const onSelectModel = vi.fn();
		await show({ baseUrl, onSelectModel });
		await act(async () => fireEvent.click(download(SMALL.id)));
		expect(onSelectModel).toHaveBeenCalledWith(`hf.co/${SMALL.id}`);
		expect(screen.getByText(new RegExp(`targets ${server}, not Ollama`))).toBeInTheDocument();
		expect(api.ensureOllama).not.toHaveBeenCalled();
	});

	it.each([
		["a URL without a port", "http://gpu.local"],
		["an unreadable URL", "not a url"],
		["a blank URL", "   "],
	])("treats %s as Ollama", async (_name, baseUrl) => {
		await show({ baseUrl });
		await act(async () => fireEvent.click(download(SMALL.id)));
		expect(api.ensureOllama).toHaveBeenCalled();
	});

	it("detaches the download progress when the panel closes mid-pull", async () => {
		api.pullOllamaModel.mockReturnValueOnce(new Promise(() => undefined));
		const view = await show();
		await act(async () => fireEvent.click(download(SMALL.id)));
		expect(unsubDownload).not.toHaveBeenCalled();
		view.unmount();
		expect(unsubDownload).toHaveBeenCalled();
	});
});
