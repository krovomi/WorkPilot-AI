/**
 * @vitest-environment jsdom
 */

/**
 * ContextGauge — the live policy, the history and the guards.
 *
 * Pinned: a threshold moved while the task runs is written once the slider
 * settles and lands in the task store; a refused write says so; a request the
 * backend never confirms frees the buttons after a while; the last actions are
 * listed with how they were triggered and when.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import type {
	Task,
	TaskContextActionAppliedEvent,
	TaskContextUsageEvent,
} from "../../../../shared/types";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));

vi.mock("../../../hooks/useAgenticCapabilities", () => ({
	useAgenticCapabilities: () => ({ contextCompact: () => null }),
}));
vi.mock("../../../hooks/use-toast", () => ({ useToast: () => ({ toast }) }));
vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) =>
			options ? `${key}:${JSON.stringify(options)}` : key,
	}),
}));

import { useContextUsageStore } from "../../../stores/context-usage-store";
import { useTaskStore } from "../../../stores/task-store";
import { TooltipProvider } from "../../ui/tooltip";
import { ContextGauge } from "../ContextGauge";

class ResizeObserverStub {
	observe() {
		/* nothing to measure in jsdom */
	}
	unobserve() {
		/* nothing to measure in jsdom */
	}
	disconnect() {
		/* nothing to measure in jsdom */
	}
}
(globalThis as unknown as { ResizeObserver: unknown }).ResizeObserver ??=
	ResizeObserverStub;

const usage: TaskContextUsageEvent = {
	type: "CONTEXT_USAGE",
	phase: "",
	subtaskId: null,
	provider: "ollama",
	model: "",
	usedTokens: 10_000,
	windowTokens: 100_000,
	percent: 10,
	source: "reported",
	thresholdPct: 50,
	mode: "auto",
	handoffState: "preparing",
	recommended: null,
	compactSupport: "emulated",
} as unknown as TaskContextUsageEvent;

function applied(
	overrides: Partial<TaskContextActionAppliedEvent>,
): TaskContextActionAppliedEvent {
	return {
		type: "CONTEXT_ACTION_APPLIED",
		action: "compact",
		trigger: "auto",
		phase: "coding",
		subtaskId: null,
		provider: "claude",
		native: false,
		beforePct: 81.6,
		afterPct: 22.2,
		timestamp: "2026-12-04T09:05:00Z",
		...overrides,
	} as TaskContextActionAppliedEvent;
}

const makeTask = (status: Task["status"], metadata: Task["metadata"] = {}) =>
	({ id: "t1", specId: "001-x", title: "Task", status, metadata }) as unknown as Task;

const wrap = (node: ReactNode) => render(<TooltipProvider>{node}</TooltipProvider>);

const initialTasks = useTaskStore.getState();
const api = globalThis.electronAPI as unknown as Record<string, unknown>;
let updateContextPolicy: ReturnType<typeof vi.fn>;
let requestContextAction: ReturnType<typeof vi.fn>;

beforeEach(() => {
	useContextUsageStore.getState().reset();
	toast.mockReset();
	updateContextPolicy = vi.fn();
	requestContextAction = vi.fn().mockResolvedValue({ success: true });
	api.updateContextPolicy = updateContextPolicy;
	api.requestContextAction = requestContextAction;
});
afterEach(() => {
	delete api.updateContextPolicy;
	delete api.requestContextAction;
	useTaskStore.setState(initialTasks, true);
	vi.useRealTimers();
});

function threshold(): HTMLInputElement {
	return document.getElementById("gauge-t1-context-threshold") as HTMLInputElement;
}

async function openPopover() {
	fireEvent.click(screen.getByTestId("context-gauge"));
	await screen.findByTestId("context-action-compact");
}

