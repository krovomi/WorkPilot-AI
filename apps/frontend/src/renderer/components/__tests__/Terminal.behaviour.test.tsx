/** @vitest-environment jsdom */
/**
 * What the terminal panel does around its xterm and its PTY: when it creates
 * the PTY, how it keeps both sizes in step, what the header's actions send to
 * main, the worktree switch, the deferred Claude resume and its shortcuts.
 * xterm, the PTY and the header are doubles that hand their callbacks back.
 */
import "@testing-library/jest-dom/vitest";
import { DndContext } from "@dnd-kit/core";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../shared/i18n";
import type { Task, TerminalWorktreeConfig } from "../../../shared/types";
import { useSettingsStore } from "../../stores/settings-store";
import { type Terminal as TerminalState, useTerminalStore } from "../../stores/terminal-store";

type XtermOptions = {
	onResize: (cols: number, rows: number) => void;
	onDimensionsReady: (cols: number, rows: number) => void;
};
type PtyOptions = {
	cols: number;
	rows: number;
	cwd?: string;
	skipCreation: boolean;
	onCreated: () => void;
	onError: (error: string) => void;
};
type HeaderProps = Record<string, (...args: never[]) => unknown> & {
	title: string;
	status: string;
};

const xterm = vi.hoisted(() => ({
	options: undefined as unknown as XtermOptions,
	xtermRef: { current: null as { cols: number; rows: number } | null },
	terminalRef: { current: null as HTMLDivElement | null },
	fit: vi.fn(() => true),
	writeln: vi.fn(),
	focus: vi.fn(),
	dispose: vi.fn(),
	cols: 80,
	rows: 24,
}));
const pty = vi.hoisted(() => ({
	options: undefined as unknown as PtyOptions,
	prepareForRecreate: vi.fn(),
	resetForRecreate: vi.fn(),
}));
const header = vi.hoisted(() => ({ props: undefined as unknown as HeaderProps }));
const dialog = vi.hoisted(() => ({
	props: undefined as unknown as {
		open: boolean;
		onWorktreeCreated: (config: TerminalWorktreeConfig) => Promise<void>;
	} | undefined,
}));
const toast = vi.hoisted(() => vi.fn());
const autoNamingCleanup = vi.hoisted(() => vi.fn());

vi.mock("../terminal/useXterm", () => ({
	useXterm: (options: XtermOptions) => {
		xterm.options = options;
		return {
			terminalRef: xterm.terminalRef,
			xtermRef: xterm.xtermRef,
			fit: xterm.fit,
			writeln: xterm.writeln,
			focus: xterm.focus,
			dispose: xterm.dispose,
			cols: xterm.cols,
			rows: xterm.rows,
		};
	},
}));
vi.mock("../terminal/usePtyProcess", () => ({
	usePtyProcess: (options: PtyOptions) => {
		pty.options = options;
		return {
			prepareForRecreate: pty.prepareForRecreate,
			resetForRecreate: pty.resetForRecreate,
		};
	},
}));
vi.mock("../terminal/useTerminalEvents", () => ({ useTerminalEvents: () => undefined }));
vi.mock("../terminal/useAutoNaming", () => ({
	useAutoNaming: () => ({ handleCommandEnter: vi.fn(), cleanup: autoNamingCleanup }),
}));
vi.mock("../terminal/TerminalHeader", () => ({
	TerminalHeader: (props: HeaderProps) => {
		header.props = props;
		return <div data-testid="header">{props.title}</div>;
	},
}));
vi.mock("../terminal/CreateWorktreeDialog", () => ({
	CreateWorktreeDialog: (props: NonNullable<typeof dialog.props>) => {
		dialog.props = props;
		return null;
	},
}));
vi.mock("../../hooks/use-toast", () => ({ useToast: () => ({ toast }) }));

import { Terminal, type TerminalHandle } from "../Terminal";

const api = {
	resizeTerminal: vi.fn(),
	setTerminalWorktreeConfig: vi.fn(),
	setTerminalTitle: vi.fn(),
	destroyTerminal: vi.fn(),
	activateDeferredClaudeResume: vi.fn(),
	invokeClaudeInTerminal: vi.fn(),
	sendTerminalInput: vi.fn(),
	worktreeOpenInIDE: vi.fn(),
};

