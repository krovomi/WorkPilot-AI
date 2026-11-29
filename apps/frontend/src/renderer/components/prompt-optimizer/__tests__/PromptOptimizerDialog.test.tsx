/**
 * @vitest-environment jsdom
 */
/**
 * The prompt optimizer dialog through its phases: the prompt and the kind of
 * agent it is for, the run with its steps and live preview, an error in words
 * (with its detail), and the result, edited, compared, copied, refined, or
 * used where the dialog was opened from. The engine it runs on is named.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { resolvePageLlm } from "../../../../shared/utils/page-llm";
import { useProjectStore } from "../../../stores/project-store";
import { usePromptOptimizerStore } from "../../../stores/prompt-optimizer-store";
import { useSettingsStore } from "../../../stores/settings-store";
import { PromptOptimizerDialog } from "../PromptOptimizerDialog";

const h = vi.hoisted(() => ({
	startOptimization: vi.fn(),
	cancelOptimization: vi.fn(),
	refineFromResult: vi.fn(),
	models: [] as { value: string; label: string }[],
}));

vi.mock("../../../stores/prompt-optimizer-store", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../../stores/prompt-optimizer-store")>()),
	startOptimization: h.startOptimization,
	cancelOptimization: h.cancelOptimization,
	refineFromResult: h.refineFromResult,
}));

vi.mock("../../../hooks/useProviderModelCatalog", () => ({
	useProviderModelCatalog: (provider: string) => ({ models: provider ? h.models : [] }),
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);
const writeText = vi.fn();

function setOptimizer(state: Partial<ReturnType<typeof usePromptOptimizerStore.getState>>) {
	act(() => usePromptOptimizerStore.setState(state));
}

const prompt = () => screen.getByLabelText(tr("promptOptimizer:prompt.label")) as HTMLTextAreaElement;

beforeEach(async () => {
	vi.clearAllMocks();
	h.models = [];
	writeText.mockResolvedValue(undefined);
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	usePromptOptimizerStore.getState().reset();
	usePromptOptimizerStore.setState({ isOpen: true, initialPrompt: "Add login", applyTarget: null });
	useProjectStore.setState({ selectedProjectId: "p1" });
	await i18n.changeLanguage("en");
});

describe("before the run", () => {
	it("names the engine, takes the prompt and the agent kind, and starts", () => {
		useSettingsStore.setState((s) => ({ settings: { ...s.settings, selectedProvider: "claude" } }));
		const engine = resolvePageLlm(useSettingsStore.getState().settings, "prompt-optimizer");
		h.models = [{ value: engine.model, label: "Claude Model Label" }];
		render(<PromptOptimizerDialog />);
		expect(screen.getByText(new RegExp(`Claude Model Label · ${tr(`dialogs:pageLlm.effort.${engine.thinking}`)}`))).toBeInTheDocument();
		expect(prompt().value).toBe("Add login");
		expect(screen.getByText(tr("promptOptimizer:prompt.characters", { count: 9 }))).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: new RegExp(tr("promptOptimizer:agentType.options.coding")) }));
		expect(usePromptOptimizerStore.getState().agentType).toBe("coding");
		fireEvent.change(prompt(), { target: { value: "Add a login page" } });
		fireEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:actions.optimize") }));
		expect(usePromptOptimizerStore.getState().initialPrompt).toBe("Add a login page");
		expect(h.startOptimization).toHaveBeenCalledWith("p1");
	});

	it("starts with Ctrl or Cmd and Enter, only when it can", () => {
		useSettingsStore.setState((s) => ({ settings: { ...s.settings, selectedProvider: "" } }));
		render(<PromptOptimizerDialog />);
		expect(screen.getByText(tr("promptOptimizer:engine.default"), { exact: false })).toBeInTheDocument();
		fireEvent.keyDown(prompt(), { key: "Enter" });
		expect(h.startOptimization).not.toHaveBeenCalled();
		fireEvent.keyDown(prompt(), { key: "Enter", metaKey: true });
		expect(h.startOptimization).toHaveBeenCalledTimes(1);
		fireEvent.change(prompt(), { target: { value: "   " } });
		fireEvent.keyDown(prompt(), { key: "Enter", ctrlKey: true });
		expect(h.startOptimization).toHaveBeenCalledTimes(1);
		expect(screen.getByRole("button", { name: tr("promptOptimizer:actions.optimize") })).toBeDisabled();
	});

	it("cannot run without a project, and closes", () => {
		useProjectStore.setState({ selectedProjectId: null });
		render(<PromptOptimizerDialog />);
		expect(screen.getByText(tr("promptOptimizer:errors.noProject"))).toBeInTheDocument();
		expect(screen.getByRole("button", { name: tr("promptOptimizer:actions.optimize") })).toBeDisabled();
		fireEvent.click(screen.getAllByRole("button", { name: tr("promptOptimizer:actions.close") })[0]);
		expect(usePromptOptimizerStore.getState().isOpen).toBe(false);
	});

	it("closes on Escape", () => {
		render(<PromptOptimizerDialog />);
		fireEvent.keyDown(prompt(), { key: "Escape" });
		expect(usePromptOptimizerStore.getState().isOpen).toBe(false);
	});
});

describe("during the run", () => {
	it("walks its steps, previews the text written, and is cancelled or sent to the background", async () => {
		render(<PromptOptimizerDialog />);
		setOptimizer({ phase: "optimizing", status: "", streamingOutput: "", submittedPrompt: "Add login" });
		expect(screen.getByText(tr("promptOptimizer:result.waitingPreview"))).toBeInTheDocument();
		setOptimizer({ status: "generating", streamingOutput: "<optimized_prompt>Build a login" });
		expect(screen.getByText("Build a login")).toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:result.originalPrompt") }));
		expect(screen.getByText("Add login")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:actions.cancel") }));
		expect(h.cancelOptimization).toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:actions.runInBackground") }));
		expect(usePromptOptimizerStore.getState().isOpen).toBe(false);
	});
});

describe("after an error", () => {
	it("says what went wrong in words, with the detail, and tries again", async () => {
		render(<PromptOptimizerDialog />);
		setOptimizer({ phase: "error", errorCode: "rate_limit", error: "429 from provider" });
		expect(screen.getByText(tr("promptOptimizer:errors.codes.rate_limit"))).toBeInTheDocument();
		await userEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:errors.details") }));
		expect(screen.getByText("429 from provider")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:actions.tryAgain") }));
		expect(h.startOptimization).toHaveBeenCalledWith("p1");

		setOptimizer({ errorCode: "something new", error: null });
		expect(screen.getByText(tr("promptOptimizer:errors.codes.generic"))).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: tr("promptOptimizer:errors.details") })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:actions.editPrompt") }));
		expect(usePromptOptimizerStore.getState()).toMatchObject({ phase: "idle", errorCode: null, result: null });
	});
});

describe("the result", () => {
	const result = { optimized: "Build a login page with tests", changes: ["Named the page", "Named the page"], reasoning: "Clearer scope" };

	it("is edited, compared with the prompt sent, and used where the dialog was opened from", async () => {
		const target = vi.fn();
		usePromptOptimizerStore.setState({ applyTarget: target });
		render(<PromptOptimizerDialog />);
		setOptimizer({ phase: "complete", result, submittedPrompt: "Add login" });
		const edited = screen.getByRole("textbox", { name: tr("promptOptimizer:result.title") });
		expect(edited).toHaveValue("Build a login page with tests");
		expect(screen.getAllByText("Named the page")).toHaveLength(2);
		expect(screen.getByText("Clearer scope")).toBeInTheDocument();
		fireEvent.change(edited, { target: { value: "Build the login page" } });
		await userEvent.click(screen.getByRole("tab", { name: tr("promptOptimizer:result.tabs.compare") }));
		expect(screen.getByText("Add login")).toBeInTheDocument();
		expect(screen.getByText("Build the login page")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:actions.usePrompt") }));
		expect(target).toHaveBeenCalledWith("Build the login page");
		expect(usePromptOptimizerStore.getState().phase).toBe("idle");
	});

	it("prefers the target its caller gave, and uses no empty text", () => {
		const onUsePrompt = vi.fn();
		render(<PromptOptimizerDialog onUsePrompt={onUsePrompt} />);
		setOptimizer({ phase: "complete", result: { ...result, changes: [], reasoning: "" } });
		expect(screen.getByText(tr("promptOptimizer:result.noChanges"))).toBeInTheDocument();
		expect(screen.queryByText(tr("promptOptimizer:result.reasoning"))).toBeNull();
		fireEvent.change(screen.getByRole("textbox", { name: tr("promptOptimizer:result.title") }), { target: { value: "  " } });
		expect(screen.getByRole("button", { name: tr("promptOptimizer:actions.usePrompt") })).toBeDisabled();
		expect(screen.getByRole("button", { name: tr("promptOptimizer:actions.copy") })).toBeDisabled();
		expect(onUsePrompt).not.toHaveBeenCalled();
	});

	it("offers no use without a target, copies, refines and starts a new prompt", async () => {
		vi.useFakeTimers({ shouldAdvanceTime: true });
		try {
			render(<PromptOptimizerDialog />);
			setOptimizer({ phase: "complete", result });
			expect(screen.queryByRole("button", { name: tr("promptOptimizer:actions.usePrompt") })).toBeNull();
			await act(async () => fireEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:actions.copy") })));
			expect(writeText).toHaveBeenCalledWith("Build a login page with tests");
			expect(screen.getByRole("button", { name: tr("promptOptimizer:actions.copied") })).toBeInTheDocument();
			act(() => vi.advanceTimersByTime(2000));
			expect(screen.getByRole("button", { name: tr("promptOptimizer:actions.copy") })).toBeInTheDocument();

			writeText.mockRejectedValueOnce(new Error("denied"));
			await act(async () => fireEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:actions.copy") })));
			expect(screen.queryByRole("button", { name: tr("promptOptimizer:actions.copied") })).toBeNull();

			fireEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:actions.refine") }));
			expect(h.refineFromResult).toHaveBeenCalled();
			fireEvent.click(screen.getByRole("button", { name: tr("promptOptimizer:actions.newPrompt") }));
			await waitFor(() => expect(prompt().value).toBe(""));
		} finally {
			vi.useRealTimers();
		}
	});
});
