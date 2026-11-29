/**
 * @vitest-environment jsdom
 *
 * A Claude profile switch recreates every terminal with the new profile's
 * environment: same folder, title, worktree and task; a migrated Claude
 * session is offered for resume; a terminal that is gone, already being
 * recreated, or whose new PTY fails is left as the store says.
 */
import { renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const terminals = vi.hoisted(() => {
	const store = {
		list: new Map<string, Record<string, unknown>>(),
		getTerminal: vi.fn((id: string) => store.list.get(id)),
		removeTerminal: vi.fn((id: string) => store.list.delete(id)),
		addTerminal: vi.fn((cwd: string, projectPath: string) => {
			const terminal = { id: `new-${cwd}`, cwd, projectPath };
			store.list.set(terminal.id, terminal);
			return terminal;
		}),
		updateTerminal: vi.fn(),
		setClaudeSessionId: vi.fn(),
		setPendingClaudeResume: vi.fn(),
	};
	return store;
});
vi.mock("../../stores/terminal-store", () => ({ useTerminalStore: { getState: () => terminals } }));
vi.mock("../../lib/terminal-buffer-manager", () => ({ terminalBufferManager: { clear: vi.fn() } }));

import { useTerminalProfileChange } from "../useTerminalProfileChange";

type ProfileEvent = { previousProfileId: string; newProfileId: string; terminals: Array<{ id: string; sessionId?: string; sessionMigrated?: boolean }> };
let emit: (event: ProfileEvent) => Promise<void>;
let api: Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
	terminals.list.clear();
	for (const fn of Object.values(terminals)) if (typeof fn === "function" && "mockClear" in fn) fn.mockClear();
	api = {
		destroyTerminal: vi.fn().mockResolvedValue(undefined),
		createTerminal: vi.fn().mockResolvedValue({ success: true }),
		setTerminalWorktreeConfig: vi.fn(),
		sendTerminalInput: vi.fn(),
		onTerminalProfileChanged: vi.fn((cb) => {
			emit = cb;
			return () => undefined;
		}),
	};
	(window as unknown as { electronAPI: typeof api }).electronAPI = api;
});

afterEach(() => vi.restoreAllMocks());

const event = (list: ProfileEvent["terminals"]): ProfileEvent => ({ previousProfileId: "a", newProfileId: "b", terminals: list });

describe("a profile switch", () => {
	it("recreates the terminal in the same place and offers the migrated session", async () => {
		terminals.list.set("t1", { id: "t1", cwd: "/repo", projectPath: "/repo", title: "Build", worktreeConfig: { name: "wt" }, associatedTaskId: "task-1" });
		renderHook(() => useTerminalProfileChange());
		await emit(event([{ id: "t1", sessionId: "s-42", sessionMigrated: true }]));

		expect(api.destroyTerminal).toHaveBeenCalledWith("t1");
		expect(terminals.updateTerminal).toHaveBeenCalledWith("new-/repo", { title: "Build", worktreeConfig: { name: "wt" }, associatedTaskId: "task-1" });
		expect(api.createTerminal).toHaveBeenCalledWith({ id: "new-/repo", cwd: "/repo", projectPath: "/repo" });
		expect(api.setTerminalWorktreeConfig).toHaveBeenCalledWith("new-/repo", { name: "wt" });
		expect(terminals.setClaudeSessionId).toHaveBeenCalledWith("new-/repo", "s-42");
		expect(terminals.setPendingClaudeResume).toHaveBeenCalledWith("new-/repo", true);
		expect(api.sendTerminalInput).toHaveBeenCalledWith("new-/repo", expect.stringContaining("claude --resume s-42"));
	});

	it("recreates a plain terminal without offering a session", async () => {
		terminals.list.set("t2", { id: "t2", cwd: "/other", projectPath: "/other" });
		renderHook(() => useTerminalProfileChange());
		await emit(event([{ id: "t2" }]));
		expect(api.createTerminal).toHaveBeenCalled();
		expect(api.setTerminalWorktreeConfig).not.toHaveBeenCalled();
		expect(api.sendTerminalInput).not.toHaveBeenCalled();
	});

	it("skips a terminal the store no longer holds, and one already being recreated", async () => {
		renderHook(() => useTerminalProfileChange());
		await emit(event([{ id: "ghost" }]));
		expect(api.destroyTerminal).not.toHaveBeenCalled();

		terminals.list.set("t3", { id: "t3", cwd: "/r", projectPath: "/r" });
		let finish: () => void = () => undefined;
		api.destroyTerminal.mockReturnValueOnce(
			new Promise<void>((r) => {
				finish = r;
			}),
		);
		const first = emit(event([{ id: "t3" }]));
		await emit(event([{ id: "t3" }]));
		finish();
		await first;
		expect(api.destroyTerminal).toHaveBeenCalledTimes(1);
	});

	it("drops the new terminal when its PTY cannot start, and stops when none can be added", async () => {
		terminals.list.set("t4", { id: "t4", cwd: "/r4", projectPath: "/r4" });
		api.createTerminal.mockResolvedValueOnce({ success: false, error: "spawn failed" });
		renderHook(() => useTerminalProfileChange());
		await emit(event([{ id: "t4" }]));
		expect(terminals.removeTerminal).toHaveBeenLastCalledWith("new-/r4");

		terminals.list.set("t5", { id: "t5", cwd: "/r5", projectPath: "/r5" });
		terminals.addTerminal.mockReturnValueOnce(undefined as never);
		api.createTerminal.mockClear();
		await emit(event([{ id: "t5" }]));
		expect(api.createTerminal).not.toHaveBeenCalled();
	});
});