const worktree: TerminalWorktreeConfig = {
	name: "feature-x",
	worktreePath: "/repo/.worktrees/feature-x",
	branchName: "feature-x",
	baseBranch: "develop",
	hasGitBranch: true,
	createdAt: "2026-11-29T10:00:00Z",
	terminalId: "t1",
} as TerminalWorktreeConfig;

function seedTerminal(overrides: Partial<TerminalState> = {}) {
	useTerminalStore.setState({
		terminals: [
			{
				id: "t1",
				title: "Shell",
				status: "running",
				cwd: "/repo",
				createdAt: new Date(),
				isClaudeMode: false,
				...overrides,
			},
		],
	});
}

function storeTerminal() {
	return useTerminalStore.getState().terminals.find((t) => t.id === "t1");
}

type Props = Partial<React.ComponentProps<typeof Terminal>>;

function renderTerminal(props: Props = {}) {
	const handlers = {
		onClose: vi.fn(),
		onActivate: vi.fn(),
		onToggleExpand: vi.fn(),
	};
	const ref = createRef<TerminalHandle>();
	const view = (extra: Props) => (
		<DndContext>
			<Terminal
				ref={ref}
				id="t1"
				cwd="/repo"
				projectPath="/repo"
				isActive={false}
				{...handlers}
				{...props}
				{...extra}
			/>
		</DndContext>
	);
	const result = render(view({}));
	return { ...result, ...handlers, ref, rerenderWith: (extra: Props) => result.rerender(view(extra)) };
}

/** Lets the dimensions be measured and the PTY report itself created. */
function createPty(cols = 100, rows = 30) {
	xterm.xtermRef.current = { cols, rows };
	act(() => xterm.options.onDimensionsReady(cols, rows));
	act(() => pty.options.onCreated());
}

async function flush() {
	await act(async () => {
		await Promise.resolve();
		await Promise.resolve();
	});
}

beforeEach(async () => {
	vi.useFakeTimers();
	vi.resetAllMocks();
	xterm.fit.mockReturnValue(true);
	xterm.xtermRef.current = null;
	xterm.cols = 80;
	xterm.rows = 24;
	dialog.props = undefined;
	api.resizeTerminal.mockResolvedValue({ success: true });
	api.destroyTerminal.mockResolvedValue({ success: true });
	api.worktreeOpenInIDE.mockResolvedValue({ success: true });
	Object.assign(globalThis.electronAPI, api);
	useSettingsStore.setState({ settings: { ...useSettingsStore.getState().settings, preferredIDE: undefined } });
	seedTerminal();
	await i18n.changeLanguage("en");
});

afterEach(() => {
	cleanup();
	vi.useRealTimers();
});

describe("PTY creation", () => {
	it("waits for measured dimensions above the minimum before creating the PTY", () => {
		renderTerminal();
		expect(pty.options.skipCreation).toBe(true);

		act(() => xterm.options.onDimensionsReady(5, 2));
		expect(pty.options.skipCreation).toBe(true);

		act(() => xterm.options.onDimensionsReady(120, 40));
		expect(pty.options.skipCreation).toBe(false);
		expect(pty.options).toMatchObject({ cols: 120, rows: 40, cwd: "/repo" });
	});

	it("resizes the PTY to what xterm shows once it exists", () => {
		renderTerminal();
		createPty(100, 30);
		expect(api.resizeTerminal).toHaveBeenCalledWith("t1", 100, 30);
	});

	it("does not resize a PTY created before xterm has a usable size", () => {
		renderTerminal();
		xterm.xtermRef.current = { cols: 4, rows: 1 };
		act(() => pty.options.onCreated());
		xterm.xtermRef.current = null;
		act(() => pty.options.onCreated());
		expect(api.resizeTerminal).not.toHaveBeenCalled();
	});

	it("writes a PTY error in red in the terminal", () => {
		renderTerminal();
		act(() => pty.options.onError("spawn failed"));
		expect(xterm.writeln).toHaveBeenCalledWith("\r\n\x1b[31mError: spawn failed\x1b[0m");
	});
});

