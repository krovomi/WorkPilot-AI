/**
 * @vitest-environment jsdom
 */
/**
 * Time Travel, the tab of a replay that goes back to a step: the checkpoints
 * it can fork from (a manual one can be deleted), the fork form and what it
 * sends, the forks made, and the decisions scored, critical ones first.
 *
 * The store is the real one with its actions replaced by doubles.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { Checkpoint, DecisionScore, ForkSession } from "../../../../shared/types/time-travel";
import { useTimeTravelStore } from "../../../stores/time-travel-store";
import { TimeTravelPanel } from "../TimeTravelPanel";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

const actions = {
	generateCheckpoints: vi.fn(),
	fetchCheckpoints: vi.fn(),
	deleteCheckpoint: vi.fn(),
	selectCheckpoint: vi.fn(),
	forkSession: vi.fn(),
	fetchForks: vi.fn(),
	deleteFork: vi.fn(),
	openForkForm: vi.fn(),
	closeForkForm: vi.fn(),
	scoreDecisions: vi.fn(),
	fetchDecisionScores: vi.fn(),
	fetchDecisionHeatmap: vi.fn(),
};

function checkpoint(id: string, extra: Partial<Checkpoint> = {}): Checkpoint {
	return {
		id,
		session_id: "s1",
		step_index: 3,
		step_id: "st3",
		checkpoint_type: "auto_decision",
		label: `Checkpoint ${id}`,
		description: "",
		created_at: 0,
		conversation_history: [],
		file_snapshots: {},
		tokens_at_checkpoint: 0,
		cost_at_checkpoint: 0,
		...extra,
	};
}

function fork(id: string, extra: Partial<ForkSession> = {}): ForkSession {
	return {
		fork_id: id,
		original_session_id: "s1",
		checkpoint_id: "c1",
		fork_request: { fork_model: "", modified_prompt: "" } as ForkSession["fork_request"],
		forked_session_id: `f-${id}`,
		created_at: 0,
		status: "running",
		...extra,
	};
}

function score(index: number, extra: Partial<DecisionScore> = {}): DecisionScore {
	return { step_id: `d${index}`, step_index: index, confidence_score: 0.5, impact_score: 0.5, factors: [], is_critical: false, ...extra };
}

function setStore(state: Partial<ReturnType<typeof useTimeTravelStore.getState>>) {
	act(() => useTimeTravelStore.setState(state));
}

beforeEach(async () => {
	vi.clearAllMocks();
	actions.forkSession.mockResolvedValue(undefined);
	useTimeTravelStore.setState({
		checkpoints: [],
		checkpointsLoading: false,
		selectedCheckpoint: null,
		forks: [],
		forksLoading: false,
		decisionScores: [],
		decisionScoresLoading: false,
		decisionHeatmap: null,
		forkFormVisible: false,
		forkFormCheckpointId: null,
		error: null,
		...actions,
	});
	await i18n.changeLanguage("en");
});

describe("checkpoints", () => {
	it("loads the session's checkpoints, forks and scores, and says there are none", () => {
		render(<TimeTravelPanel sessionId="s1" />);
		for (const fetch of [actions.fetchCheckpoints, actions.fetchForks, actions.fetchDecisionScores, actions.fetchDecisionHeatmap]) {
			expect(fetch).toHaveBeenCalledWith("s1");
		}
		expect(screen.getByText(tr("replay:timeTravelPanel.noCheckpoints"))).toBeInTheDocument();
		expect(screen.getByText(tr("replay:timeTravelPanel.noForks"))).toBeInTheDocument();
		expect(screen.getByText(tr("replay:timeTravelPanel.noDecisions"))).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("replay:timeTravelPanel.generateCheckpoints") }));
		expect(actions.generateCheckpoints).toHaveBeenCalledWith("s1");
	});

	it("loads nothing without a session", () => {
		render(<TimeTravelPanel sessionId="" />);
		expect(actions.fetchCheckpoints).not.toHaveBeenCalled();
	});

	it("selects a checkpoint to show what it holds, and unselects it", () => {
		const picked = checkpoint("c1", {
			description: "Before the refactor",
			tokens_at_checkpoint: 1,
			cost_at_checkpoint: 0.0123,
			file_snapshots: { "a.ts": "", "b.ts": "" },
		});
		useTimeTravelStore.setState({ checkpoints: [picked, checkpoint("c2", { checkpoint_type: "manual" })] });
		render(<TimeTravelPanel sessionId="s1" />);
		expect(screen.getByText("Before the refactor")).toBeInTheDocument();
		expect(screen.getByText(tr("replay:timeTravelPanel.checkpointType.manual"))).toBeInTheDocument();
		fireEvent.click(screen.getByText("Checkpoint c1"));
		expect(actions.selectCheckpoint).toHaveBeenCalledWith(picked);

		setStore({ selectedCheckpoint: picked });
		expect(screen.getByText(tr("replay:timeTravelPanel.tokensAtCheckpoint", { count: 1 }))).toBeInTheDocument();
		expect(screen.getByText("$0.0123")).toBeInTheDocument();
		expect(screen.getByText(tr("replay:timeTravelPanel.filesCaptured", { count: 2 }))).toBeInTheDocument();
		fireEvent.click(screen.getByText("Checkpoint c1"));
		expect(actions.selectCheckpoint).toHaveBeenLastCalledWith(null);
	});

	it("deletes only a manual checkpoint, and forks from any", () => {
		useTimeTravelStore.setState({ checkpoints: [checkpoint("c1"), checkpoint("c2", { checkpoint_type: "manual" })] });
		render(<TimeTravelPanel sessionId="s1" />);
		const remove = screen.getAllByRole("button", { name: tr("replay:deleteCheckpoint") });
		expect(remove).toHaveLength(1);
		fireEvent.click(remove[0]);
		expect(actions.deleteCheckpoint).toHaveBeenCalledWith("s1", "c2");
		fireEvent.click(screen.getAllByRole("button", { name: tr("replay:timeTravelPanel.fork") })[0]);
		expect(actions.openForkForm).toHaveBeenCalledWith("c1");
	});

	it("disables the buttons while it generates or scores, and says what failed", () => {
		useTimeTravelStore.setState({ checkpointsLoading: true, decisionScoresLoading: true, forksLoading: true, error: "backend down" });
		render(<TimeTravelPanel sessionId="s1" />);
		expect(screen.getByRole("button", { name: tr("replay:timeTravelPanel.generateCheckpoints") })).toBeDisabled();
		expect(screen.getByRole("button", { name: tr("replay:timeTravelPanel.scoreDecisions") })).toBeDisabled();
		expect(screen.queryByText(tr("replay:timeTravelPanel.noForks"))).toBeNull();
		expect(screen.getByRole("alert")).toHaveTextContent("backend down");
	});
});

describe("forks", () => {
	it("sends the fork form trimmed, then empties it", async () => {
		useTimeTravelStore.setState({ forkFormVisible: true, forkFormCheckpointId: "c1" });
		render(<TimeTravelPanel sessionId="s1" />);
		const fields = [
			[tr("replay:timeTravelPanel.modifiedPrompt"), " Use the cache "],
			[tr("replay:timeTravelPanel.additionalInstructions"), " no new deps "],
			[tr("replay:timeTravelPanel.provider"), " openai "],
			[tr("replay:timeTravelPanel.model"), " gpt "],
		] as const;
		for (const [label, value] of fields) fireEvent.change(screen.getByLabelText(label), { target: { value } });
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: tr("replay:timeTravelPanel.createFork") }));
		});
		expect(actions.forkSession).toHaveBeenCalledWith("s1", "c1", {
			modifiedPrompt: "Use the cache",
			additionalInstructions: "no new deps",
			forkProvider: "openai",
			forkModel: "gpt",
		});
		for (const [label] of fields) expect(screen.getByLabelText(label)).toHaveValue("");
		fireEvent.click(screen.getByRole("button", { name: tr("replay:timeTravelPanel.cancel") }));
		expect(actions.closeForkForm).toHaveBeenCalled();
	});

	it("forks nothing without a checkpoint", async () => {
		useTimeTravelStore.setState({ forkFormVisible: true, forkFormCheckpointId: null });
		render(<TimeTravelPanel sessionId="s1" />);
		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: tr("replay:timeTravelPanel.createFork") }));
		});
		expect(actions.forkSession).not.toHaveBeenCalled();
	});

	it("lists the forks made and deletes one", () => {
		useTimeTravelStore.setState({
			forks: [
				fork("f1", { status: "completed", fork_request: { fork_model: "gpt", modified_prompt: "Use the cache" } as ForkSession["fork_request"] }),
				fork("f2"),
			],
		});
		render(<TimeTravelPanel sessionId="s1" />);
		expect(screen.getByText("gpt")).toBeInTheDocument();
		expect(screen.getByText("Use the cache")).toBeInTheDocument();
		expect(screen.getByText(tr("replay:timeTravelPanel.defaultModel"))).toBeInTheDocument();
		expect(screen.getByText(tr("replay:timeTravelPanel.forkStatus.running"))).toBeInTheDocument();
		fireEvent.click(screen.getAllByRole("button", { name: tr("replay:deleteFork") })[1]);
		expect(actions.deleteFork).toHaveBeenCalledWith("f2");
	});
});

describe("decision scores", () => {
	it("puts critical decisions first, then the ones with more impact", () => {
		useTimeTravelStore.setState({
			decisionScores: [
				score(1, { impact_score: 0.2 }),
				score(2, { impact_score: 0.9 }),
				score(3, { is_critical: true, impact_score: 0.1, confidence_score: 0.25, factors: ["reverts", "touches auth"] }),
				score(4, { impact_score: 0.6 }),
			],
			decisionHeatmap: {
				session_id: "s1",
				decision_count: 4,
				critical_decisions: 1,
				avg_confidence: 0.456,
				avg_impact: 0.45,
				file_impact: [{ file_path: "src/auth.ts", impact_score: 0.8, intensity: 1 }],
				scores: [],
			},
		});
		render(<TimeTravelPanel sessionId="s1" />);
		const order = screen.getAllByText(/^#\d$/).map((el) => el.textContent);
		expect(order).toEqual(["#3", "#2", "#4", "#1"]);
		expect(screen.getAllByText(tr("replay:timeTravelPanel.critical")).length).toBeGreaterThan(0);
		expect(screen.getByText(new RegExp(`${tr("replay:timeTravelPanel.confidence")}\\s+25%`))).toBeInTheDocument();
		expect(screen.getByText("reverts · touches auth")).toBeInTheDocument();
		expect(screen.getByText("46%")).toBeInTheDocument();
		expect(screen.getByText("src/auth.ts")).toBeInTheDocument();
		expect(screen.getByText("80%")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("replay:timeTravelPanel.scoreDecisions") }));
		expect(actions.scoreDecisions).toHaveBeenCalledWith("s1");
	});

	it("shows no file impact when the heatmap has none", () => {
		useTimeTravelStore.setState({
			decisionHeatmap: { session_id: "s1", decision_count: 0, critical_decisions: 0, avg_confidence: 0, avg_impact: 0, file_impact: [], scores: [] },
		});
		render(<TimeTravelPanel sessionId="s1" />);
		expect(screen.queryByText(tr("replay:timeTravelPanel.fileImpact"))).toBeNull();
	});
});
