/**
 * @vitest-environment jsdom
 */
/**
 * Agent Replay: the list of recorded sessions (search, open, delete, pick two
 * to compare), then the replay of one session: its playback controls, the
 * steps it can be filtered to, and each view of the step played (details,
 * diff, file heatmap, tokens, breakpoints, comparison).
 *
 * The store is the real one with its actions replaced by doubles; the sharing,
 * summary, usage and time-travel parts have their own tests.
 */
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import {
	type ABComparison,
	type ReplaySessionFull,
	type ReplaySessionSummary,
	type ReplayStep,
	useAgentReplayStore,
} from "../../../stores/agent-replay-store";
import { AgentReplayDashboard } from "../AgentReplayDashboard";

vi.mock("../ReplaySharing", () => ({
	ReplayBookmarks: () => null,
	ReplayImportButton: () => null,
	ReplayShareButton: () => null,
	ReplayShareNotice: () => null,
}));
vi.mock("../ReplayComparisonVideo", () => ({
	ReplayComparisonVideo: ({ sessionAId, sessionBId }: { sessionAId: string; sessionBId: string }) => (
		<p>{`video ${sessionAId} ${sessionBId}`}</p>
	),
}));
vi.mock("../ReplayStepsSummary", () => ({ ReplayStepsSummary: () => null }));
vi.mock("../ReplayTeamShare", () => ({ ReplayOpenLinkButton: () => null }));
vi.mock("../ReplayUsageMetrics", () => ({ ReplayUsageMetrics: () => null }));
vi.mock("../TimeTravelPanel", () => ({
	TimeTravelPanel: ({ sessionId }: { sessionId: string }) => <p>{`time travel ${sessionId}`}</p>,
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

const actions = {
	fetchSessions: vi.fn(),
	loadSession: vi.fn(),
	deleteSession: vi.fn(),
	closeSession: vi.fn(),
	play: vi.fn(),
	pause: vi.fn(),
	stop: vi.fn(),
	stepForward: vi.fn(),
	stepBackward: vi.fn(),
	goToStep: vi.fn(),
	setPlaybackSpeed: vi.fn(),
	setActiveTab: vi.fn(),
	fetchHeatmap: vi.fn(),
	compareSessionsAction: vi.fn(),
	clearComparison: vi.fn(),
	addBreakpoint: vi.fn(),
	removeBreakpoint: vi.fn(),
};

function summary(id: string, extra: Partial<ReplaySessionSummary> = {}): ReplaySessionSummary {
	return {
		session_id: id,
		agent_name: `Agent ${id}`,
		agent_role: "coder",
		provider: "anthropic",
		model_label: "opus",
		task_description: `Task ${id}`,
		start_time: 1_700_000_000,
		end_time: null,
		duration_seconds: 75,
		step_count: 3,
		total_tokens: 1_500,
		total_cost_usd: 0.25,
		total_tool_calls: 4,
		total_file_changes: 2,
		status: "completed",
		tags: [],
		...extra,
	};
}

function step(index: number, extra: Partial<ReplayStep> = {}): ReplayStep {
	return {
		id: `s${index}`,
		step_index: index,
		step_type: "agent_thinking",
		timestamp: 0,
		duration_ms: 0,
		label: `Step label ${index}`,
		description: "",
		reasoning: "",
		tool_name: null,
		tool_input: null,
		tool_output: null,
		file_diffs: [],
		input_tokens: 0,
		output_tokens: 0,
		cumulative_tokens: 0,
		cost_usd: 0,
		cumulative_cost_usd: 0,
		decision_node_id: null,
		parent_step_id: null,
		children_step_ids: [],
		options_considered: [],
		chosen_option: null,
		is_breakpoint: false,
		breakpoint_id: null,
		...extra,
	};
}

const steps = [
	step(0, {
		step_type: "tool_call",
		label: "Read config",
		description: "Reads the app config",
		duration_ms: 250,
		input_tokens: 1_200,
		output_tokens: 300,
		tool_name: "read_file",
		tool_input: { path: "app.json" },
		tool_output: "file body",
		reasoning: "Need the port",
		options_considered: ["port 80", "port 8080"],
		chosen_option: "port 8080",
		is_breakpoint: true,
		file_diffs: [
			{ file_path: "src/a.ts", operation: "create", before_content: null, after_content: "x", diff_lines: ["+added", "-removed", " same"], line_count_before: 0, line_count_after: 1 },
			{ file_path: "src/b.ts", operation: "delete", before_content: "y", after_content: null, diff_lines: null, line_count_before: 4, line_count_after: 0 },
			{ file_path: "src/c.ts", operation: "update", before_content: "y", after_content: "z", diff_lines: [], line_count_before: 4, line_count_after: 5 },
		],
	}),
	step(1, { step_type: "mystery", label: "Write tests", description: "Write tests", duration_ms: 90_000 }),
	step(2, { step_type: "error", label: "Crash", description: "stack trace" }),
];

function fullSession(extra: Partial<ReplaySessionFull> = {}): ReplaySessionFull {
	return {
		...summary("abcdef1234", { duration_seconds: 2 }),
		agent_id: null,
		model: "opus",
		project_path: "/repo",
		steps,
		breakpoints: [],
		files_touched: [],
		file_heatmap: { "very/deep/path/src/a.ts": 4, "b.ts": 1 },
		tool_usage_stats: { read_file: 3 },
		token_timeline: [
			{ step_index: 0, timestamp: 0, input_tokens: 1_200, output_tokens: 300, cumulative: 1_500, cost_usd: 0, cumulative_cost_usd: 0 },
			{ step_index: 1, timestamp: 0, input_tokens: 0, output_tokens: 0, cumulative: 1_500, cost_usd: 0, cumulative_cost_usd: 0 },
		],
		...extra,
	};
}

const comparison: ABComparison = {
	id: "cmp",
	session_a_id: "a1",
	session_b_id: "b2",
	created_at: 0,
	token_diff: -2_000_000,
	cost_diff: 0.5,
	duration_diff: -90,
	step_count_diff: 2,
	tool_calls_diff: -1,
	file_changes_diff: 0,
	common_files: ["1.ts", "2.ts", "3.ts", "4.ts", "dir/5.ts", "6.ts", "7.ts"],
	unique_files_a: ["dir/only-a.ts"],
	unique_files_b: ["dir/only-b.ts"],
	common_tools: [],
	unique_tools_a: [],
	unique_tools_b: [],
};

function setStore(state: Partial<ReturnType<typeof useAgentReplayStore.getState>>) {
	act(() => useAgentReplayStore.setState(state));
}

beforeEach(async () => {
	vi.clearAllMocks();
	useAgentReplayStore.setState({
		sessions: [],
		sessionsLoading: false,
		activeSession: null,
		activeSessionLoading: false,
		currentStepIndex: 0,
		isPlaying: false,
		playbackSpeed: 1,
		activeTab: "timeline",
		breakpoints: [],
		comparison: null,
		comparisonSessionA: null,
		comparisonSessionB: null,
		error: null,
		...actions,
	});
	await i18n.changeLanguage("en");
});

describe("the session list", () => {
	it("lists the sessions, finds one and opens it", () => {
		useAgentReplayStore.setState({
			sessions: [
				summary("a1"),
				summary("b2", { agent_name: "", agent_role: "", model_label: "", task_description: "", status: "failed", total_tokens: 2_500_000 }),
			],
		});
		render(<AgentReplayDashboard />);
		expect(actions.fetchSessions).toHaveBeenCalled();
		expect(screen.getByText("Agent a1")).toBeInTheDocument();
		expect(screen.getByText(tr("replay:defaultAgentName"))).toBeInTheDocument();
		expect(screen.getByText(tr("replay:noDescription"))).toBeInTheDocument();
		expect(screen.getByText(tr("replay:tokensCount", { value: "2.5M" }))).toBeInTheDocument();
		expect(screen.getByText(tr("replay:tokensCount", { value: "1.5K" }))).toBeInTheDocument();

		const search = screen.getByLabelText(tr("replay:searchSessions"));
		fireEvent.change(search, { target: { value: "TASK A1" } });
		expect(screen.queryByText(tr("replay:defaultAgentName"))).toBeNull();
		fireEvent.change(search, { target: { value: "opus" } });
		expect(screen.getByText("Agent a1")).toBeInTheDocument();
		fireEvent.change(search, { target: { value: "nothing like it" } });
		expect(screen.getByText(tr("replay:noSessionsRecorded"))).toBeInTheDocument();
		fireEvent.change(search, { target: { value: "" } });

		fireEvent.click(screen.getByText("Agent a1"));
		expect(actions.loadSession).toHaveBeenCalledWith("a1");
		fireEvent.click(screen.getAllByRole("button", { name: tr("common:buttons.delete") })[1]);
		expect(actions.deleteSession).toHaveBeenCalledWith("b2");
	});

	it("compares the session picked first with the one picked next, or cancels", () => {
		useAgentReplayStore.setState({ sessions: [summary("a1aaaaaaaa"), summary("b2")] });
		render(<AgentReplayDashboard />);
		const compare = screen.getAllByRole("button", { name: tr("replay:abCompareTitle") });
		fireEvent.click(compare[0]);
		expect(screen.getByText("a1aaaaaa")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("common:buttons.cancel") }));
		expect(screen.queryByText("a1aaaaaa")).toBeNull();

		fireEvent.click(compare[0]);
		fireEvent.click(screen.getByText("Agent b2"));
		expect(actions.compareSessionsAction).toHaveBeenCalledWith("a1aaaaaaaa", "b2");
		expect(actions.loadSession).not.toHaveBeenCalled();
		expect(screen.queryByText("a1aaaaaa")).toBeNull();
	});

	it("says it is loading, and says why it failed", () => {
		useAgentReplayStore.setState({ sessionsLoading: true, error: "backend down" });
		render(<AgentReplayDashboard />);
		expect(screen.getByText(tr("replay:loadingSessions"))).toBeInTheDocument();
		expect(screen.getByRole("alert")).toHaveTextContent("backend down");
	});

	it("shows the comparison of two sessions and closes it", () => {
		useAgentReplayStore.setState({ comparison, comparisonSessionA: summary("a1"), comparisonSessionB: summary("b2") });
		render(<AgentReplayDashboard />);
		expect(screen.getByText("video a1 b2")).toBeInTheDocument();
		// Differences read by their size, whatever their sign.
		expect(screen.getByText("-2.0M")).toBeInTheDocument();
		expect(screen.getByText("+$0.5000")).toBeInTheDocument();
		expect(screen.getByText("-1.5m")).toBeInTheDocument();
		expect(screen.getByText("+2")).toBeInTheDocument();
		expect(screen.getByText("5.ts")).toBeInTheDocument();
		expect(screen.queryByText("6.ts")).toBeNull();
		expect(screen.getByText(tr("replay:more", { count: 2 }))).toBeInTheDocument();
		expect(screen.getByText("only-a.ts")).toBeInTheDocument();
		expect(screen.getByText("only-b.ts")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("replay:controls.closeComparison") }));
		expect(actions.clearComparison).toHaveBeenCalled();
	});

	it("opens the session it is given", () => {
		render(<AgentReplayDashboard sessionId="given" />);
		expect(actions.loadSession).toHaveBeenCalledWith("given");
	});
});