describe("keeping xterm and the PTY the same size", () => {
	it("forwards an xterm resize only once the PTY exists, above the minimum, when it changed", async () => {
		renderTerminal();
		act(() => xterm.options.onResize(90, 30));
		expect(api.resizeTerminal).not.toHaveBeenCalled();

		createPty(100, 30);
		await flush();
		api.resizeTerminal.mockClear();

		act(() => xterm.options.onResize(5, 30));
		act(() => xterm.options.onResize(100, 30));
		expect(api.resizeTerminal).not.toHaveBeenCalled();

		act(() => xterm.options.onResize(110, 32));
		expect(api.resizeTerminal).toHaveBeenCalledWith("t1", 110, 32);
	});

	it("keeps only the latest resize answer when two cross", async () => {
		renderTerminal();
		let answerFirst: (value: { success: boolean }) => void = () => undefined;
		api.resizeTerminal
			.mockReturnValueOnce(new Promise((resolve) => (answerFirst = resolve)))
			.mockResolvedValueOnce({ success: true });
		createPty(100, 30);
		act(() => xterm.options.onResize(120, 40));
		await flush();
		answerFirst({ success: true });
		await flush();
		api.resizeTerminal.mockClear();

		// The PTY is known at 120x40 (the second answer): the same size is not sent again.
		act(() => xterm.options.onResize(120, 40));
		expect(api.resizeTerminal).not.toHaveBeenCalled();
		act(() => xterm.options.onResize(100, 30));
		expect(api.resizeTerminal).toHaveBeenCalledWith("t1", 100, 30);
	});

	it("does not record a size main refused or failed to apply", async () => {
		renderTerminal();
		api.resizeTerminal.mockResolvedValueOnce({ success: false });
		createPty(100, 30);
		await flush();
		api.resizeTerminal.mockRejectedValueOnce(new Error("gone"));
		act(() => xterm.options.onResize(110, 30));
		await flush();
		api.resizeTerminal.mockClear();

		// Neither size was confirmed, so 100x30 is still worth sending.
		act(() => xterm.options.onResize(100, 30));
		expect(api.resizeTerminal).toHaveBeenCalledWith("t1", 100, 30);
	});

	it("ignores a refused or failed answer that a newer resize overtook", async () => {
		renderTerminal();
		let refuseFirst: (value: { success: boolean }) => void = () => undefined;
		let failSecond: (error: Error) => void = () => undefined;
		api.resizeTerminal
			.mockReturnValueOnce(new Promise((resolve) => (refuseFirst = resolve)))
			.mockReturnValueOnce(new Promise((_, reject) => (failSecond = reject)))
			.mockResolvedValueOnce({ success: true });
		createPty(100, 30);
		act(() => xterm.options.onResize(110, 30));
		act(() => xterm.options.onResize(120, 30));
		await flush();
		refuseFirst({ success: false });
		failSecond(new Error("late"));
		await flush();
		api.resizeTerminal.mockClear();

		act(() => xterm.options.onResize(120, 30));
		expect(api.resizeTerminal).not.toHaveBeenCalled();
	});

	it("corrects the PTY when xterm drifted after the grace period, not before the cooldown", async () => {
		const view = renderTerminal();
		createPty(100, 30);
		await flush();
		api.resizeTerminal.mockClear();

		// The check after creation only reports a drift.
		xterm.xtermRef.current = { cols: 101, rows: 30 };
		await act(async () => vi.advanceTimersByTime(1_000));
		expect(api.resizeTerminal).not.toHaveBeenCalled();

		// The periodic check corrects it.
		xterm.cols = 104;
		xterm.rows = 31;
		view.rerenderWith({});
		await act(async () => vi.advanceTimersByTime(2_000));
		expect(api.resizeTerminal).toHaveBeenCalledWith("t1", 104, 31);
		await flush();
	});

	it("does not correct to a size under the minimum, nor before the PTY exists", async () => {
		const view = renderTerminal();
		xterm.cols = 120;
		view.rerenderWith({});
		await act(async () => vi.advanceTimersByTime(2_000));
		expect(api.resizeTerminal).not.toHaveBeenCalled();

		createPty(100, 30);
		await flush();
		api.resizeTerminal.mockClear();
		xterm.cols = 4;
		xterm.rows = 30;
		view.rerenderWith({ isActive: true });
		await act(async () => vi.advanceTimersByTime(2_000));
		expect(api.resizeTerminal).not.toHaveBeenCalled();
	});

	it("starts a new correction window after a minute with many corrections", async () => {
		const view = renderTerminal();
		createPty(100, 30);
		await flush();
		for (let i = 1; i <= 6; i++) {
			xterm.cols = 100 + i;
			view.rerenderWith({});
			await act(async () => vi.advanceTimersByTime(2_000));
			await flush();
		}
		await act(async () => vi.advanceTimersByTime(60_000));
		api.resizeTerminal.mockClear();
		xterm.cols = 140;
		view.rerenderWith({});
		await act(async () => vi.advanceTimersByTime(2_000));
		expect(api.resizeTerminal).toHaveBeenCalledWith("t1", 140, 24);
	});
});

