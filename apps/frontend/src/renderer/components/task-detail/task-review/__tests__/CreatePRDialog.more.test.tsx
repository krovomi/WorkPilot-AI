/**
 * @vitest-environment jsdom
 *
 * CreatePRDialog beyond creating a PR: the impact analysis and its failures,
 * the form checks, an existing PR, the visual proof posted with the PR and
 * its retry, and a branch with nothing to push.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../../shared/i18n";
import type {
	Task,
	VisualProofRun,
	WorktreeCreatePRResult,
	WorktreeStatus,
} from "../../../../../shared/types";
import { CreatePRDialog } from "../CreatePRDialog";

const api = {
	openExternal: vi.fn(),
	analyzeWorktreeImpact: vi.fn(),
	runVisualProof: vi.fn(),
};
const original = (globalThis as { electronAPI?: unknown }).electronAPI;

const task = {
	id: "t1",
	specId: "s1",
	projectId: "p1",
	title: "Add login",
	description: "",
	status: "human_review",
	subtasks: [],
	logs: [],
	createdAt: new Date(),
	updatedAt: new Date(),
} as Task;

const status: WorktreeStatus = {
	exists: true,
	worktreePath: "/wt",
	branch: "feature/login",
	baseBranch: "develop",
	commitCount: 2,
	filesChanged: 3,
	additions: 10,
	deletions: 4,
};

function proof(extra: Partial<VisualProofRun> = {}): VisualProofRun {
	return { id: "v1", status: "failed", screenshots: [], ...extra } as VisualProofRun;
}

const onCreatePR = vi.fn();
const onOpenChange = vi.fn();

function open(extra: { task?: Task; worktreeStatus?: WorktreeStatus | null } = {}) {
	const props = {
		open: true,
		task,
		worktreeStatus: status,
		onOpenChange,
		onCreatePR,
		...extra,
	};
	const view = render(<CreatePRDialog {...props} />);
	return {
		...view,
		reopen: () => {
			view.rerender(<CreatePRDialog {...props} open={false} />);
			view.rerender(<CreatePRDialog {...props} open />);
		},
	};
}

const createButton = () => screen.getByRole("button", { name: /Create Pull Request|Update PR/ });

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
	api.analyzeWorktreeImpact.mockResolvedValue({
		success: true,
		data: { success: true, body: "## Summary", rating: "1", features: "Login" },
	});
	onCreatePR.mockResolvedValue({ success: true, prUrl: "https://forge/pr/1" });
});

afterEach(() => {
	(globalThis as { electronAPI?: unknown }).electronAPI = original;
});

describe("CreatePRDialog impact analysis", () => {
	it("names the low and huge ratings and sends the rebuilt body", async () => {
		open();
		expect(await screen.findByText("1 — low impact")).toBeInTheDocument();
		expect(api.analyzeWorktreeImpact).toHaveBeenCalledWith("t1", "develop");
		await act(async () => fireEvent.click(createButton()));
		expect(onCreatePR.mock.calls[0][0].customBody).toContain("## Summary");
		expect(onCreatePR.mock.calls[0][0].customBody).toContain("Login");
	});

	it("shows a huge rating, and falls back on empty answers", async () => {
		api.analyzeWorktreeImpact.mockResolvedValueOnce({
			success: true,
			data: { success: true, rating: "5" },
		});
		const first = open({ worktreeStatus: { ...status, baseBranch: "" } });
		expect(await screen.findByText("5 — huge impact")).toBeInTheDocument();
		expect(api.analyzeWorktreeImpact).toHaveBeenCalledWith("t1", undefined);
		first.unmount();

		api.analyzeWorktreeImpact.mockResolvedValueOnce({ success: true, data: { success: true } });
		open();
		await waitFor(() => expect(screen.getByLabelText("Impact rating (1 to 5)")).toHaveTextContent("N/A"));
		await act(async () => fireEvent.click(createButton()));
		expect(onCreatePR.mock.calls[0][0].customBody).toBeDefined();
	});

	it("says the analysis failed, whatever the failure, and lets the backend write the body", async () => {
		const failures = [
			{ success: true, data: { success: false, error: "no diff" } },
			{ success: false, error: "bridge" },
			{ success: false },
		];
		for (const answer of failures) {
			api.analyzeWorktreeImpact.mockResolvedValueOnce(answer);
			const view = open();
			expect(await screen.findByText(/Automatic analysis failed/)).toBeInTheDocument();
			view.unmount();
		}
		api.analyzeWorktreeImpact.mockRejectedValueOnce(new Error("crash"));
		const thrown = open();
		expect(await screen.findByText(/Automatic analysis failed/)).toBeInTheDocument();
		thrown.unmount();

		api.analyzeWorktreeImpact.mockRejectedValueOnce("odd");
		open();
		expect(await screen.findByText(/Automatic analysis failed/)).toBeInTheDocument();
		await act(async () => fireEvent.click(createButton()));
		expect(onCreatePR.mock.calls[0][0].customBody).toBeUndefined();
	});

	it("drops an analysis that answers after the dialog closed", async () => {
		let answer: (value: unknown) => void = () => undefined;
		let fail: (reason: unknown) => void = () => undefined;
		api.analyzeWorktreeImpact
			.mockReturnValueOnce(new Promise((resolve) => { answer = resolve; }))
			.mockReturnValueOnce(new Promise((_r, reject) => { fail = reject; }));
		open().unmount();
		open().unmount();
		await act(async () => {
			answer({ success: true, data: { success: true, rating: "5" } });
			fail(new Error("late"));
		});
		expect(screen.queryByText("5 — huge impact")).not.toBeInTheDocument();
	});

	it("writes N/A in the PR when the analysis gave an empty rating", async () => {
		api.analyzeWorktreeImpact.mockResolvedValueOnce({
			success: true,
			data: { success: true, body: "## Summary", rating: " ", features: "" },
		});
		open();
		await waitFor(() => expect(api.analyzeWorktreeImpact).toHaveBeenCalled());
		await act(async () => undefined);
		await act(async () => fireEvent.click(createButton()));
		expect(onCreatePR.mock.calls[0][0].customBody).toContain("N/A");
	});

	it("does not analyse while closed", () => {
		render(
			<CreatePRDialog
				open={false}
				task={task}
				worktreeStatus={status}
				onOpenChange={onOpenChange}
				onCreatePR={onCreatePR}
			/>,
		);
		expect(api.analyzeWorktreeImpact).not.toHaveBeenCalled();
	});
});

describe("CreatePRDialog form", () => {
	it("refuses a branch name git would refuse, and an empty title", async () => {
		open();
		await screen.findByText("1 — low impact");
		fireEvent.change(screen.getByLabelText("Target branch"), { target: { value: "bad branch" } });
		await act(async () => fireEvent.click(createButton()));
		expect(screen.getByRole("alert")).toHaveTextContent("Branch name contains invalid characters");
		expect(onCreatePR).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("refuses an empty title, and lets an empty branch use the default", async () => {
		const view = open();
		await screen.findByText("1 — low impact");
		fireEvent.change(screen.getByLabelText("Target branch"), { target: { value: "" } });
		fireEvent.change(screen.getByLabelText("PR Title (optional)"), { target: { value: "  " } });
		await act(async () => fireEvent.click(createButton()));
		expect(screen.getByRole("alert")).toHaveTextContent("Pull request title cannot be empty.");

		view.reopen();
		await screen.findByText("1 — low impact");
		fireEvent.change(screen.getByLabelText("Target branch"), { target: { value: "" } });
		await act(async () => fireEvent.click(createButton()));
		expect(onCreatePR.mock.calls[0][0].targetBranch).toBeUndefined();
	});

	it("says an unknown error when creation answers nothing or throws something odd", async () => {
		onCreatePR.mockResolvedValueOnce(null);
		const view = open();
		await act(async () => fireEvent.click(createButton()));
		expect(screen.getByRole("alert")).toHaveTextContent(
			"An unknown error occurred while creating the pull request",
		);
		onCreatePR.mockResolvedValueOnce({ success: false });
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
		expect(screen.getByRole("alert")).toHaveTextContent("An unknown error occurred");

		onCreatePR.mockRejectedValueOnce(new Error("push refused"));
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
		expect(screen.getByRole("alert")).toHaveTextContent("push refused");

		onCreatePR.mockRejectedValueOnce("odd");
		await act(async () => fireEvent.click(screen.getByRole("button", { name: "Retry" })));
		expect(screen.getByRole("alert")).toHaveTextContent("An unknown error occurred");
		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(onOpenChange).toHaveBeenCalledWith(false);
		view.unmount();
	});

	it("shows Creating… while the PR is being created", async () => {
		let finish: (value: WorktreeCreatePRResult) => void = () => undefined;
		onCreatePR.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
		open();
		await screen.findByText("1 — low impact");
		fireEvent.click(createButton());
		expect(await screen.findByText("Creating PR...")).toBeInTheDocument();
		await act(async () => finish({ success: true }));
	});

	it("warns and holds the button when the branch has nothing to push", () => {
		open({ worktreeStatus: { ...status, commitCount: 0, filesChanged: 0, baseBranch: "" } });
		expect(screen.getByTestId("pr-empty-warning")).toHaveTextContent("« Unknown »");
		expect(createButton()).toBeDisabled();
	});

	it("counts a branch whose changed files are unknown as empty when it has no commit", () => {
		open({ worktreeStatus: { exists: true, commitCount: 0 } as WorktreeStatus });
		expect(screen.getByTestId("pr-empty-warning")).toBeInTheDocument();
		expect(createButton()).toBeDisabled();
	});

	it("shows a disagreeing cross review in red", () => {
		open({
			task: {
				...task,
				crossReview: { verdict: "disagree", provider: "openai", model: "gpt-5", blockers: 2 },
			} as Task,
		});
		expect(screen.getByText(/2 blocking problems/)).toHaveClass("text-destructive");
	});

	it("shows zero counts and an unknown branch when the worktree tells nothing", () => {
		const { rerender } = render(
			<CreatePRDialog
				open
				task={task}
				worktreeStatus={{ exists: true, filesChanged: 1 } as WorktreeStatus}
				onOpenChange={onOpenChange}
				onCreatePR={onCreatePR}
			/>,
		);
		expect(screen.getByText("Unknown")).toBeInTheDocument();
		expect(screen.getByText("+0")).toBeInTheDocument();
		expect(screen.getByText("-0")).toBeInTheDocument();
		expect(screen.getByText("0")).toBeInTheDocument();
		expect(createButton()).toBeEnabled();

		rerender(
			<CreatePRDialog
				open
				task={task}
				worktreeStatus={{ exists: true, commitCount: 1 } as WorktreeStatus}
				onOpenChange={onOpenChange}
				onCreatePR={onCreatePR}
			/>,
		);
		expect(screen.queryByTestId("pr-empty-warning")).not.toBeInTheDocument();
	});
});

describe("CreatePRDialog existing PR", () => {
	it("opens the existing PR and says Updating… while it pushes", async () => {
		let finish: (value: WorktreeCreatePRResult) => void = () => undefined;
		onCreatePR.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
		open({ task: { ...task, prUrl: "https://forge/pr/9" } });
		fireEvent.click(screen.getByRole("button", { name: /https:\/\/forge\/pr\/9/ }));
		expect(api.openExternal).toHaveBeenCalledWith("https://forge/pr/9");
		await screen.findByText("1 — low impact");
		fireEvent.click(createButton());
		expect(await screen.findByText("Updating PR...")).toBeInTheDocument();
		await act(async () => finish({ success: true }));
	});
});

describe("CreatePRDialog visual proof", () => {
	it("shows the proof posted with the PR, opens it and opens the PR", async () => {
		onCreatePR.mockResolvedValueOnce({
			success: true,
			prUrl: "https://forge/pr/1",
			visualProof: proof({
				status: "passed",
				screenshots: [{}, {}] as VisualProofRun["screenshots"],
				commentUrl: "https://forge/pr/1#c",
				error: "one page failed",
			}),
		});
		open();
		await act(async () => fireEvent.click(createButton()));
		expect(screen.getByText("Visual proof: passed")).toBeInTheDocument();
		expect(screen.getByText("2 screenshots added to the PR")).toBeInTheDocument();
		expect(screen.getByText("one page failed")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Retry visual proof" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: "Open proof comment" }));
		fireEvent.click(screen.getByTestId("pr-link-button"));
		expect(api.openExternal.mock.calls).toEqual([["https://forge/pr/1#c"], ["https://forge/pr/1"]]);
		const closes = screen.getAllByRole("button", { name: "Close" });
		fireEvent.click(closes[0]);
		expect(onOpenChange).toHaveBeenCalledWith(false);
	});

	it("runs a failed proof again and shows the new one", async () => {
		onCreatePR.mockResolvedValueOnce({ success: true, visualProof: proof() });
		api.runVisualProof.mockResolvedValueOnce({ success: true, data: proof({ status: "passed" }) });
		open();
		await act(async () => fireEvent.click(createButton()));
		expect(screen.getByText("Visual proof: failed")).toBeInTheDocument();
		await act(async () =>
			fireEvent.click(screen.getByRole("button", { name: "Retry visual proof" })),
		);
		expect(api.runVisualProof).toHaveBeenCalledWith("t1");
		expect(screen.getByText("Visual proof: passed")).toBeInTheDocument();
	});

	it("says why the proof could not be run again", async () => {
		onCreatePR.mockResolvedValue({ success: true, visualProof: proof({ status: "skipped" }) });
		open();
		await act(async () => fireEvent.click(createButton()));
		const retry = () => screen.getByRole("button", { name: "Retry visual proof" });

		api.runVisualProof.mockResolvedValueOnce({ success: false, error: "emulator busy" });
		await act(async () => fireEvent.click(retry()));
		expect(screen.getByRole("alert")).toHaveTextContent("emulator busy");

		api.runVisualProof.mockResolvedValueOnce({ success: true });
		await act(async () => fireEvent.click(retry()));
		expect(screen.getByRole("alert")).toHaveTextContent("The visual proof could not be run again.");

		api.runVisualProof.mockRejectedValueOnce(new Error("bridge down"));
		await act(async () => fireEvent.click(retry()));
		expect(screen.getByRole("alert")).toHaveTextContent("bridge down");

		api.runVisualProof.mockRejectedValueOnce("odd");
		await act(async () => fireEvent.click(retry()));
		expect(screen.getByRole("alert")).toHaveTextContent("The visual proof could not be run again.");
	});

	it("keeps a proof that lands after the dialog was reopened off the new form", async () => {
		onCreatePR.mockResolvedValueOnce({ success: true, visualProof: proof() });
		let finish: (value: unknown) => void = () => undefined;
		api.runVisualProof.mockReturnValueOnce(new Promise((resolve) => { finish = resolve; }));
		const view = open();
		await act(async () => fireEvent.click(createButton()));
		fireEvent.click(screen.getByRole("button", { name: "Retry visual proof" }));
		view.reopen();
		await act(async () => finish({ success: true, data: proof({ status: "passed" }) }));
		expect(screen.queryByText(/Visual proof:/)).not.toBeInTheDocument();
		expect(createButton()).toBeInTheDocument();
	});
});
