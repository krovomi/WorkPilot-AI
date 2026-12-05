/**
 * @vitest-environment jsdom
 */
/**
 * Best-of-N, the parts the first file leaves: the form's variants, the live
 * build of each variant, a ranking with nothing to recommend, the answers that
 * fail, and the run that ends kept or discarded.
 */

import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import "@testing-library/jest-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../shared/i18n";
import type { BestOfNState, BestOfNStatus, Task } from "../../../shared/types";

vi.mock("../task-engine/EngineTrioPicker", () => ({
	EngineTrioPicker: ({
		value,
		onChange,
		idPrefix,
	}: {
		value: { provider: string; model: string; effort: string };
		onChange: (next: { provider: string; model: string; effort: string }) => void;
		idPrefix: string;
	}) => (
		<button
			type="button"
			data-testid="picker"
			onClick={() => onChange({ ...value, provider: `${value.provider}+` })}
		>
			{`${idPrefix}:${value.provider}`}
		</button>
	),
}));
vi.mock("../../hooks/useConfiguredProviders", () => ({
	useConfiguredProviders: () => ({ providers: [], loading: false }),
}));
vi.mock("./BestOfNArbiterPanel", () => ({
	BestOfNArbiterPanel: ({ busy }: { busy: boolean }) => (
		<p>{`arbiter panel${busy ? " (busy)" : ""}`}</p>
	),
}));
const loadTasks = vi.hoisted(() => vi.fn());
vi.mock("../../stores/task-store", () => ({ loadTasks }));

import { BestOfNCard } from "./BestOfNCard";

const task = {
	id: "001-login",
	specId: "001-login",
	projectId: "project-1",
	title: "Login",
	status: "queue",
	metadata: { provider: "openai", model: "model-b", thinkingLevel: "medium" },
} as unknown as Task;

const engineA = { provider: "anthropic", model: "model-a", effort: "high" } as never;

function score(index: number, extra: object = {}) {
	return {
		spec_id: `001-login-bon${index}`,
		index,
		engine: engineA,
		exit_code: 0,
		worktree: true,
		subtasks_done: 1,
		subtasks_total: 3,
		build_complete: false,
		qa_status: null,
		goal_status: null,
		goal_reason: "",
		diff_lines: null,
		diff_files: null,
		cost_usd: null,
		cost_complete: true,
		rank: index,
		...extra,
	};
}

const running: BestOfNState = {
	parent: "001-login",
	phase: "running",
	createdAt: "x",
	variants: [
		{ index: 1, specId: "bon1", engine: engineA, exitCode: null },
		{ index: 2, specId: "bon2", engine: engineA, exitCode: null },
		{ index: 3, specId: "bon3", engine: engineA, exitCode: null, interrupted: true },
		{ index: 4, specId: "bon4", engine: engineA, exitCode: 2 },
	],
};

const ranked: BestOfNState = {
	parent: "001-login",
	phase: "ranked",
	createdAt: "x",
	variants: [],
	ranking: {
		criteria: ["build"],
		skipped: {},
		recommended: null,
		at: "x",
		variants: [
			score(1, { qa_status: "rejected", goal_status: "met", goal_reason: "all done" }),
			score(2, { qa_status: "error", goal_status: "odd", worktree: false }),
			score(3, { diff_lines: 7 }),
		],
	},
	arbiter: { status: "pending" } as never,
} as unknown as BestOfNState;

let emit: (taskId: string, status: BestOfNStatus) => void = () => undefined;
const stop = vi.fn();
const api = {
	getBestOfNStatus: vi.fn(),
	onBestOfNEvent: vi.fn((listener: typeof emit) => {
		emit = listener;
		return stop;
	}),
	startBestOfN: vi.fn(),
	adoptBestOfN: vi.fn(),
	rankBestOfN: vi.fn(),
	discardBestOfN: vi.fn(),
};
const saved = globalThis.electronAPI;

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = api;
	api.getBestOfNStatus.mockResolvedValue({ success: true, data: { state: null, running: [] } });
});
afterEach(() => {
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = saved;
});

function pushed(status: BestOfNStatus, taskId = "001-login") {
	act(() => emit(taskId, status));
}