describe("ContextGauge live policy", () => {
	it("writes the settled threshold and keeps the task's other metadata", async () => {
		useTaskStore.setState({
			tasks: [makeTask("in_progress", { provider: "claude" })],
		});
		updateContextPolicy.mockResolvedValue({
			success: true,
			data: { contextPolicy: { mode: "auto", thresholdPct: 70, prepareHandoff: true } },
		});
		wrap(<ContextGauge task={makeTask("in_progress")} />);
		await openPopover();

		fireEvent.change(threshold(), { target: { value: "60" } });
		fireEvent.change(threshold(), { target: { value: "70" } });
		expect(threshold().value).toBe("70");

		await waitFor(() => expect(updateContextPolicy).toHaveBeenCalledTimes(1));
		expect(updateContextPolicy).toHaveBeenCalledWith(
			"t1",
			expect.objectContaining({ thresholdPct: 70 }),
		);
		await waitFor(() =>
			expect(useTaskStore.getState().tasks[0].metadata).toEqual({
				provider: "claude",
				contextPolicy: { mode: "auto", thresholdPct: 70, prepareHandoff: true },
			}),
		);
	});

	it("keeps the policy it sent when the answer has none, for a task not in the board", async () => {
		const updateTask = vi.fn();
		useTaskStore.setState({ tasks: [], updateTask });
		updateContextPolicy.mockResolvedValue({ success: true });
		wrap(<ContextGauge task={makeTask("in_progress", { provider: "ollama" })} />);
		await openPopover();

		fireEvent.change(threshold(), { target: { value: "40" } });
		await waitFor(() => expect(updateTask).toHaveBeenCalled());
		expect(updateTask).toHaveBeenCalledWith("t1", {
			metadata: {
				provider: "ollama",
				contextPolicy: expect.objectContaining({ thresholdPct: 40 }),
			},
		});
	});

	it("says when the write was refused, or when the bridge is not there", async () => {
		updateContextPolicy.mockResolvedValue({ success: false, error: "spec dir gone" });
		wrap(<ContextGauge task={makeTask("in_progress")} />);
		await openPopover();

		fireEvent.change(threshold(), { target: { value: "45" } });
		await waitFor(() =>
			expect(toast).toHaveBeenCalledWith({
				title: "tasks:contextManagement.toast.saveFailed",
				description: "spec dir gone",
				variant: "destructive",
			}),
		);

		delete api.updateContextPolicy;
		fireEvent.change(threshold(), { target: { value: "55" } });
		await waitFor(() => expect(toast).toHaveBeenCalledTimes(2));
		expect(toast).toHaveBeenLastCalledWith(
			expect.objectContaining({ description: undefined }),
		);
	});

	it("follows a policy changed elsewhere, but not over a pending edit", async () => {
		const policy = (thresholdPct: number) => ({
			contextPolicy: { mode: "auto" as const, thresholdPct, prepareHandoff: true },
		});
		updateContextPolicy.mockResolvedValue({ success: true });
		const { rerender, unmount } = wrap(
			<ContextGauge task={makeTask("in_progress", policy(60))} />,
		);
		await openPopover();
		expect(threshold().value).toBe("60");

		rerender(
			<TooltipProvider>
				<ContextGauge task={makeTask("in_progress", policy(80))} />
			</TooltipProvider>,
		);
		expect(threshold().value).toBe("80");

		// Same values in a new object: nothing to follow.
		rerender(
			<TooltipProvider>
				<ContextGauge task={makeTask("in_progress", { ...policy(80) })} />
			</TooltipProvider>,
		);
		expect(threshold().value).toBe("80");

		fireEvent.change(threshold(), { target: { value: "35" } });
		rerender(
			<TooltipProvider>
				<ContextGauge task={makeTask("in_progress", policy(90))} />
			</TooltipProvider>,
		);
		expect(threshold().value).toBe("35");

		// Leaving with a write still waiting drops it.
		unmount();
		await new Promise((resolve) => setTimeout(resolve, 500));
		expect(updateContextPolicy).not.toHaveBeenCalled();
	});
});

