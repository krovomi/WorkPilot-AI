/**
 * The "needs you" hook: a clicked notification opens its project (when another
 * one is shown) and spotlights the task on the Kanban; a plan approved from
 * Telegram runs the Approve steps and reports how it went; both listeners go
 * when the app unmounts.
 */
import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const submitReview = vi.fn();
const startTask = vi.fn();
const jumpToTask = vi.fn();
const projects = { selectedProjectId: "p1", openProjectTab: vi.fn(), selectProject: vi.fn() };

vi.mock("../../stores/task-store", () => ({
	submitReview: (...args: unknown[]) => submitReview(...args),
	startTask: (...args: unknown[]) => startTask(...args),
	useTaskStore: { getState: () => ({ tasks: [], jumpToTask }) },
}));
vi.mock("../../stores/project-store", () => ({ useProjectStore: { getState: () => projects } }));

const { useNeedsYou } = await import("../useNeedsYou");

type Listener = (...args: string[]) => void;
let open: Listener;
let approve: Listener;
const offOpen = vi.fn();
const offApprove = vi.fn();
const reportNeedsYouApproval = vi.fn();

beforeEach(() => {
	vi.clearAllMocks();
	projects.selectedProjectId = "p1";
	vi.stubGlobal("electronAPI", {
		onNeedsYouOpenTask: (cb: Listener) => {
			open = cb;
			return offOpen;
		},
		onNeedsYouApprovePlan: (cb: Listener) => {
			approve = cb;
			return offApprove;
		},
		reportNeedsYouApproval,
	});
});

afterEach(() => vi.unstubAllGlobals());

describe("useNeedsYou", () => {
	it("opens the notification's project, then shows the task on the Kanban", () => {
		const onNavigate = vi.fn();
		renderHook(() => useNeedsYou({ onNavigate }));
		open("t1", "p2");
		expect(projects.openProjectTab).toHaveBeenCalledWith("p2");
		expect(projects.selectProject).toHaveBeenCalledWith("p2");
		expect(onNavigate).toHaveBeenCalledWith("kanban");
		expect(jumpToTask).toHaveBeenCalledWith("t1");
	});

	it("stays on the shown project, and uses the latest navigation callback", () => {
		const first = vi.fn();
		const latest = vi.fn();
		const { rerender } = renderHook(({ onNavigate }) => useNeedsYou({ onNavigate }), {
			initialProps: { onNavigate: first },
		});
		rerender({ onNavigate: latest });
		open("t1", "p1");
		expect(projects.selectProject).not.toHaveBeenCalled();
		expect(first).not.toHaveBeenCalled();
		expect(latest).toHaveBeenCalledWith("kanban");
	});

	it("approves a plan from Telegram and reports the outcome, or a failure as not pending", async () => {
		submitReview.mockResolvedValueOnce(true).mockRejectedValueOnce(new Error("ipc closed"));
		renderHook(() => useNeedsYou({ onNavigate: vi.fn() }));
		approve("req-1", "t1");
		await waitFor(() => expect(reportNeedsYouApproval).toHaveBeenCalledWith("req-1", "approved"));
		expect(startTask).toHaveBeenCalledWith("t1");
		approve("req-2", "t2");
		await waitFor(() => expect(reportNeedsYouApproval).toHaveBeenCalledWith("req-2", "notPending"));
	});

	it("removes both listeners on unmount", () => {
		const { unmount } = renderHook(() => useNeedsYou({ onNavigate: vi.fn() }));
		unmount();
		expect(offOpen).toHaveBeenCalledTimes(1);
		expect(offApprove).toHaveBeenCalledTimes(1);
	});

	it("listens to nothing outside the desktop app", () => {
		vi.stubGlobal("electronAPI", undefined);
		const { unmount } = renderHook(() => useNeedsYou({ onNavigate: vi.fn() }));
		unmount();
		expect(offOpen).not.toHaveBeenCalled();
	});
});