describe("expansion", () => {
	it("refits on an expansion change and resizes the PTY to the new size", async () => {
		const view = renderTerminal({ isExpanded: false });
		createPty(100, 30);
		await act(async () => vi.advanceTimersByTime(500));
		await flush();
		api.resizeTerminal.mockClear();
		xterm.fit.mockClear();

		xterm.xtermRef.current = { cols: 200, rows: 60 };
		view.rerenderWith({ isExpanded: true });
		await act(async () => vi.advanceTimersByTime(20));
		expect(xterm.fit).toHaveBeenCalled();
		expect(api.resizeTerminal).toHaveBeenCalledWith("t1", 200, 60);
	});

	it("retries a fit while the container has no size, then falls back after a delay", async () => {
		xterm.fit.mockReturnValue(false);
		renderTerminal();
		await act(async () => vi.advanceTimersByTime(1_000));
		// First attempt, five retries, then the fallback restarts the cycle.
		expect(xterm.fit.mock.calls.length).toBeGreaterThanOrEqual(7);
	});

	it("refits after a size transition of its container, not after another one", async () => {
		renderTerminal();
		await act(async () => vi.advanceTimersByTime(1_000));
		xterm.fit.mockClear();
		const container = xterm.terminalRef.current as HTMLDivElement;

		const transition = (propertyName: string) => {
			const event = new Event("transitionend") as TransitionEvent;
			Object.defineProperty(event, "propertyName", { value: propertyName });
			container.dispatchEvent(event);
		};
		transition("opacity");
		await act(async () => vi.advanceTimersByTime(20));
		expect(xterm.fit).not.toHaveBeenCalled();

		transition("max-height");
		await act(async () => vi.advanceTimersByTime(20));
		expect(xterm.fit).toHaveBeenCalled();
	});

	it("exposes fit to its parent", () => {
		const view = renderTerminal();
		view.ref.current?.fit();
		expect(xterm.fit).toHaveBeenCalled();
	});
});

describe("deferred Claude resume", () => {
	it("resumes Claude once the terminal is shown, and clears the flag", async () => {
		seedTerminal({ pendingClaudeResume: true });
		const view = renderTerminal();
		await act(async () => vi.advanceTimersByTime(500));
		expect(api.activateDeferredClaudeResume).not.toHaveBeenCalled();

		view.rerenderWith({ isActive: true });
		await act(async () => vi.advanceTimersByTime(150));
		expect(api.activateDeferredClaudeResume).toHaveBeenCalledTimes(1);
		expect(api.activateDeferredClaudeResume).toHaveBeenCalledWith("t1");
		expect(storeTerminal()?.pendingClaudeResume).toBe(false);
	});

	it("does not resume when the flag was cleared before the delay", async () => {
		seedTerminal({ pendingClaudeResume: true });
		renderTerminal({ isActive: true });
		// The store changes under the timer without the component seeing it yet.
		useTerminalStore.setState({ terminals: [] });
		await act(async () => vi.advanceTimersByTime(150));
		expect(api.activateDeferredClaudeResume).not.toHaveBeenCalled();
	});

	it("does not resume after the terminal was closed", async () => {
		seedTerminal({ pendingClaudeResume: true });
		const view = renderTerminal({ isActive: true });
		view.unmount();
		await act(async () => vi.advanceTimersByTime(150));
		expect(api.activateDeferredClaudeResume).not.toHaveBeenCalled();
	});
});

