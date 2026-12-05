/** @vitest-environment jsdom */
/**
 * PrFollowupCard, the rest: every verdict's colour, a fix pushed, review
 * threads handed to the fixer, the task's own PR link, and stopping a
 * follow-through (refused with or without a reason, or answered with nothing).
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { PrFollowupDecision, PrFollowupStatus, Task } from "../../../../shared/types";
import { usePrFollowupStore } from "../../../stores/pr-followup-store";
import { decisionVariant, PrFollowupCard } from "../PrFollowupCard";

const task = { id: "task-1", prUrl: "https://github.com/acme/app/pull/7", metadata: {} } as unknown as Task;

const pushed: PrFollowupStatus = {
	running: true,
	round: {
		decision: "fix",
		reason: "",
		action: "fixed",
		head_sha: "b".repeat(40),
		pushed_sha: "0123456789abcdef",
		detail: "",
		failing: [],
		base_failing: [],
		threads: [{}, {}] as never,
		violations: [],
		finished: true,
	},
};

const api = {
	getPrFollowupStatus: vi.fn(),
	startPrFollowup: vi.fn(),
	stopPrFollowup: vi.fn(),
};
const original = globalThis.electronAPI;

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
	usePrFollowupStore.setState({ byTask: {} });
	api.getPrFollowupStatus.mockResolvedValue({ success: true, data: pushed });
});
afterEach(() => {
	cleanup();
	(globalThis as { electronAPI?: unknown }).electronAPI = original;
});

describe("decisionVariant", () => {
	it.each([
		["green", "success"],
		["merged", "success"],
		["stuck", "destructive"],
		["exhausted", "destructive"],
		["unknown", "destructive"],
		["fix", "warning"],
		["pending", "warning"],
		["base_red", "warning"],
		["no_checks", "warning"],
		["closed", "muted"],
	] as const)("colours %s as %s", (decision, variant) => {
		expect(decisionVariant(decision as PrFollowupDecision)).toBe(variant);
	});
});

describe("PrFollowupCard", () => {
	it("says the fix was pushed and how many threads went to the fixer, from the task's own PR link", async () => {
		render(<PrFollowupCard task={task} />);
		expect(await screen.findByText("Fix pushed: 01234567")).toBeInTheDocument();
		expect(screen.getByText("2 review thread(s) given to the fixer")).toBeInTheDocument();
		expect(screen.getByText("Following")).toBeInTheDocument();
		// No reason of its own: the card says what it does.
		expect(screen.getByText(/Keeps driving the pull request/)).toBeInTheDocument();
		expect(api.getPrFollowupStatus).toHaveBeenCalledWith("task-1");
	});

	it("shows why a stop was refused", async () => {
		api.stopPrFollowup.mockResolvedValue({ success: false, error: "no worktree" });
		render(<PrFollowupCard task={task} />);
		fireEvent.click(await screen.findByRole("button", { name: "Stop" }));
		expect(await screen.findByText("no worktree")).toBeInTheDocument();
		expect(api.stopPrFollowup).toHaveBeenCalledWith("task-1");
	});

	it("keeps the card as it was when the stop is refused without a reason, or answered with nothing", async () => {
		api.stopPrFollowup.mockResolvedValueOnce({ success: false }).mockResolvedValueOnce({ success: true });
		const { container } = render(<PrFollowupCard task={task} />);
		const stop = await screen.findByRole("button", { name: "Stop" });
		fireEvent.click(stop);
		await waitFor(() => expect(stop).toBeEnabled());
		expect(container.querySelector(".text-destructive")).toBeNull();
		fireEvent.click(stop);
		await waitFor(() => expect(api.stopPrFollowup).toHaveBeenCalledTimes(2));
		await waitFor(() => expect(stop).toBeEnabled());
		expect(screen.getByRole("button", { name: "Stop" })).toBeInTheDocument();
	});
});
