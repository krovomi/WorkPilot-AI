/** @vitest-environment jsdom */
/**
 * The model-download hook on its edges: what it refuses to pull, what it says
 * when a pull cannot happen or breaks, and how a row reads its download.
 */

import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const toast = vi.fn();
vi.mock("../use-toast", () => ({ useToast: () => ({ toast }) }));

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (_key: string, fallback?: string) => fallback ?? "",
	}),
}));

const settings: { globalOllamaApiUrl?: string } = {};
vi.mock("../../stores/settings-store", () => ({
	useSettingsStore: (selector: (s: unknown) => unknown) =>
		selector({ settings }),
}));

import { useDownloadStore } from "../../stores/download-store";
import { useOllamaModelDownload } from "../useOllamaModelDownload";

const pullOllamaModel = vi.fn();
const ensureOllama = vi.fn();
const cancelOllamaPull = vi.fn();

beforeEach(() => {
	vi.clearAllMocks();
	useDownloadStore.setState({ downloads: {} });
	settings.globalOllamaApiUrl = undefined;
	ensureOllama.mockResolvedValue({ success: true, data: {} });
	pullOllamaModel.mockResolvedValue({ success: true, data: {} });
	cancelOllamaPull.mockResolvedValue({ success: true });
	(globalThis as { electronAPI?: unknown }).electronAPI = {
		pullOllamaModel,
		ensureOllama,
		cancelOllamaPull,
	};
});

describe("useOllamaModelDownload edges", () => {
	it("pulls nothing for an empty name or the free-entry row", async () => {
		const { result } = renderHook(() => useOllamaModelDownload());
		await act(async () => {
			expect(await result.current.download("  ")).toBe(false);
			expect(await result.current.download(" Custom ")).toBe(false);
		});
		expect(pullOllamaModel).not.toHaveBeenCalled();
		act(() => result.current.cancel(" "));
		expect(cancelOllamaPull).not.toHaveBeenCalled();
	});

	it("explains that downloads need the desktop app", async () => {
		(globalThis as { electronAPI?: unknown }).electronAPI = {};
		const { result } = renderHook(() => useOllamaModelDownload());
		await act(async () => {
			expect(await result.current.download("llama3.3")).toBe(false);
		});
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({ description: "Model downloads are only available in the desktop app.", variant: "destructive" }),
		);
		expect(useDownloadStore.getState().downloads["llama3.3"]).toBeUndefined();
	});

	it("says the server could not start when it gives no reason", async () => {
		ensureOllama.mockResolvedValue({ success: false });
		const { result } = renderHook(() => useOllamaModelDownload());
		await act(async () => {
			await result.current.download("llama3.3");
		});
		expect(result.current.errorOf("llama3.3")).toBe("The local Ollama server could not be started.");
	});

	it("names the model when a pull fails without a reason, and shows a broken pull's message", async () => {
		pullOllamaModel.mockResolvedValueOnce({ success: false }).mockRejectedValueOnce(new Error("socket hang up")).mockRejectedValueOnce("lost");
		const { result } = renderHook(() => useOllamaModelDownload());
		await act(async () => {
			await result.current.download("llama3.3");
		});
		expect(toast).toHaveBeenLastCalledWith(expect.objectContaining({ description: "{{model}} could not be downloaded." }));
		expect(result.current.errorOf("llama3.3")).toBe("");
		await act(async () => {
			await result.current.download("qwen3");
		});
		expect(result.current.errorOf("qwen3")).toBe("socket hang up");
		await act(async () => {
			await result.current.download("phi4");
		});
		expect(result.current.errorOf("phi4")).toBe("lost");
	});

	it("reads a row's download: running with its progress, or done with none", () => {
		const { result, rerender } = renderHook(() => useOllamaModelDownload());
		expect([result.current.isDownloading("llama3.3"), result.current.progressOf("llama3.3"), result.current.errorOf("llama3.3")]).toEqual([
			false,
			null,
			null,
		]);
		act(() => useDownloadStore.getState().startDownload("llama3.3"));
		rerender();
		expect(result.current.isDownloading(" llama3.3 ")).toBe(true);
		expect(result.current.progressOf("llama3.3")).toBe(useDownloadStore.getState().downloads["llama3.3"]?.percentage);
		act(() => useDownloadStore.getState().completeDownload("llama3.3"));
		rerender();
		expect([result.current.isDownloading("llama3.3"), result.current.progressOf("llama3.3")]).toEqual([false, null]);
	});
});
