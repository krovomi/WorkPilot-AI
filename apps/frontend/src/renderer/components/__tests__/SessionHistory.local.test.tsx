/**
 * The session history of a project of this computer: main reads the local
 * backend; the view says when it did not answer, shows its refusal, and drops
 * an answer that comes back after the view closed.
 */

import { act, cleanup, render, screen } from "@testing-library/react";
import type { Project } from "@shared/types";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useProjectStore } from "../../stores/project-store";
import { SessionHistory } from "../SessionHistory";

const localProject = { id: "local-1", name: "Mine", path: "/home/me/mine" } as unknown as Project;
const listSessionHistory = vi.fn();

beforeEach(() => {
	listSessionHistory.mockReset();
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = {
		...(globalThis as unknown as { electronAPI?: object }).electronAPI,
		listSessionHistory,
	};
	useProjectStore.setState({ projects: [localProject] });
});

afterEach(async () => {
	cleanup();
	await act(async () => {
		await new Promise((resolve) => setTimeout(resolve, 0));
	});
	useProjectStore.setState({ projects: [] });
});

describe("SessionHistory, a project of this computer", () => {
	it("lists the sessions main read from the local backend", async () => {
		listSessionHistory.mockResolvedValue({
			success: true,
			sessions: [{ session_id: "s-1", status: "completed", started_at: "2026-11-28T10:00:00Z", task_title: "002-export" }],
		});
		render(<SessionHistory projectId="local-1" />);
		expect(await screen.findByText("002-export")).toBeInTheDocument();
		expect(listSessionHistory).toHaveBeenCalledWith("local-1");
	});

	it("shows an empty history when the backend gives no list", async () => {
		listSessionHistory.mockResolvedValue({ success: true });
		render(<SessionHistory projectId="local-1" />);
		expect(await screen.findByText(/No session/i)).toBeInTheDocument();
	});

	it("says when the local backend did not answer, or what it refused", async () => {
		listSessionHistory.mockResolvedValueOnce({ success: false, unreachable: true });
		const first = render(<SessionHistory projectId="local-1" />);
		expect(await screen.findByText(/The local WorkPilot backend did not answer/)).toBeInTheDocument();
		first.unmount();

		listSessionHistory.mockResolvedValueOnce({ success: false, error: "Replay store locked" });
		const second = render(<SessionHistory projectId="local-1" />);
		expect(await screen.findByText("Replay store locked")).toBeInTheDocument();
		second.unmount();

		listSessionHistory.mockResolvedValueOnce({ success: false });
		render(<SessionHistory projectId="local-1" />);
		expect(await screen.findByText("Could not load the sessions.")).toBeInTheDocument();
	});

	it("treats a thrown call as an unreachable backend, but not an abort", async () => {
		listSessionHistory.mockRejectedValueOnce(new Error("bridge gone"));
		const first = render(<SessionHistory projectId="local-1" />);
		expect(await screen.findByText(/The local WorkPilot backend did not answer/)).toBeInTheDocument();
		first.unmount();

		listSessionHistory.mockRejectedValueOnce(Object.assign(new Error("aborted"), { name: "AbortError" }));
		render(<SessionHistory projectId="local-1" />);
		await act(async () => {
			await new Promise((resolve) => setTimeout(resolve, 0));
		});
		expect(screen.queryByText(/did not answer/)).not.toBeInTheDocument();
	});

	it("drops an answer that comes back after the view closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		listSessionHistory.mockImplementationOnce(
			() => new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const { unmount } = render(<SessionHistory projectId="local-1" />);
		unmount();
		await act(async () => answer({ success: false, error: "late" }));
		expect(screen.queryByText("late")).not.toBeInTheDocument();
	});
});
