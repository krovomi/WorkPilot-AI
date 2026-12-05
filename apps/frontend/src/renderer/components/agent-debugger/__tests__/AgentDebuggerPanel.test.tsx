/**
 * @vitest-environment jsdom
 */
/**
 * The agent debugger: the sessions it can attach to (live ones first, the list
 * refreshed every few seconds), then the breakpoints set on a session's tool
 * calls and the frames they paused, each resumed or skipped.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { useAgentDebuggerStore } from "../../../stores/agent-debugger-store";
import { AgentDebuggerPanel } from "../AgentDebuggerPanel";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);

const actions = {
	listSessions: vi.fn(),
	attach: vi.fn(),
	detach: vi.fn(),
	addBreakpoint: vi.fn(),
	removeBreakpoint: vi.fn(),
	resume: vi.fn(),
	refresh: vi.fn(),
};

function setStore(state: Record<string, unknown>) {
	act(() => useAgentDebuggerStore.setState(state));
}

beforeEach(async () => {
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.clearAllMocks();
	for (const action of Object.values(actions)) action.mockResolvedValue(undefined);
	useAgentDebuggerStore.setState({ sessionId: null, sessions: [], breakpoints: [], frames: [], loading: false, error: null, ...actions } as never);
	await i18n.changeLanguage("en");
});

afterEach(() => {
	vi.useRealTimers();
});

describe("before attaching", () => {
	it("lists the sessions, live ones first, and refreshes them", () => {
		useAgentDebuggerStore.setState({
			sessions: [
				{ session_id: "old-run", active: false, breakpoints: 2, frames: 1 },
				{ session_id: "live-run", active: true, meta: { agent_type: "coder" } },
			],
		} as never);
		render(<AgentDebuggerPanel />);
		expect(actions.listSessions).toHaveBeenCalledTimes(1);
		const titles = screen.getAllByText(/-run$/).map((el) => el.textContent);
		expect(titles).toEqual(["live-run", "old-run"]);
		expect(screen.getByText(`coder · ${tr("agentDebugger:sessionMeta", { bp: 0, frames: 0 })}`)).toBeInTheDocument();
		expect(screen.getByText(tr("agentDebugger:sessionMeta", { bp: 2, frames: 1 }))).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(4000));
		expect(actions.listSessions).toHaveBeenCalledTimes(2);
		fireEvent.click(screen.getByRole("button", { name: tr("common:buttons.refresh") }));
		expect(actions.listSessions).toHaveBeenCalledTimes(3);
		fireEvent.click(screen.getByText("old-run"));
		expect(actions.attach).toHaveBeenCalledWith("old-run");
	});

	it("cannot attach while it is busy, and says what failed", () => {
		useAgentDebuggerStore.setState({ sessions: [{ session_id: "run" }], loading: true, error: "runner crashed" } as never);
		render(<AgentDebuggerPanel />);
		fireEvent.click(screen.getByText("run"));
		expect(actions.attach).not.toHaveBeenCalled();
		expect(screen.getByRole("alert")).toHaveTextContent("runner crashed");
	});

	it("says there is no session yet, and attaches to the one it is given", () => {
		render(<AgentDebuggerPanel sessionId="given" />);
		expect(screen.getByText(tr("agentDebugger:noSessions"))).toBeInTheDocument();
		expect(actions.attach).toHaveBeenCalledWith("given");
	});
});

describe("attached to a session", () => {
	beforeEach(() => {
		useAgentDebuggerStore.setState({ sessionId: "run-1" } as never);
	});

	it("refreshes it, and detaches", () => {
		render(<AgentDebuggerPanel sessionId="other" />);
		expect(actions.attach).not.toHaveBeenCalled();
		expect(screen.getByText("run-1")).toBeInTheDocument();
		expect(screen.getByText(tr("agentDebugger:noBreakpoints"))).toBeInTheDocument();
		expect(screen.getByText(tr("agentDebugger:noFrames"))).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(2000));
		expect(actions.refresh).toHaveBeenCalledTimes(1);
		fireEvent.click(screen.getByRole("button", { name: tr("common:buttons.refresh") }));
		expect(actions.refresh).toHaveBeenCalledTimes(2);
		fireEvent.click(screen.getByRole("button", { name: tr("agentDebugger:detach") }));
		expect(actions.detach).toHaveBeenCalled();
		expect(actions.listSessions).not.toHaveBeenCalled();
	});

	it("adds a path breakpoint, then a command one for Bash, and empties the form", async () => {
		render(<AgentDebuggerPanel />);
		const add = screen.getByRole("button", { name: tr("common:buttons.add") });
		expect(add).toBeDisabled();
		fireEvent.change(screen.getByLabelText(tr("agentDebugger:ruleId")), { target: { value: " writes " } });
		fireEvent.click(screen.getByRole("button", { name: "Write" }));
		fireEvent.change(screen.getByLabelText(tr("agentDebugger:pathPattern")), { target: { value: " src/** " } });
		await act(async () => fireEvent.click(add));
		expect(actions.addBreakpoint).toHaveBeenCalledWith({ id: "writes", tool: "Write", path_pattern: "src/**", command_pattern: undefined, enabled: true });
		expect(screen.getByLabelText(tr("agentDebugger:ruleId"))).toHaveValue("");

		fireEvent.change(screen.getByLabelText(tr("agentDebugger:ruleId")), { target: { value: "rm" } });
		fireEvent.click(screen.getByRole("button", { name: "Bash" }));
		fireEvent.change(screen.getByLabelText(tr("agentDebugger:commandPattern")), { target: { value: "rm -rf" } });
		await act(async () => fireEvent.click(add));
		expect(actions.addBreakpoint).toHaveBeenLastCalledWith({ id: "rm", tool: "Bash", path_pattern: undefined, command_pattern: "rm -rf", enabled: true });

		fireEvent.change(screen.getByLabelText(tr("agentDebugger:ruleId")), { target: { value: "any" } });
		fireEvent.click(screen.getByRole("button", { name: tr("agentDebugger:anyTool") }));
		await act(async () => fireEvent.click(add));
		expect(actions.addBreakpoint).toHaveBeenLastCalledWith({ id: "any", tool: "*", path_pattern: undefined, command_pattern: undefined, enabled: true });
	});

	it("adds nothing for a rule id of spaces", async () => {
		render(<AgentDebuggerPanel />);
		fireEvent.change(screen.getByLabelText(tr("agentDebugger:ruleId")), { target: { value: "   " } });
		expect(screen.getByRole("button", { name: tr("common:buttons.add") })).toBeDisabled();
	});

	it("lists the breakpoints and removes one", () => {
		render(<AgentDebuggerPanel />);
		setStore({
			breakpoints: [
				{ id: "writes", tool: "Write", path_pattern: "src/**", enabled: true },
				{ id: "rm", tool: "Bash", command_pattern: "rm -rf", enabled: true },
				{ id: "all", tool: "*", enabled: true },
			],
		});
		expect(screen.getByText(`${tr("agentDebugger:pathPattern")}: src/**`)).toBeInTheDocument();
		expect(screen.getByText(`${tr("agentDebugger:commandPattern")}: rm -rf`)).toBeInTheDocument();
		fireEvent.click(screen.getAllByRole("button", { name: tr("agentDebugger:remove") })[1]);
		expect(actions.removeBreakpoint).toHaveBeenCalledWith("rm");
	});

	it("resumes or skips a paused frame", () => {
		render(<AgentDebuggerPanel />);
		setStore({ frames: [{ frame_id: "f1", tool_name: "Edit", breakpoint_id: "writes", tool_input: { file: "a.ts" } }] });
		expect(screen.getByText(/"file": "a.ts"/)).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("agentDebugger:continue") }));
		expect(actions.resume).toHaveBeenCalledWith("f1", "continue");
		fireEvent.click(screen.getByRole("button", { name: tr("agentDebugger:skip") }));
		expect(actions.resume).toHaveBeenLastCalledWith("f1", "skip", { reason: "skipped" });
	});
});