describe("shortcuts", () => {
	it("closes with Ctrl+W and toggles expansion with Ctrl+Shift+E, only when active", () => {
		const view = renderTerminal();
		fireEvent.keyDown(window, { key: "w", ctrlKey: true });
		expect(view.onClose).not.toHaveBeenCalled();

		view.rerenderWith({ isActive: true });
		fireEvent.keyDown(window, { key: "w", metaKey: true });
		fireEvent.keyDown(window, { key: "E", ctrlKey: true, shiftKey: true });
		fireEvent.keyDown(window, { key: "x", ctrlKey: true });
		expect(view.onClose).toHaveBeenCalledTimes(1);
		expect(view.onToggleExpand).toHaveBeenCalledTimes(1);
	});

	it("focuses xterm when activated, and activates on click", () => {
		const view = renderTerminal({ isActive: true });
		expect(xterm.focus).toHaveBeenCalled();
		xterm.focus.mockClear();
		fireEvent.click(view.getByTestId("header"));
		expect(view.onActivate).toHaveBeenCalled();
		expect(xterm.focus).toHaveBeenCalled();
	});
});

describe("header actions", () => {
	const task = {
		id: "task-1",
		title: "Fix login",
		description: "The form loops",
		status: "backlog",
	} as Task;

	it("starts Claude in the terminal's folder", () => {
		renderTerminal();
		act(() => header.props.onInvokeClaude());
		expect(storeTerminal()?.isClaudeMode).toBe(true);
		expect(api.invokeClaudeInTerminal).toHaveBeenCalledWith("t1", "/repo");
	});

	it("renames the terminal in the store and in main", () => {
		renderTerminal();
		act(() => (header.props.onTitleChange as (title: string) => void)("Build"));
		expect(storeTerminal()?.title).toBe("Build");
		expect(api.setTerminalTitle).toHaveBeenCalledWith("t1", "Build");
	});

	it("links a task, sends its context to the terminal, and unlinks it", () => {
		renderTerminal({ tasks: [task] });
		const select = header.props.onTaskSelect as (id: string) => void;
		act(() => select("missing"));
		expect(api.sendTerminalInput).not.toHaveBeenCalled();

		act(() => select("task-1"));
		expect(storeTerminal()).toMatchObject({ associatedTaskId: "task-1", title: "Fix login" });
		expect(api.sendTerminalInput).toHaveBeenCalledWith(
			"t1",
			expect.stringContaining("I'm working on: Fix login"),
		);
		expect(header.props.associatedTask).toEqual(task);

		act(() => header.props.onClearTask());
		expect(storeTerminal()).toMatchObject({ associatedTaskId: undefined, title: "Claude" });
		expect(api.setTerminalTitle).toHaveBeenLastCalledWith("t1", "Claude");
	});

	it("opens the worktree dialog with the backlog tasks", () => {
		renderTerminal({ tasks: [task, { ...task, id: "task-2", status: "done" } as Task] });
		expect(dialog.props?.open).toBe(false);
		act(() => header.props.onCreateWorktree());
		expect(dialog.props).toMatchObject({ open: true, backlogTasks: [task] });
	});

	it("shows no worktree dialog without a project", () => {
		renderTerminal({ projectPath: undefined });
		expect(dialog.props).toBeUndefined();
	});
});