describe("a session's replay", () => {
	it("says the session is loading", () => {
		useAgentReplayStore.setState({ activeSessionLoading: true });
		render(<AgentReplayDashboard />);
		expect(screen.getByText(tr("replay:loadingSession"))).toBeInTheDocument();
	});

	it("drives the playback from its controls", () => {
		useAgentReplayStore.setState({ activeSession: fullSession(), error: "lost a step" });
		render(<AgentReplayDashboard />);
		expect(actions.fetchHeatmap).toHaveBeenCalledWith("abcdef1234");
		expect(screen.getByRole("alert")).toHaveTextContent("lost a step");
		expect(screen.getByText("1/3")).toBeInTheDocument();
		expect(screen.getByRole("button", { name: tr("replay:controls.stepBackward") })).toBeDisabled();

		fireEvent.click(screen.getByRole("button", { name: tr("replay:controls.play") }));
		expect(actions.play).toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: tr("replay:controls.stepForward") }));
		expect(actions.stepForward).toHaveBeenCalled();
		fireEvent.click(screen.getByRole("button", { name: tr("replay:controls.restart") }));
		expect(actions.stop).toHaveBeenCalled();
		fireEvent.change(screen.getByLabelText(tr("replay:controls.position")), { target: { value: "2" } });
		expect(actions.goToStep).toHaveBeenCalledWith(2);

		setStore({ isPlaying: true, currentStepIndex: 2 });
		fireEvent.click(screen.getByRole("button", { name: tr("replay:controls.pause") }));
		expect(actions.pause).toHaveBeenCalled();
		expect(screen.getByRole("button", { name: tr("replay:controls.stepForward") })).toBeDisabled();
		fireEvent.click(screen.getByRole("button", { name: tr("replay:controls.stepBackward") }));
		expect(actions.stepBackward).toHaveBeenCalled();

		const full = screen.getByRole("button", { name: tr("replay:controls.enterFullscreen") });
		fireEvent.click(full);
		expect(screen.getByTestId("agent-replay-view").className).toContain("fixed inset-0");
		fireEvent.click(screen.getByRole("button", { name: tr("replay:controls.exitFullscreen") }));
		expect(screen.getByTestId("agent-replay-view").className).not.toContain("fixed inset-0");

		fireEvent.click(screen.getByRole("button", { name: tr("replay:back") }));
		expect(actions.closeSession).toHaveBeenCalled();
	});

	it("lists its steps, filters them and goes to the one clicked", () => {
		useAgentReplayStore.setState({ activeSession: fullSession({ model_label: "", task_description: "" }) });
		render(<AgentReplayDashboard />);
		expect(screen.getByText(tr("replay:untitled"))).toBeInTheDocument();
		expect(screen.getByText("1.5m")).toBeInTheDocument();
		// A step whose description only repeats its label shows it once.
		expect(screen.getAllByText("Write tests")).toHaveLength(1);
		expect(screen.getByRole("button", { name: /Read config/ })).toHaveAttribute("aria-current", "step");

		const filter = screen.getByPlaceholderText(tr("replay:filterSteps"));
		fireEvent.change(filter, { target: { value: "STACK" } });
		expect(screen.queryByRole("button", { name: /Read config/ })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: /Crash/ }));
		expect(actions.goToStep).toHaveBeenCalledWith(2);
	});

	it("keeps the steps of one type, and changes the playback speed", async () => {
		// Radix Select captures the pointer, which jsdom does not implement.
		Object.assign(HTMLElement.prototype, { hasPointerCapture: () => false, releasePointerCapture: () => undefined });
		const user = userEvent.setup();
		useAgentReplayStore.setState({ activeSession: fullSession() });
		render(<AgentReplayDashboard />);
		await user.click(screen.getByRole("combobox", { name: tr("replay:type") }));
		await user.click(screen.getByRole("option", { name: tr("replay:toolCall") }));
		expect(screen.getByRole("button", { name: /Read config/ })).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: /Crash/ })).toBeNull();

		await user.click(screen.getByRole("combobox", { name: tr("replay:controls.speed") }));
		await user.click(screen.getByRole("option", { name: "2x" }));
		expect(actions.setPlaybackSpeed).toHaveBeenCalledWith(2);
	});

	it("details the step played", () => {
		useAgentReplayStore.setState({ activeSession: fullSession() });
		render(<AgentReplayDashboard />);
		expect(screen.getByText("read_file")).toBeInTheDocument();
		expect(screen.getByText("Need the port")).toBeInTheDocument();
		expect(screen.getByText(/"path": "app.json"/)).toBeInTheDocument();
		expect(screen.getByText("file body")).toBeInTheDocument();
		expect(screen.getByText("port 80")).toBeInTheDocument();
		expect(screen.getAllByText("port 8080")).toHaveLength(2);
		expect(screen.getAllByText("250ms")).toHaveLength(2);

		setStore({ currentStepIndex: 9 });
		expect(screen.getByText(tr("replay:stepDetail.selectStep"))).toBeInTheDocument();
	});

	it("shows the diff of the step played", () => {
		useAgentReplayStore.setState({ activeSession: fullSession(), activeTab: "diff" });
		render(<AgentReplayDashboard />);
		expect(screen.getByText("+added")).toHaveClass("text-success");
		expect(screen.getByText("-removed")).toHaveClass("text-destructive");
		expect(screen.getByText("src/b.ts")).toBeInTheDocument();
		expect(screen.getAllByText(new RegExp(tr("replay:heatmapLines")))).toHaveLength(2);

		setStore({ currentStepIndex: 1 });
		expect(screen.getByText(tr("replay:noFileChangesAtStep"))).toBeInTheDocument();
	});

	it("shows the files touched most and the tools used", () => {
		useAgentReplayStore.setState({ activeSession: fullSession(), activeTab: "heatmap" });
		render(<AgentReplayDashboard />);
		expect(screen.getByText("path/src/a.ts")).toHaveAttribute("title", "very/deep/path/src/a.ts");
		expect(screen.getByText("3x")).toBeInTheDocument();

		setStore({ activeSession: fullSession({ file_heatmap: {} }) });
		expect(screen.getByText(tr("replay:noFileChanges"))).toBeInTheDocument();
	});

	it("charts the tokens of each step and marks the one played", () => {
		useAgentReplayStore.setState({ activeSession: fullSession(), activeTab: "tokens" });
		render(<AgentReplayDashboard />);
		const bar = screen.getByTitle(tr("replay:controls.stepTokens", { index: 0, tokens: "1.5K" }));
		expect(bar.firstElementChild).toHaveClass("bg-primary");
		expect(screen.getByTitle(tr("replay:controls.stepTokens", { index: 1, tokens: "0" }))).toBeInTheDocument();

		setStore({ activeSession: fullSession({ token_timeline: [] }) });
		expect(screen.getByText(tr("replay:noTokenData"))).toBeInTheDocument();
	});

	it("adds and removes breakpoints", () => {
		useAgentReplayStore.setState({ activeSession: fullSession(), activeTab: "debug" });
		render(<AgentReplayDashboard />);
		expect(screen.getByText(tr("replay:noBreakpoints"))).toBeInTheDocument();
		fireEvent.change(screen.getByPlaceholderText(tr("replay:breakpointConditionPlaceholder")), { target: { value: "write_file" } });
		fireEvent.click(screen.getByRole("button", { name: tr("replay:add") }));
		expect(actions.addBreakpoint).toHaveBeenCalledWith("abcdef1234", "tool_call", "write_file", "");

		setStore({
			breakpoints: [
				{ id: "bp1", breakpoint_type: "error", condition: "", description: "", enabled: true, hit_count: 2 },
				{ id: "bp2", breakpoint_type: "decision", condition: "x", description: "", enabled: true, hit_count: 0 },
			],
		});
		expect(screen.getByText(tr("replay:anyCondition"))).toBeInTheDocument();
		expect(screen.getByText(tr("replay:hitCount", { count: 2 }))).toBeInTheDocument();
		fireEvent.click(screen.getAllByRole("button", { name: tr("replay:controls.removeBreakpoint") })[1]);
		expect(actions.removeBreakpoint).toHaveBeenCalledWith("abcdef1234", "bp2");
	});

	it("compares from the replay, or sends back to the list to pick two sessions", () => {
		useAgentReplayStore.setState({ activeSession: fullSession(), activeTab: "compare" });
		render(<AgentReplayDashboard />);
		fireEvent.click(screen.getByRole("button", { name: tr("replay:goToSessionList") }));
		expect(actions.closeSession).toHaveBeenCalled();

		setStore({ comparison, comparisonSessionA: summary("a1"), comparisonSessionB: summary("b2") });
		expect(screen.getByText(tr("replay:abComparison"))).toBeInTheDocument();
	});

	it("travels in time and switches views from the tabs", () => {
		useAgentReplayStore.setState({ activeSession: fullSession(), activeTab: "timeTravel" });
		render(<AgentReplayDashboard />);
		expect(screen.getByText("time travel abcdef1234")).toBeInTheDocument();
		const tabs = screen.getByRole("tablist", { name: tr("replay:viewerTabs") });
		fireEvent.click(within(tabs).getByRole("tab", { name: tr("replay:heatmap") }));
		expect(actions.setActiveTab).toHaveBeenCalledWith("heatmap");
	});
});
