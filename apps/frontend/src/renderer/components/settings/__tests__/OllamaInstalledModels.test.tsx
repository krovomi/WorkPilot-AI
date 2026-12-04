import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OllamaInstalledModels } from "../OllamaInstalledModels";

const confirmAction = vi.fn();
vi.mock("../../ui/confirm-dialog", () => ({
	confirmAction: (options: unknown) => confirmAction(options),
}));
const refreshProviderModelCatalog = vi.fn();
vi.mock("../../../hooks/useProviderModelCatalog", () => ({
	refreshProviderModelCatalog: (provider: string) => refreshProviderModelCatalog(provider),
}));

const listOllamaModels = vi.fn();
const deleteOllamaModel = vi.fn();

const models = [
	{ name: "llama3:8b", size_gb: 4.66 },
	{ name: "tiny", size_gb: 0.5 },
	{ name: "pending", size_gb: 0 },
];

async function show(props: Parameters<typeof OllamaInstalledModels>[0] = {}) {
	let view!: ReturnType<typeof render>;
	await act(async () => {
		view = render(<OllamaInstalledModels {...props} />);
	});
	return view;
}

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(window.electronAPI, { listOllamaModels, deleteOllamaModel });
	listOllamaModels.mockResolvedValue({ success: true, data: { models } });
	confirmAction.mockResolvedValue(true);
});

describe("OllamaInstalledModels", () => {
	it("lists the pulled models with their size and the total, from the configured server", async () => {
		await show({ baseUrl: "http://gpu:11434" });
		expect(listOllamaModels).toHaveBeenCalledWith("http://gpu:11434");
		expect(screen.getByText("Locally installed models")).toBeInTheDocument();
		expect(screen.getByText("3 model(s) · 5.2 GB on disk")).toBeInTheDocument();
		expect(screen.getByText("4.7 GB")).toBeInTheDocument();
		expect(screen.getByText("512 MB")).toBeInTheDocument();
		expect(screen.getByText("—")).toBeInTheDocument();
		// Display only: no row acts as a button without a selection handler.
		expect(screen.queryByText(/Double-click a model/)).not.toBeInTheDocument();
		expect(screen.queryByTitle(/Double-click to set/)).not.toBeInTheDocument();
	});

	it.each([
		["a server that does not answer", { success: false }],
		["an answer without models", { success: true, data: {} }],
		["no API at all", undefined],
	])("stays out of the way for %s", async (_name, answer) => {
		listOllamaModels.mockResolvedValue(answer);
		const view = await show();
		expect(view.container).toBeEmptyDOMElement();
	});

	it("stays out of the way without the IPC", async () => {
		Object.assign(window.electronAPI, { listOllamaModels: undefined });
		const view = await show();
		expect(view.container).toBeEmptyDOMElement();
	});

	it.each([
		[new Error("socket closed"), "socket closed"],
		["odd", "Unexpected error."],
	])("says why the list could not be read (%s)", async (failure, message) => {
		listOllamaModels.mockRejectedValue(failure);
		await show();
		expect(screen.getByText(message)).toBeInTheDocument();
		expect(screen.getByText("No models yet.")).toBeInTheDocument();
	});

	it("sets a model as the default on double-click or Enter", async () => {
		const onSelectModel = vi.fn();
		await show({ onSelectModel });
		expect(screen.getByText("Double-click a model to set it as the default.")).toBeInTheDocument();
		const row = screen.getByTitle("Double-click to set tiny as the default model");
		fireEvent.doubleClick(row);
		expect(onSelectModel).toHaveBeenCalledWith("tiny");
		fireEvent.keyDown(row, { key: "Escape" });
		expect(onSelectModel).toHaveBeenCalledTimes(1);
		fireEvent.keyDown(row, { key: "Enter" });
		expect(onSelectModel).toHaveBeenCalledTimes(2);
	});

	it("deletes a model after confirmation, without selecting it, and refreshes the catalog", async () => {
		const onSelectModel = vi.fn();
		await show({ onSelectModel });
		let answer!: (value: unknown) => void;
		deleteOllamaModel.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const trash = screen.getByTitle("Delete tiny from disk");
		await act(async () => fireEvent.click(trash));
		expect(confirmAction).toHaveBeenCalledWith({
			title: expect.stringContaining('Delete model "tiny" from disk?'),
			destructive: true,
		});
		expect(trash).toBeDisabled();
		await act(async () => answer({ success: true }));
		expect(deleteOllamaModel).toHaveBeenCalledWith("tiny", undefined);
		expect(screen.queryByText("tiny")).not.toBeInTheDocument();
		expect(refreshProviderModelCatalog).toHaveBeenCalledWith("ollama");
		expect(onSelectModel).not.toHaveBeenCalled();
	});

	it("keeps a model the person did not confirm deleting", async () => {
		confirmAction.mockResolvedValue(false);
		await show();
		await act(async () => fireEvent.click(screen.getByTitle("Delete tiny from disk")));
		expect(deleteOllamaModel).not.toHaveBeenCalled();
		expect(screen.getByText("tiny")).toBeInTheDocument();
	});

	it.each([
		[() => Promise.resolve({ success: false, error: "in use" }), "in use"],
		[() => Promise.resolve({ success: false }), "Failed to delete tiny."],
		[() => Promise.resolve(undefined), "Failed to delete tiny."],
		[() => Promise.reject(new Error("timeout")), "timeout"],
		[() => Promise.reject("odd"), "Unexpected error."],
	])("says why a model could not be deleted (%#)", async (outcome, message) => {
		deleteOllamaModel.mockImplementationOnce(outcome);
		await show();
		const trash = screen.getByTitle("Delete tiny from disk");
		await act(async () => fireEvent.click(trash));
		expect(screen.getByText(message)).toBeInTheDocument();
		expect(screen.getByText("tiny")).toBeInTheDocument();
		expect(trash).not.toBeDisabled();
		expect(refreshProviderModelCatalog).not.toHaveBeenCalled();
	});

	it("reloads the list on demand, showing that it is loading", async () => {
		await show();
		let answer!: (value: unknown) => void;
		listOllamaModels.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const refresh = screen.getByTitle("Refresh the list");
		fireEvent.click(refresh);
		expect(refresh).toBeDisabled();
		await act(async () => answer({ success: true, data: { models: [models[0]] } }));
		expect(refresh).not.toBeDisabled();
		expect(screen.getByText("1 model(s) · 4.7 GB on disk")).toBeInTheDocument();
	});
});