describe("worktrees", () => {
	it("recreates the PTY in the chosen worktree and syncs it to main once created", async () => {
		renderTerminal();
		createPty(100, 30);
		await flush();

		await act(async () => {
			await (header.props.onSelectWorktree as (c: TerminalWorktreeConfig) => Promise<void>)(worktree);
		});
		expect(pty.prepareForRecreate).toHaveBeenCalled();
		expect(api.destroyTerminal).toHaveBeenCalledWith("t1");
		expect(pty.resetForRecreate).toHaveBeenCalled();
		expect(storeTerminal()).toMatchObject({
			title: "feature-x",
			cwd: "/repo/.worktrees/feature-x",
			worktreeConfig: worktree,
		});
		expect(pty.options.cwd).toBe("/repo/.worktrees/feature-x");

		api.setTerminalWorktreeConfig.mockClear();
		api.setTerminalTitle.mockClear();
		act(() => pty.options.onCreated());
		expect(api.setTerminalWorktreeConfig).toHaveBeenCalledWith("t1", worktree);
		expect(api.setTerminalTitle).toHaveBeenCalledWith("t1", "feature-x");

		// Synced once: a later creation does not send it again.
		api.setTerminalWorktreeConfig.mockClear();
		act(() => pty.options.onCreated());
		expect(api.setTerminalWorktreeConfig).not.toHaveBeenCalled();
	});

	it("switches a terminal whose PTY does not exist yet without destroying anything", async () => {
		renderTerminal();
		await act(async () => {
			await dialog.props?.onWorktreeCreated(worktree);
		});
		expect(api.destroyTerminal).not.toHaveBeenCalled();
		expect(pty.resetForRecreate).toHaveBeenCalled();
	});

	it("survives main refusing the worktree sync after creation", async () => {
		renderTerminal();
		await act(async () => {
			await dialog.props?.onWorktreeCreated(worktree);
		});
		api.setTerminalWorktreeConfig.mockImplementation(() => {
			throw new Error("no terminal");
		});
		expect(() => act(() => pty.options.onCreated())).not.toThrow();
	});

	it("forgets the pending worktree when the PTY fails", async () => {
		renderTerminal();
		await act(async () => {
			await dialog.props?.onWorktreeCreated(worktree);
		});
		act(() => pty.options.onError("boom"));
		api.setTerminalWorktreeConfig.mockClear();
		act(() => pty.options.onCreated());
		expect(api.setTerminalWorktreeConfig).not.toHaveBeenCalled();
	});

	it("opens the worktree in the preferred IDE, VS Code by default", async () => {
		seedTerminal({ worktreeConfig: worktree });
		renderTerminal();
		await act(async () => {
			await header.props.onOpenInIDE();
		});
		expect(api.worktreeOpenInIDE).toHaveBeenCalledWith(worktree.worktreePath, "vscode");

		act(() =>
			useSettingsStore.setState({
				settings: { ...useSettingsStore.getState().settings, preferredIDE: "cursor" },
			}),
		);
		await act(async () => {
			await header.props.onOpenInIDE();
		});
		expect(api.worktreeOpenInIDE).toHaveBeenLastCalledWith(worktree.worktreePath, "cursor");
	});

	it("does nothing for Open in IDE without a worktree", async () => {
		renderTerminal();
		await act(async () => {
			await header.props.onOpenInIDE();
		});
		expect(api.worktreeOpenInIDE).not.toHaveBeenCalled();
	});

	it.each([
		["en", "Could not open the IDE"],
		["fr", "Impossible d'ouvrir l'IDE"],
	])("says in %s that the IDE did not open", async (lng, title) => {
		await i18n.changeLanguage(lng);
		seedTerminal({ worktreeConfig: worktree });
		api.worktreeOpenInIDE.mockRejectedValue(new Error("spawn code ENOENT"));
		renderTerminal();
		await act(async () => {
			await header.props.onOpenInIDE();
		});
		expect(toast).toHaveBeenCalledWith(
			expect.objectContaining({ title, variant: "destructive" }),
		);
		expect(JSON.stringify(toast.mock.calls)).not.toContain("ENOENT");
	});
});

describe("look", () => {
	it("shows Claude busy in red and idle in green", () => {
		seedTerminal({ isClaudeMode: true, isClaudeBusy: true });
		const view = renderTerminal();
		const panel = view.container.firstElementChild as HTMLElement;
		expect(panel.className).toContain("border-destructive/60");

		act(() => useTerminalStore.getState().setClaudeBusy("t1", false));
		expect(panel.className).toContain("border-success/60");
	});

	it("passes the store's title and status to the header, with defaults", () => {
		renderTerminal();
		expect(header.props).toMatchObject({ title: "Shell", status: "running" });
		useTerminalStore.setState({ terminals: [] });
		const view = renderTerminal();
		expect(header.props).toMatchObject({ title: "Terminal", status: "idle", isClaudeMode: false });
		view.unmount();
	});

	it("shows the drop overlay while a file is dragged over it", () => {
		const view = renderTerminal();
		const panel = view.container.firstElementChild as HTMLElement;
		fireEvent.dragOver(panel, { dataTransfer: { types: ["application/json"] } });
		expect(view.getByText("Drop to insert path")).toBeInTheDocument();
	});

	it("disposes xterm and stops auto-naming when closed", () => {
		const view = renderTerminal();
		createPty(100, 30);
		view.unmount();
		expect(xterm.dispose).toHaveBeenCalled();
		expect(autoNamingCleanup).toHaveBeenCalled();
	});
});