describe("BestOfNCard setup", () => {
	it("edits, removes and caps the variants, and keeps the form on a refused start", async () => {
		api.startBestOfN.mockResolvedValue({ success: false, error: "a run is already open" });
		render(<BestOfNCard task={task} />);
		fireEvent.click(screen.getByRole("button", { name: "Set up" }));

		expect(screen.queryByRole("button", { name: "Remove this variant" })).not.toBeInTheDocument();
		const add = screen.getByRole("button", { name: "Add a variant" });
		fireEvent.click(add);
		fireEvent.click(add);
		expect(add).toBeDisabled();
		expect(screen.getAllByTestId("picker")).toHaveLength(4);

		fireEvent.click(screen.getAllByTestId("picker")[1]);
		expect(screen.getAllByTestId("picker")[1]).toHaveTextContent("bon-001-login-1:openai+");
		fireEvent.click(screen.getAllByRole("button", { name: "Remove this variant" })[0]);
		expect(screen.getAllByTestId("picker").map((p) => p.textContent)).toEqual([
			"bon-001-login-0:openai+",
			"bon-001-login-1:openai",
			"bon-001-login-2:openai",
		]);

		fireEvent.click(screen.getByRole("button", { name: "Build 3 variants" }));
		expect(await screen.findByText("a run is already open")).toBeInTheDocument();
		expect(screen.getAllByTestId("picker")).toHaveLength(3);

		fireEvent.click(screen.getByRole("button", { name: "Cancel" }));
		expect(screen.queryByTestId("picker")).not.toBeInTheDocument();
		expect(screen.getByText(/Build this task 2 to 4 times/)).toBeInTheDocument();
	});

	it("closes the form once the run starts, and shows the variants as they build", async () => {
		api.startBestOfN.mockResolvedValue({ success: true });
		render(<BestOfNCard task={task} />);
		fireEvent.click(screen.getByRole("button", { name: "Set up" }));
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Build 2 variants" }));
		});
		expect(screen.queryByTestId("picker")).not.toBeInTheDocument();

		pushed({ state: running, running: ["bon1"], busy: "preparing" });
		expect(screen.getByText("Building")).toBeInTheDocument();
		expect(screen.getByText("Setting up the worktrees…")).toBeInTheDocument();
		expect(screen.getByText("Running")).toBeInTheDocument();
		expect(screen.getByText("Starting")).toBeInTheDocument();
		expect(screen.getByText(/Interrupted: the app closed/)).toBeInTheDocument();
		expect(screen.getByText("Ended (exit 2)")).toBeInTheDocument();
		// A variant still builds: nothing to rank yet.
		expect(screen.queryByRole("button", { name: "Rank the variants" })).not.toBeInTheDocument();

		// Another task's run does not reach this card.
		pushed({ state: null, running: [] }, "002-other");
		expect(screen.getByText("Building")).toBeInTheDocument();
	});

	it("hides the setup while the task cannot take a run", () => {
		const { container } = render(<BestOfNCard task={task} editable={false} />);
		expect(container).toBeEmptyDOMElement();
	});
});

describe("BestOfNCard open run", () => {
	it("ranks finished variants, and shows the run's own error", async () => {
		api.getBestOfNStatus.mockResolvedValue({
			success: true,
			data: {
				state: { ...running, variants: [running.variants[3]] },
				running: [],
				error: "one variant failed to start",
			},
		});
		api.rankBestOfN.mockResolvedValue({ success: true, data: { state: ranked, running: [] } });
		render(<BestOfNCard task={{ ...task, status: "human_review" }} />);

		expect(await screen.findByText("one variant failed to start")).toBeInTheDocument();
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: "Rank the variants" }));
		});
		expect(api.rankBestOfN).toHaveBeenCalledWith("001-login");

		expect(screen.getByText("Ranked")).toBeInTheDocument();
		expect(screen.getByText("Rejected")).toBeInTheDocument();
		expect(screen.getByText("Not signed off")).toBeInTheDocument();
		expect(screen.getByText("Goal met")).toBeInTheDocument();
		expect(screen.getByTitle("all done")).toBeInTheDocument();
		// A goal status with no words is shown as is.
		expect(screen.getByText("odd")).toBeInTheDocument();
		expect(screen.getAllByText("—")).toHaveLength(7);
		expect(screen.getByText("7 lines, 0 files")).toBeInTheDocument();
		expect(screen.getByText(/No variant ranks first alone/)).toBeInTheDocument();
		expect(screen.getByText("arbiter panel")).toBeInTheDocument();
		// A variant whose worktree is gone cannot be kept.
		expect(screen.getAllByRole("button", { name: "Keep this one" })[1]).toBeDisabled();
	});

	it("says why measuring again failed, and discards while it ranks", async () => {
		api.getBestOfNStatus.mockResolvedValue({ success: true, data: { state: ranked, running: [] } });
		api.rankBestOfN.mockResolvedValue({ success: false });
		api.discardBestOfN.mockResolvedValue({
			success: true,
			data: { state: { ...ranked, phase: "discarded" }, running: [] },
		});
		render(<BestOfNCard task={{ ...task, status: "human_review" }} />);

		const again = await screen.findByRole("button", { name: "Measure again" });
		await act(async () => {
			fireEvent.click(again);
		});
		expect(screen.queryByText("one variant failed to start")).not.toBeInTheDocument();

		pushed({ state: ranked, running: [], busy: "ranking", error: "hidden by the busy step" });
		expect(screen.getByText("arbiter panel (busy)")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Measure again" })).toBeDisabled();
		const discard = screen.getByRole("button", { name: "Discard all" });
		expect(discard).toBeEnabled();
		await act(async () => {
			fireEvent.click(discard);
		});
		expect(api.discardBestOfN).toHaveBeenCalledWith("001-login");
		expect(screen.getByText("Every variant was discarded.")).toBeInTheDocument();
	});

	it("keeps the dialog's count right when the ranking goes away, and refreshes nothing on a refusal", async () => {
		api.getBestOfNStatus.mockResolvedValue({ success: true, data: { state: ranked, running: [] } });
		api.adoptBestOfN.mockResolvedValue({ success: false, error: "worktree busy" });
		render(<BestOfNCard task={{ ...task, status: "human_review" }} />);

		fireEvent.click((await screen.findAllByRole("button", { name: "Keep this one" }))[0]);
		expect(await screen.findByText(/The 2 other variants/)).toBeInTheDocument();

		pushed({ state: { ...ranked, ranking: undefined }, running: [] });
		expect(screen.getByText(/The 0 other variants/)).toBeInTheDocument();

		await act(async () => {
			fireEvent.click(screen.getAllByRole("button", { name: "Keep this one" }).at(-1) as HTMLElement);
		});
		expect(api.adoptBestOfN).toHaveBeenCalledWith("001-login", "001-login-bon1");
		expect(loadTasks).not.toHaveBeenCalled();
		expect(screen.queryByText("Keep this build?")).not.toBeInTheDocument();
		expect(screen.getByText("worktree busy")).toBeInTheDocument();
	});

	it("closes the dialog when the person cancels", async () => {
		api.getBestOfNStatus.mockResolvedValue({ success: true, data: { state: ranked, running: [] } });
		render(<BestOfNCard task={{ ...task, status: "human_review" }} />);
		fireEvent.click((await screen.findAllByRole("button", { name: "Keep this one" }))[0]);
		fireEvent.click(await screen.findByRole("button", { name: "Cancel" }));
		await waitFor(() => expect(screen.queryByText("Keep this build?")).not.toBeInTheDocument());
		expect(api.adoptBestOfN).not.toHaveBeenCalled();
	});
});