describe("ContextGauge actions and history", () => {
	it("frees the buttons when the backend never confirms the request", () => {
		vi.useFakeTimers();
		useContextUsageStore.getState().applyEvent("t1", usage);
		useContextUsageStore.getState().setPending("t1", "clear");
		wrap(<ContextGauge task={makeTask("in_progress")} />);

		act(() => {
			vi.advanceTimersByTime(89_000);
		});
		expect(useContextUsageStore.getState().pending.t1).toBe("clear");
		act(() => {
			vi.advanceTimersByTime(1_000);
		});
		expect(useContextUsageStore.getState().pending.t1).toBeUndefined();
	});

	it("shows a failure without a reason, and one without a bridge", async () => {
		requestContextAction.mockResolvedValue({ success: false });
		useContextUsageStore.getState().applyEvent("t1", usage);
		wrap(<ContextGauge task={makeTask("in_progress")} />);
		await openPopover();

		await act(async () => {
			fireEvent.click(screen.getByTestId("context-action-compact"));
		});
		expect(screen.getByRole("alert")).toHaveTextContent(
			'tasks:contextManagement.actions.failed:{"error":""}',
		);

		delete api.requestContextAction;
		await act(async () => {
			fireEvent.click(screen.getByTestId("context-action-clear"));
		});
		expect(useContextUsageStore.getState().pending.t1).toBeUndefined();
	});

	it("describes the session, the handoff being prepared and the emulated compaction", async () => {
		useContextUsageStore.getState().applyEvent("t1", usage);
		wrap(<ContextGauge task={makeTask("in_progress")} />);
		expect(screen.getByTestId("context-gauge")).toHaveTextContent(
			"tasks:contextManagement.handoff.preparing",
		);
		await openPopover();

		expect(screen.getByText("ollama")).toBeInTheDocument();
		expect(
			screen.getByText('tasks:contextManagement.provider.emulated:{"provider":"ollama"}'),
		).toBeInTheDocument();
		expect(
			screen.getByText("tasks:contextManagement.history.empty"),
		).toBeInTheDocument();
	});

	it("lists the last actions, how they were triggered and when", async () => {
		const store = useContextUsageStore.getState();
		// A finished session keeps its last reading.
		store.applyEvent("t1", usage);
		store.applyEvent("t1", applied({ eventId: "e1" }));
		store.applyEvent(
			"t1",
			applied({ eventId: "e2", afterPct: null, native: true, trigger: "manual" }),
		);
		store.applyEvent(
			"t1",
			applied({ action: "clear", timestamp: "not a date", afterPct: null }),
		);
		store.applyEvent("t1", applied({ timestamp: undefined, beforePct: 64.4 }));

		wrap(<ContextGauge task={makeTask("done")} />);
		await openPopover();

		expect(
			screen.getByText('tasks:contextManagement.history.compact:{"before":82,"after":22}'),
		).toBeInTheDocument();
		expect(
			screen.getByText('tasks:contextManagement.history.compactNoAfter:{"before":82}'),
		).toBeInTheDocument();
		expect(
			screen.getByText('tasks:contextManagement.history.clear:{"before":82}'),
		).toBeInTheDocument();
		expect(
			screen.getByText('tasks:contextManagement.history.compact:{"before":64,"after":22}'),
		).toBeInTheDocument();
		expect(
			screen.getByText(
				"tasks:contextManagement.history.manual · tasks:contextManagement.history.native",
			),
		).toBeInTheDocument();
		// Only the dated, readable entries carry a time.
		const times = screen
			.getAllByRole("listitem")
			.map((item) => item.lastElementChild?.textContent ?? "");
		expect(times.filter(Boolean)).toHaveLength(2);

		// Stopped task, finished session: nothing to request any more.
		expect(screen.getByTestId("context-action-compact")).toBeDisabled();
		expect(
			screen.getByText("tasks:contextManagement.actions.notRunning"),
		).toBeInTheDocument();
	});
});
