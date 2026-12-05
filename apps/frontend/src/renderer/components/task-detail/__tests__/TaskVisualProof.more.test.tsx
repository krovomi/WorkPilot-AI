/**
 * @vitest-environment jsdom
 *
 * The visual proof tab beyond its happy path: the running state kept in sync
 * with the main process, local screenshots that cannot be read, a PR found on
 * the branch after the capture, failed runs and every part of a finished run.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { Task, VisualProofRun } from "../../../../shared/types";
import { useTaskStore } from "../../../stores/task-store";
import { TaskVisualProof } from "../TaskVisualProof";

type Shot = VisualProofRun["screenshots"][number];

function shot(label: string, extra: Partial<Shot> = {}): Shot {
	return {
		label,
		relativePath: `shots/${label}.png`,
		absolutePath: `/tmp/${label}.png`,
		width: 800,
		height: 600,
		capturedAt: "2026-12-04T10:00:00.000Z",
		...extra,
	};
}

function proof(extra: Partial<VisualProofRun> = {}): VisualProofRun {
	return {
		id: "run-1",
		status: "passed",
		taskId: "task-1",
		specId: "spec-1",
		screenshots: [],
		startedAt: "2026-12-04T09:59:00.000Z",
		...extra,
	} as VisualProofRun;
}

function task(extra: Partial<Task> = {}, visualProof?: VisualProofRun): Task {
	return {
		id: "task-1",
		specId: "spec-1",
		projectId: "project-1",
		title: "Task",
		description: "",
		status: "done",
		subtasks: [],
		logs: [],
		createdAt: new Date("2026-12-04T08:00:00.000Z"),
		updatedAt: new Date("2026-12-04T09:00:00.000Z"),
		metadata: visualProof ? { visualProof } : {},
		...extra,
	} as Task;
}

const api = {
	openExternal: vi.fn(),
	runVisualProof: vi.fn(),
	syncVisualProof: vi.fn(),
	invoke: vi.fn(),
	getVisualProofStatus: vi.fn(),
	onVisualProofRunning: vi.fn(),
};
const original = (globalThis as { electronAPI?: unknown }).electronAPI;
let broadcast: (taskId: string, running: boolean) => void = () => undefined;
const unsubscribe = vi.fn();
const updateTask = vi.fn();
const initialStore = useTaskStore.getState();

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
	api.getVisualProofStatus.mockResolvedValue({ success: true, data: { running: false } });
	api.onVisualProofRunning.mockImplementation((callback) => {
		broadcast = callback;
		return unsubscribe;
	});
	api.syncVisualProof.mockResolvedValue({ success: true, data: {} });
	api.invoke.mockResolvedValue({
		success: true,
		data: { base64: "cG5n", mimeType: "image/png" },
	});
	useTaskStore.setState({ updateTask });
});

afterEach(() => {
	useTaskStore.setState(initialStore, true);
	(globalThis as { electronAPI?: unknown }).electronAPI = original;
});

const runButton = () => screen.getByRole("button", { name: /Run visual proof|Retry/ });

describe("TaskVisualProof running state", () => {
	it("spins while the main process says this task runs, and stops listening on close", async () => {
		const { unmount } = render(<TaskVisualProof task={task()} />);
		await waitFor(() => expect(api.getVisualProofStatus).toHaveBeenCalledWith("task-1"));
		act(() => broadcast("task-1", true));
		expect(runButton()).toBeDisabled();
		act(() => broadcast("other-task", false));
		expect(runButton()).toBeDisabled();
		act(() => broadcast("task-1", false));
		expect(runButton()).toBeEnabled();
		unmount();
		expect(unsubscribe).toHaveBeenCalled();
	});

	it("keeps the button free when the status cannot be read", async () => {
		api.getVisualProofStatus.mockResolvedValueOnce({ success: false, error: "no" });
		const first = render(<TaskVisualProof task={task()} />);
		await waitFor(() => expect(api.getVisualProofStatus).toHaveBeenCalled());
		expect(runButton()).toBeEnabled();
		first.unmount();

		api.getVisualProofStatus.mockRejectedValueOnce(new Error("bridge down"));
		render(<TaskVisualProof task={task()} />);
		await waitFor(() => expect(api.getVisualProofStatus).toHaveBeenCalledTimes(2));
		expect(runButton()).toBeEnabled();
	});

	it("ignores a status that answers after the tab closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		api.getVisualProofStatus.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const { unmount } = render(<TaskVisualProof task={task()} />);
		unmount();
		await act(async () => answer({ success: true, data: { running: true } }));
		expect(api.getVisualProofStatus).toHaveBeenCalledTimes(1);
	});
});

describe("TaskVisualProof runs", () => {
	it("says why a run failed, with its own reason or a default one", async () => {
		api.runVisualProof.mockResolvedValueOnce({ success: false, error: "no emulator" });
		render(<TaskVisualProof task={task()} />);
		await act(async () => fireEvent.click(runButton()));
		expect(screen.getByText("no emulator")).toBeInTheDocument();
		expect(runButton()).toBeEnabled();

		api.runVisualProof.mockResolvedValueOnce({ success: true });
		await act(async () => fireEvent.click(runButton()));
		expect(screen.getByText("Failed to run visual proof")).toBeInTheDocument();

		api.runVisualProof.mockRejectedValueOnce("crash");
		await act(async () => fireEvent.click(runButton()));
		expect(screen.getByText("Failed to run visual proof")).toBeInTheDocument();
	});

	it("shows a new run, saves it on the task and links it to a PR found on the branch", async () => {
		const run = proof({ screenshots: [] });
		api.runVisualProof.mockResolvedValueOnce({ success: true, data: run });
		const synced = proof({ status: "failed", prUrl: "https://forge/pr/7" });
		api.syncVisualProof
			.mockResolvedValueOnce({ success: true, data: {} })
			.mockResolvedValueOnce({
				success: true,
				data: { prUrl: "https://forge/pr/7", visualProof: synced },
			});
		render(<TaskVisualProof task={task()} />);
		await waitFor(() => expect(api.syncVisualProof).toHaveBeenCalledTimes(1));
		await act(async () => fireEvent.click(runButton()));

		expect(updateTask).toHaveBeenCalledWith("task-1", {
			metadata: { visualProof: run },
		});
		await waitFor(() => expect(api.syncVisualProof).toHaveBeenCalledTimes(2));
		expect(updateTask).toHaveBeenLastCalledWith("task-1", {
			metadata: { prUrl: "https://forge/pr/7", visualProof: synced },
		});
		expect(screen.getByText("failed")).toBeInTheDocument();
		expect(screen.getByText("Linked to PR")).toBeInTheDocument();
	});

	it("does not probe again when a run already names its PR", async () => {
		api.runVisualProof.mockResolvedValueOnce({
			success: true,
			data: proof({ prUrl: "https://forge/pr/1" }),
		});
		render(<TaskVisualProof task={task()} />);
		await waitFor(() => expect(api.syncVisualProof).toHaveBeenCalledTimes(1));
		await act(async () => fireEvent.click(runButton()));
		expect(screen.getByText("Linked to PR")).toBeInTheDocument();
		expect(api.syncVisualProof).toHaveBeenCalledTimes(1);
	});

	it("drops a run that finishes after the tab closed", async () => {
		let finish: (value: unknown) => void = () => undefined;
		api.runVisualProof.mockReturnValueOnce(
			new Promise((resolve) => {
				finish = resolve;
			}),
		);
		const { unmount } = render(<TaskVisualProof task={task()} />);
		fireEvent.click(runButton());
		unmount();
		await act(async () => finish({ success: true, data: proof() }));
		expect(updateTask).not.toHaveBeenCalled();

		api.runVisualProof.mockReturnValueOnce(
			new Promise((_resolve, reject) => {
				finish = reject;
			}),
		);
		const again = render(<TaskVisualProof task={task()} />);
		fireEvent.click(runButton());
		again.unmount();
		await act(async () => finish(new Error("late")));
		expect(screen.queryByText("late")).not.toBeInTheDocument();
	});
});

describe("TaskVisualProof PR link", () => {
	it("publishes captures to a PR found on the branch, keeping the run when none comes back", async () => {
		const current = proof({ screenshots: [] });
		api.syncVisualProof.mockResolvedValueOnce({
			success: true,
			data: { prUrl: "https://forge/pr/9" },
		});
		render(<TaskVisualProof task={task({}, current)} />);
		await waitFor(() =>
			expect(updateTask).toHaveBeenCalledWith("task-1", {
				metadata: { visualProof: current, prUrl: "https://forge/pr/9" },
			}),
		);
	});

	it("leaves the run unlinked when the probe fails or the tab already closed", async () => {
		api.syncVisualProof.mockRejectedValueOnce(new Error("offline"));
		const first = render(<TaskVisualProof task={task({}, proof())} />);
		await waitFor(() => expect(api.syncVisualProof).toHaveBeenCalledTimes(1));
		expect(screen.getByText("Not linked to a PR yet")).toBeInTheDocument();
		first.unmount();

		let answer: (value: unknown) => void = () => undefined;
		api.syncVisualProof.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const second = render(<TaskVisualProof task={task({}, proof())} />);
		second.unmount();
		await act(async () => answer({ success: true, data: { prUrl: "https://forge/pr/2" } }));
		expect(updateTask).not.toHaveBeenCalled();
	});

	it("takes the PR from the task when the run names none, and never probes then", async () => {
		const { rerender } = render(
			<TaskVisualProof task={task({ prUrl: "https://forge/pr/3" }, proof())} />,
		);
		fireEvent.click(screen.getByRole("button", { name: "Open PR" }));
		expect(api.openExternal).toHaveBeenCalledWith("https://forge/pr/3");

		rerender(
			<TaskVisualProof
				task={task({ metadata: { prUrl: "https://forge/pr/4", visualProof: proof() } })}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "Open PR" }));
		expect(api.openExternal).toHaveBeenLastCalledWith("https://forge/pr/4");
		expect(api.syncVisualProof).not.toHaveBeenCalled();
	});
});

describe("TaskVisualProof local screenshots", () => {
	it("says the first reason a local screenshot could not be read", async () => {
		api.invoke
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ success: true, data: { base64: 1, mimeType: "image/png" } })
			.mockResolvedValueOnce({ success: false, error: "denied" });
		render(
			<TaskVisualProof
				task={task({}, proof({ screenshots: [shot("a"), shot("b"), shot("c")] }))}
			/>,
		);
		expect(await screen.findByText("Unable to load the local screenshot")).toBeInTheDocument();
		expect(screen.getAllByText("Loading screenshot...")).toHaveLength(3);
	});

	it("names a refusal, a thrown error, or neither", async () => {
		api.invoke.mockResolvedValueOnce({ success: false, error: "denied" });
		const first = render(<TaskVisualProof task={task({}, proof({ screenshots: [shot("a")] }))} />);
		expect(await screen.findByText("denied")).toBeInTheDocument();
		first.unmount();

		api.invoke.mockResolvedValueOnce({ success: false });
		const second = render(<TaskVisualProof task={task({}, proof({ screenshots: [shot("b")] }))} />);
		expect(await screen.findByText("Unable to load the local screenshot")).toBeInTheDocument();
		second.unmount();

		api.invoke.mockRejectedValueOnce(new Error("io error"));
		const third = render(<TaskVisualProof task={task({}, proof({ screenshots: [shot("c")] }))} />);
		expect(await screen.findByText("io error")).toBeInTheDocument();
		third.unmount();

		api.invoke.mockRejectedValueOnce("odd");
		render(<TaskVisualProof task={task({}, proof({ screenshots: [shot("d")] }))} />);
		expect(await screen.findByText("Unable to load the local screenshot")).toBeInTheDocument();
	});

	it("drops screenshots that load after the tab closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		api.invoke.mockReturnValueOnce(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const { unmount } = render(
			<TaskVisualProof task={task({}, proof({ screenshots: [shot("a")] }))} />,
		);
		unmount();
		await act(async () => answer({ success: false, error: "late" }));
		expect(screen.queryByText("late")).not.toBeInTheDocument();
	});
});

describe("TaskVisualProof finished run", () => {
	it("shows every detail of a run and opens its links", async () => {
		render(
			<TaskVisualProof
				task={task(
					{},
					proof({
						status: "pending",
						isolated: true,
						prUrl: "https://forge/pr/5",
						commentUrl: "https://forge/pr/5#c1",
						appUrl: "http://localhost:3000",
						error: "the app crashed",
						publishError: "push refused",
						apiSmoke: {
							attempted: 2,
							passed: 1,
							failed: 1,
							results: [
								{ method: "GET", path: "/health", status: 200, durationMs: 3, ok: true },
								{ method: "POST", path: "/items", durationMs: 9, ok: false },
							],
						},
						screenshots: [shot("home", { url: "https://forge/home.png" })],
					} as Partial<VisualProofRun>),
				)}
			/>,
		);
		expect(screen.getByText("pending")).toBeInTheDocument();
		expect(screen.getByText("isolated")).toBeInTheDocument();
		expect(screen.getByText("Automated capture generated by WorkPilot.")).toBeInTheDocument();
		expect(screen.getAllByText("-")).toHaveLength(4);
		expect(screen.getByText("the app crashed")).toBeInTheDocument();
		expect(screen.getByText(/could not be pushed to the task branch.*push refused/)).toBeInTheDocument();
		expect(screen.getByText("1/2 endpoints OK")).toHaveClass("text-[var(--error)]");
		expect(screen.getByText("—")).toBeInTheDocument();
		expect(screen.getByText("❌")).toBeInTheDocument();
		expect(screen.getByRole("img", { name: "home" })).toHaveAttribute(
			"src",
			"https://forge/home.png",
		);

		fireEvent.click(screen.getByRole("button", { name: "Open comment" }));
		fireEvent.click(screen.getByRole("button", { name: "Open captured URL" }));
		expect(api.openExternal.mock.calls).toEqual([
			["https://forge/pr/5#c1"],
			["http://localhost:3000"],
		]);
	});

	it("marks a clean API smoke run, a skipped run and a local passed one", () => {
		const { rerender } = render(
			<TaskVisualProof
				task={task(
					{},
					proof({
						status: "skipped",
						apiSmoke: {
							attempted: 1,
							passed: 1,
							failed: 0,
							results: [{ method: "GET", path: "/", status: 200, durationMs: 1, ok: true }],
						},
					} as Partial<VisualProofRun>),
				)}
			/>,
		);
		expect(screen.getByText("skipped")).toBeInTheDocument();
		expect(screen.getByText("1/1 endpoints OK")).toHaveClass("text-[var(--success)]");
		expect(screen.getByText("No screenshot was generated for this run.")).toBeInTheDocument();

		rerender(<TaskVisualProof task={task({}, proof({ status: "passed" }))} />);
		expect(
			screen.getByText(
				"These screenshots are stored locally and will be published to the PR as soon as one exists.",
			),
		).toBeInTheDocument();
	});

	it("shows a run that failed again under the last one", async () => {
		api.runVisualProof.mockResolvedValueOnce({ success: false, error: "busy" });
		render(<TaskVisualProof task={task({}, proof({ status: "failed" }))} />);
		await act(async () => fireEvent.click(runButton()));
		expect(screen.getByText("busy")).toBeInTheDocument();
		expect(screen.getByText("failed")).toBeInTheDocument();
	});
});
