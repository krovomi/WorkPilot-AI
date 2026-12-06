/**
 * @vitest-environment node
 *
 * TASK_CHANGES_WATCH / UNWATCH over IPC on a real git worktree: a task id
 * is the only thing the renderer sends, anything else is refused; a local
 * task is read from its worktree against its base branch, with WorkPilot's
 * files, build output and discarded files left out; a server card is read
 * from the server and follows its pushes; a task without a worktree answers
 * "not started".
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	project: {} as Record<string, unknown>,
	tasks: [] as Array<Record<string, unknown>>,
	serverCard: null as unknown,
	serverRead: null as unknown,
	serverFeed: null as unknown,
	sent: [] as Array<{ channel: string; payload: unknown }>,
}));

vi.mock("../../../cli-tool-manager", () => ({ getToolPath: () => "git" }));
vi.mock("../../../project-store", () => ({
	projectStore: {
		getProjects: () => [state.project],
		getTasks: () => state.tasks,
	},
}));
vi.mock("../../../server-board-actions", () => ({
	findServerCard: (id: unknown) => (id === "srv:p:c1" ? state.serverCard : null),
}));
vi.mock("../../../task-changes/server-changes", () => ({
	readServerChanges: vi.fn(async () => {
		if (state.serverRead instanceof Error) throw state.serverRead;
		return state.serverRead;
	}),
	followServerChanges: vi.fn((_card: unknown, feed: unknown) => {
		state.serverFeed = feed;
		return () => {
			state.serverFeed = null;
		};
	}),
}));

import { ipcMain } from "electron";
import { IPC_CHANNELS } from "../../../../shared/constants";
import {
	parseTaskIdArg,
	registerTaskChangesHandlers,
	taskChangesService,
} from "../task-changes-handlers";

type Result = { success: boolean; error?: string; data?: Record<string, unknown> };
const invoke = (channel: string, ...args: unknown[]): Promise<Result> =>
	(
		ipcMain as unknown as {
			invokeHandler: (c: string, e: unknown, ...a: unknown[]) => Promise<Result>;
		}
	).invokeHandler(channel, {}, ...args);

registerTaskChangesHandlers(
	() =>
		({
			webContents: {
				send: (channel: string, payload: unknown) => state.sent.push({ channel, payload }),
			},
		}) as never,
);

const SPEC = "001-feature";
let base = "";
let root = "";
const worktree = () => path.join(root, ".workpilot", "worktrees", "tasks", SPEC);

function git(cwd: string, ...args: string[]): string {
	return execFileSync("git", args, { cwd, encoding: "utf-8" }).trim();
}
function write(cwd: string, file: string, content: string): void {
	mkdirSync(path.dirname(path.join(cwd, file)), { recursive: true });
	writeFileSync(path.join(cwd, file), content, "utf-8");
}

beforeEach(() => {
	base = mkdtempSync(path.join(tmpdir(), "wp-changes-ipc-"));
	root = path.join(base, "repo");
	mkdirSync(root);
	git(root, "init", "-q", "-b", "main");
	git(root, "config", "core.autocrlf", "false");
	git(root, "config", "user.email", "test@example.invalid");
	git(root, "config", "user.name", "Test");
	git(root, "config", "commit.gpgsign", "false");
	write(root, ".gitignore", ".workpilot/worktrees/\n");
	write(root, "keep.txt", "a\n");
	git(root, "add", ".");
	git(root, "commit", "-q", "-m", "init");
	state.project = { id: "p1", path: root, autoBuildPath: ".workpilot", settings: { mainBranch: "main" } };
	state.tasks = [{ id: "task-1", specId: SPEC }];
	state.serverCard = null;
	state.sent = [];
});

afterEach(() => {
	taskChangesService.closeAll();
	rmSync(base, { recursive: true, force: true });
});

describe("parseTaskIdArg", () => {
	it("refuses anything but a plain task id", () => {
		expect(parseTaskIdArg(42)).toBeNull();
		expect(parseTaskIdArg("")).toBeNull();
		expect(parseTaskIdArg("../../etc")).toBeNull();
		expect(parseTaskIdArg("a\\b")).toBeNull();
		expect(parseTaskIdArg("x".repeat(301))).toBeNull();
		expect(parseTaskIdArg("001-feature")).toBe("001-feature");
	});
});

describe("TASK_CHANGES_WATCH", () => {
	it("refuses a hostile id and an unknown task", async () => {
		expect((await invoke(IPC_CHANNELS.TASK_CHANGES_WATCH, "../repo")).error).toBe("Invalid task id");
		expect((await invoke(IPC_CHANNELS.TASK_CHANGES_WATCH, { path: "/" })).error).toBe("Invalid task id");
		state.tasks = [];
		expect((await invoke(IPC_CHANNELS.TASK_CHANGES_WATCH, "task-1")).error).toBe("Task not found");
	});

	it("answers 'not started' for a task without a worktree", async () => {
		const result = await invoke(IPC_CHANNELS.TASK_CHANGES_WATCH, "task-1");
		expect(result.success).toBe(true);
		expect(result.data).toMatchObject({ taskId: "task-1", exists: false, files: [] });
	});

	it("reads the worktree against its base and pushes the read", async () => {
		git(root, "worktree", "add", "-q", "-b", `workpilot/${SPEC}`, worktree());
		write(worktree(), "src/New.cs", "x\ny\n");
		write(worktree(), ".workpilot/specs/plan.json", "{}");
		write(worktree(), "src/bin/Debug/a.dll", "z");
		write(worktree(), "discarded.txt", "no\n");
		write(worktree(), ".workpilot-discard-list", "# discarded\ndiscarded.txt\n");

		const result = await invoke(IPC_CHANNELS.TASK_CHANGES_WATCH, "task-1");

		expect(result.data).toMatchObject({
			exists: true,
			baseBranch: "main",
			additions: 2,
			files: [{ path: "src/New.cs", status: "added", additions: 2, uncommitted: true }],
		});
		expect(state.sent.at(-1)?.channel).toBe(IPC_CHANNELS.TASK_CHANGES_UPDATED);
		expect(await invoke(IPC_CHANNELS.TASK_CHANGES_UNWATCH, "task-1")).toEqual({ success: true });
		expect(taskChangesService.watchedTaskIds()).toEqual([]);
	});

	it("reports a git failure instead of an empty list", async () => {
		git(root, "worktree", "add", "-q", "-b", `workpilot/${SPEC}`, worktree());
		state.project = { ...state.project, settings: { mainBranch: "no-such-base" } };
		const result = await invoke(IPC_CHANNELS.TASK_CHANGES_WATCH, "task-1");
		expect(result.data?.error).toBeTruthy();
	});

	it("reads a server card from the server and follows its pushes", async () => {
		state.serverCard = { project: {}, cardId: "c1" };
		state.serverRead = {
			files: [{ path: "a.py", status: "modified", additions: 3, deletions: 1, uncommitted: true }],
			baseBranch: "main",
		};
		const result = await invoke(IPC_CHANNELS.TASK_CHANGES_WATCH, "srv:p:c1");
		expect(result.data).toMatchObject({
			source: "server",
			exists: true,
			baseBranch: "main",
			files: [{ path: "a.py", additions: 3, deletions: 1, uncommitted: true }],
		});
		expect(state.serverFeed).not.toBeNull();
		taskChangesService.unwatch("srv:p:c1");
		expect(state.serverFeed).toBeNull();

		state.serverRead = null;
		expect((await invoke(IPC_CHANNELS.TASK_CHANGES_WATCH, "srv:p:c1")).data?.exists).toBe(false);
		taskChangesService.unwatch("srv:p:c1");

		state.serverRead = new Error("Server changes unavailable");
		expect((await invoke(IPC_CHANNELS.TASK_CHANGES_WATCH, "srv:p:c1")).data?.error).toBe(
			"Server changes unavailable",
		);
		taskChangesService.unwatch("srv:p:c1");
	});
});

describe("TASK_CHANGES_UNWATCH", () => {
	it("refuses a hostile id", async () => {
		expect((await invoke(IPC_CHANNELS.TASK_CHANGES_UNWATCH, "a/b")).error).toBe("Invalid task id");
	});
});