describe("BestOfNCard closed run and bridge", () => {
	it("names the kept variant", async () => {
		api.getBestOfNStatus.mockResolvedValue({
			success: true,
			data: {
				state: { ...ranked, phase: "adopted", adopted: { specId: "001-login-bon2", at: "x", cleanupProblems: [] } },
				running: [],
			},
		});
		render(<BestOfNCard task={{ ...task, status: "human_review" }} />);
		expect(await screen.findByText("Kept: 001-login-bon2")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Discard all" })).not.toBeInTheDocument();
	});

	it("offers a run when the status cannot be read, and stops listening when it leaves", async () => {
		api.getBestOfNStatus.mockRejectedValueOnce(new Error("main busy"));
		// No engine on the task: the variants start from the app's default.
		const { unmount } = render(<BestOfNCard task={{ ...task, metadata: undefined }} />);
		await waitFor(() => expect(api.getBestOfNStatus).toHaveBeenCalled());
		expect(screen.getByRole("button", { name: "Set up" })).toBeInTheDocument();
		unmount();
		expect(stop).toHaveBeenCalledTimes(1);
	});

	it("ignores a status that arrives after it left, or a refused read", async () => {
		let answer: (value: unknown) => void = () => undefined;
		api.getBestOfNStatus.mockImplementationOnce(
			() =>
				new Promise((resolve) => {
					answer = resolve;
				}),
		);
		const { unmount } = render(<BestOfNCard task={task} />);
		unmount();
		await act(async () => {
			answer({ success: true, data: { state: ranked, running: [] } });
		});

		api.getBestOfNStatus.mockResolvedValueOnce({ success: false, error: "no spec" });
		render(<BestOfNCard task={task} />);
		await waitFor(() => expect(api.getBestOfNStatus).toHaveBeenCalledTimes(2));
		expect(screen.getByRole("button", { name: "Set up" })).toBeInTheDocument();
	});

	it("works without the live events, and without the bridge at all", async () => {
		const { onBestOfNEvent, getBestOfNStatus } = api;
		(api as Record<string, unknown>).onBestOfNEvent = undefined;
		const first = render(<BestOfNCard task={task} />);
		await waitFor(() => expect(api.getBestOfNStatus).toHaveBeenCalled());
		first.unmount();

		(api as Record<string, unknown>).getBestOfNStatus = undefined;
		render(<BestOfNCard task={task} />);
		expect(screen.getByRole("button", { name: "Set up" })).toBeInTheDocument();
		Object.assign(api, { onBestOfNEvent, getBestOfNStatus });
	});
});
