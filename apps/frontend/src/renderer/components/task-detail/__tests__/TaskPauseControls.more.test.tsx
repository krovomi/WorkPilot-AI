/** @vitest-environment jsdom */
/**
 * TaskPauseControls, the paths around the engine picker: a pause that fails, a
 * pause still finishing its step, a resume the main process refuses or that
 * throws, the resume that keeps the current LLM, and the choice made again when
 * the task changes state.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Task } from "../../../../shared/types";
import type { EngineTrio } from "../../../../shared/utils/task-engine";

const h = vi.hoisted(() => ({
	toast: vi.fn(),
	providers: { providers: [{ name: "openai", label: "OpenAI" }], loading: false },
	ready: true,
	trio: null as null | ((next: unknown) => void),
}));

vi.mock("../../../hooks/use-toast", () => ({ useToast: () => ({ toast: h.toast }) }));
vi.mock("../../../hooks/useConfiguredProviders", () => ({ useConfiguredProviders: () => h.providers }));
vi.mock("../../../stores/settings-store", () => ({
	useSettingsStore: (select: (s: unknown) => unknown) => select({ settings: {} }),
}));
vi.mock("../../task-engine/EngineTrioPicker", async () => {
	const { useEffect } = await import("react");
	return {
		EngineTrioPicker: (props: {
			value: EngineTrio;
			onChange: (next: EngineTrio) => void;
			onReadyChange: (ready: boolean) => void;
		}) => {
			h.trio = props.onChange as (next: unknown) => void;
			useEffect(() => props.onReadyChange(h.ready), [props.onReadyChange]);
			return <output data-testid="engine">{`${props.value.provider}/${props.value.model}`}</output>;
		},
	};
});

import { TooltipProvider } from "../../ui/tooltip";
import { TaskPauseControls } from "../TaskPauseControls";

const task = { id: "t1", title: "Fix login", metadata: { provider: "openai", model: "gpt-5" } } as unknown as Task;
const original = globalThis.electronAPI;

function show(props: Partial<Parameters<typeof TaskPauseControls>[0]> = {}) {
	const view = (p: Partial<Parameters<typeof TaskPauseControls>[0]>) => (
		<TooltipProvider>
			<TaskPauseControls task={task} isPaused isRunning={false} {...props} {...p} />
		</TooltipProvider>
	);
	const result = render(view({}));
	return { ...result, again: (p: Partial<Parameters<typeof TaskPauseControls>[0]>) => result.rerender(view(p)) };
}

function api(resumeTaskWithProvider?: unknown) {
	(globalThis as { electronAPI?: unknown }).electronAPI = resumeTaskWithProvider === undefined ? {} : { resumeTaskWithProvider };
}

const resumeButton = () => screen.getByRole("button", { name: "Resume with this LLM" });

beforeEach(() => {
	h.toast.mockReset();
	h.ready = true;
	h.providers = { providers: [{ name: "openai", label: "OpenAI" }], loading: false };
});
afterEach(() => {
	cleanup();
	(globalThis as { electronAPI?: unknown }).electronAPI = original;
});

describe("TaskPauseControls", () => {
	it("says why a pause failed", async () => {
		show({ isPaused: false, isRunning: true, onPause: vi.fn().mockRejectedValue("busy") });
		fireEvent.click(screen.getByRole("button", { name: /pause and switch llm/i }));
		await waitFor(() =>
			expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ description: "busy", variant: "destructive" })),
		);
	});

	it("waits for the current step before offering a choice", () => {
		show({ isPaused: true, isRunning: true });
		expect(screen.getByText("Pausing…")).toBeInTheDocument();
		expect(screen.queryByTestId("engine")).toBeNull();
	});

	it.each([
		["the main process's error", { success: false, error: "no such task" }, "no such task"],
		["a generic error when none is given", { success: false }, "An unknown error occurred"],
		["a generic error when nothing answers", undefined, "An unknown error occurred"],
	])("reports a refused resume with %s", async (_label, answer, description) => {
		api(answer === undefined ? undefined : vi.fn().mockResolvedValue(answer));
		show();
		await waitFor(() => expect(resumeButton()).toBeEnabled());
		fireEvent.click(resumeButton());
		await waitFor(() =>
			expect(h.toast).toHaveBeenCalledWith({ title: "Resume failed", description, variant: "destructive" }),
		);
	});

	it("does not crash when the app has no bridge", async () => {
		(globalThis as { electronAPI?: unknown }).electronAPI = undefined;
		show();
		await waitFor(() => expect(resumeButton()).toBeEnabled());
		fireEvent.click(resumeButton());
		await waitFor(() => expect(h.toast).toHaveBeenCalled());
		expect(resumeButton()).toBeEnabled();
	});

	it.each([
		["its message", new Error("socket closed"), "socket closed"],
		["the thrown value", "offline", "offline"],
	])("reports a resume that throws with %s", async (_label, thrown, description) => {
		api(vi.fn().mockRejectedValue(thrown));
		show();
		await waitFor(() => expect(resumeButton()).toBeEnabled());
		fireEvent.click(resumeButton());
		await waitFor(() =>
			expect(h.toast).toHaveBeenCalledWith(expect.objectContaining({ description, variant: "destructive" })),
		);
		expect(resumeButton()).toBeEnabled();
	});

	it("resumes for this phase only when asked", async () => {
		const resume = vi.fn().mockResolvedValue({ success: true });
		api(resume);
		show();
		fireEvent.click(screen.getByRole("checkbox"));
		await waitFor(() => expect(resumeButton()).toBeEnabled());
		fireEvent.click(resumeButton());
		await waitFor(() => expect(resume).toHaveBeenCalled());
		expect(resume.mock.calls[0][4]).toBe("phase");
	});

	it("keeps the button off until the picker has a model", () => {
		h.ready = false;
		show();
		expect(resumeButton()).toBeDisabled();
	});

	it("keeps the button off for a provider this machine cannot run", async () => {
		show();
		await waitFor(() => expect(resumeButton()).toBeEnabled());
		act(() => h.trio?.({ provider: "mistral", model: "large", effort: "medium" }));
		expect(resumeButton()).toBeDisabled();
	});

	it("resumes with the same LLM, and is busy until it is done", async () => {
		let finish: () => void = () => undefined;
		const onResumeSameProvider = vi.fn(() => new Promise<void>((resolve) => (finish = resolve)));
		show({ onResumeSameProvider });
		const same = screen.getByRole("button", { name: "Resume without changing LLM" });
		fireEvent.click(same);
		expect(onResumeSameProvider).toHaveBeenCalledTimes(1);
		expect(same).toBeDisabled();
		await act(async () => finish());
		expect(same).toBeEnabled();
	});

	it("starts the choice over when the task changes state", async () => {
		const view = show();
		act(() => h.trio?.({ provider: "openai", model: "gpt-5-mini", effort: "low" }));
		fireEvent.click(screen.getByRole("checkbox"));
		expect(screen.getByTestId("engine")).toHaveTextContent("openai/gpt-5-mini");
		view.again({ isRunning: true });
		view.again({ isRunning: false });
		expect(screen.getByTestId("engine")).not.toHaveTextContent("gpt-5-mini");
		expect(screen.getByRole("checkbox")).not.toBeChecked();
	});

	it("shows the task id when the task has no title", () => {
		show({ task: { ...task, title: "" } as Task });
		expect(screen.getByText("t1")).toBeInTheDocument();
	});
});
