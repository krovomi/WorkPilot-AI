/**
 * The PR follow-through handlers: the renderer names a task, the main process
 * reads everything else from the task record and forwards the runner's lines.
 */
import { EventEmitter } from "node:events";
import path from "node:path";
import { PassThrough } from "node:stream";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../../shared/constants";

const state = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	sent: [] as unknown[][],
	spawned: [] as { command: string; args: string[]; env: unknown; cwd: string }[],
	child: null as null | (EventEmitter & {
		stdout: PassThrough;
		stderr: PassThrough;
		kill: () => void;
	}),
	task: undefined as unknown,
	project: undefined as unknown,
	worktree: "/p/.workpilot/worktrees/tasks/001-x" as string | null,
	pythonPath: "python3" as string | null,
	runnerEnvOptions: [] as unknown[],
	spawnThrows: undefined as unknown,
	packaged: false,
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return state.packaged;
		},
		getAppPath: () => "/app/frontend",
	},
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
			state.handlers.set(channel, fn),
	},
}));
vi.mock("node:child_process", () => ({
	spawn: (command: string, args: string[], opts: { env: unknown; cwd: string }) => {
		if (state.spawnThrows !== undefined) throw state.spawnThrows;
		const child = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			stderr: new PassThrough(),
			kill: vi.fn(() => child.emit("close", null)),
		});
		state.child = child;
		state.spawned.push({ command, args, env: opts.env, cwd: opts.cwd });
		return child;
	},
}));
vi.mock("../shared", () => ({
	findTaskAndProject: () => ({ task: state.task, project: state.project }),
}));
vi.mock("../../../worktree-paths", () => ({
	findTaskWorktree: () => state.worktree,
}));
vi.mock("../../../utils/ensure-python", () => ({
	readyPythonPath: async () => state.pythonPath,
}));
vi.mock("../../../python-detector", () => ({
	parsePythonCommand: (p: string) => [p, []],
}));
vi.mock("../../../utils/python-runner-env", () => ({
	pythonRunnerEnv: async (_backend: string, options: unknown) => {
		state.runnerEnvOptions.push(options);
		return { PATH: "/usr/bin" };
	},
}));
vi.mock("../../../agent/task-provider-env", () => ({
	readTaskMetadataFor: () => ({ provider: "openai", aiAccounts: { openai: "client" } }),
	taskEngineFromMetadata: () => ({ qa: { provider: "openai" } }),
	taskAccountPins: (metadata?: { aiAccounts?: Record<string, string> }) => metadata?.aiAccounts,
	planTaskProviders: () => ({
		providers: ["openai"],
		startProvider: "openai",
		usesClaude: false,
	}),
}));
vi.mock("../../../agent/approvals-env", () => ({
	approvalsEnv: () => ({ WORKPILOT_APPROVALS: "enforce" }),
}));
const debug = vi.hoisted(() => vi.fn());
vi.mock("../../../app-logger", () => ({ appLog: { debug } }));

import {
	buildFollowupArgs,
	parseFollowupLine,
	registerPrFollowupHandlers,
	sanitizeFollowupOptions,
	stopAllPrFollowups,
} from "../pr-followup-handlers";

const ROUND = {
	decision: "fix",
	reason: "to fix: 1 failing check(s)",
	action: "fixed",
	head_sha: "a".repeat(40),
	pushed_sha: "b".repeat(40),
	detail: "",
	failing: ["unit"],
	base_failing: [],
	threads: [],
	violations: [],
	finished: false,
};

const window = { webContents: { send: (...args: unknown[]) => state.sent.push(args) } };
registerPrFollowupHandlers(() => window as never);

const call = (channel: string, ...args: unknown[]) =>
	state.handlers.get(channel)?.({}, ...args) as Promise<{
		success: boolean;
		error?: string;
		data?: { running: boolean };
	}>;

describe("PR follow-through handlers", () => {
	beforeEach(() => {
		stopAllPrFollowups();
		state.sent = [];
		state.spawned = [];
		state.runnerEnvOptions = [];
		state.spawnThrows = undefined;
		state.packaged = false;
		state.worktree = "/p/.workpilot/worktrees/tasks/001-x";
		state.pythonPath = "python3";
		state.project = { id: "p1", path: "/p", autoBuildPath: ".workpilot" };
		state.task = {
			id: "t1",
			specId: "001-x",
			metadata: { prUrl: "https://github.com/acme/app/pull/7" },
		};
	});

	it("refuses a task without a PR, and a missing worktree", async () => {
		state.task = { id: "t1", specId: "001-x", metadata: {} };
		expect((await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1")).success).toBe(false);
		state.task = { id: "t1", specId: "001-x", prUrl: "https://github.com/acme/app/pull/7" };
		state.worktree = null;
		expect((await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1")).success).toBe(false);
		expect(state.spawned).toEqual([]);
	});

	it("refuses a task id that is not a string", async () => {
		const result = await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, { id: "t1" });
		expect(result.success).toBe(false);
	});

	it("starts the runner on the task's record and its own providers", async () => {
		const result = await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1", {
			maxRounds: 99,
			fixReviewThreads: false,
		});
		expect(result.success).toBe(true);
		expect(result.data?.running).toBe(true);
		const { args } = state.spawned[0];
		expect(args).toContain("--pr-url");
		expect(args[args.indexOf("--pr-url") + 1]).toBe("https://github.com/acme/app/pull/7");
		expect(args[args.indexOf("--max-rounds") + 1]).toBe("10");
		expect(args).toContain("--no-review-threads");
		expect(state.runnerEnvOptions[0]).toEqual({
			// The card's pinned account goes with the run.
			taskProviders: {
				providers: ["openai"],
				startProvider: "openai",
				usesClaude: false,
				accounts: { openai: "client" },
			},
			// The app's approval tier switch, for the green PR.
			extra: { WORKPILOT_APPROVALS: "enforce" },
		});
	});

	it("does not start a second runner for the same task", async () => {
		await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1");
		await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1");
		expect(state.spawned).toHaveLength(1);
	});

	it("forwards each round and the end of the run", async () => {
		await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1");
		const child = state.child;
		child?.stdout.write("noise from the fixer\n");
		child?.stdout.write(`${JSON.stringify({ event: "round", round: ROUND })}\n`);
		await new Promise((r) => setImmediate(r));
		child?.emit("close", 0);
		const events = state.sent.filter((e) => e[0] === IPC_CHANNELS.TASK_PR_FOLLOWUP_EVENT);
		expect(events.at(-1)).toEqual([
			IPC_CHANNELS.TASK_PR_FOLLOWUP_EVENT,
			"t1",
			{ running: false, round: ROUND, error: undefined },
		]);
		const status = await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_STATUS, "t1");
		expect(status.data).toEqual({ running: false, round: ROUND, error: undefined });
	});

	it("says why a run ended without a round", async () => {
		await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1");
		state.child?.stdout.write('{"error": "only GitHub pull requests can be followed"}\n');
		await new Promise((r) => setImmediate(r));
		state.child?.emit("close", 2);
		const status = await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_STATUS, "t1");
		expect(status.data).toEqual({
			running: false,
			round: undefined,
			error: "only GitHub pull requests can be followed",
		});
	});

	it("refuses an unknown task, and a machine whose Python is not ready", async () => {
		state.task = undefined;
		expect(await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1")).toEqual({ success: false, error: "Task not found" });
		state.task = { id: "t1", specId: "001-x", metadata: { prUrl: "https://github.com/acme/app/pull/7" } };
		state.pythonPath = null;
		expect(await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1")).toEqual({
			success: false,
			error: "Python environment not ready",
		});
		expect(state.spawned).toEqual([]);
	});

	it("answers when the runner cannot be started", async () => {
		state.spawnThrows = new Error("spawn EACCES");
		expect(await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1")).toEqual({ success: false, error: "spawn EACCES" });
		state.spawnThrows = "no";
		expect(await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1")).toEqual({ success: false, error: "Failed to start" });
		expect(state.sent).toEqual([]);
	});

	it("runs the packaged app's backend from its resources", async () => {
		state.packaged = true;
		const resources = path.resolve("/opt/workpilot/resources");
		Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });
		try {
			await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1");
		} finally {
			Reflect.deleteProperty(process, "resourcesPath");
		}
		expect(state.spawned[0].cwd).toBe(path.join(resources, "backend"));
	});

	it("reads a line cut across chunks, logs the runner's stderr, and names an exit without a round", async () => {
		await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1");
		const child = state.child;
		const line = JSON.stringify({ event: "round", round: ROUND });
		child?.stdout.write(line.slice(0, 10));
		child?.stderr.write("  traceback  ");
		await new Promise((r) => setImmediate(r));
		expect(state.sent.filter((e) => e[2] && (e[2] as { round?: unknown }).round)).toEqual([]);
		expect(debug).toHaveBeenCalledWith("[PR_FOLLOWUP]", "traceback");
		child?.stdout.write(`${line.slice(10)}\n`);
		await new Promise((r) => setImmediate(r));
		expect(state.sent.at(-1)).toEqual([IPC_CHANNELS.TASK_PR_FOLLOWUP_EVENT, "t1", { running: true, round: ROUND }]);
		stopAllPrFollowups();

		await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1");
		state.child?.emit("close", 1);
		expect((await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_STATUS, "t1")).data).toEqual({
			running: false,
			round: undefined,
			error: "The follow-through stopped (exit 1)",
		});
	});

	it("ends on a process error, once", async () => {
		await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1");
		const child = state.child;
		child?.emit("error", new Error("ENOENT python3"));
		child?.emit("close", null);
		const ends = state.sent.filter((e) => (e[2] as { running: boolean }).running === false);
		expect(ends).toEqual([
			[IPC_CHANNELS.TASK_PR_FOLLOWUP_EVENT, "t1", { running: false, round: undefined, error: "ENOENT python3" }],
		]);
	});

	it("stops a run on request, and refuses a task id that is not a string", async () => {
		expect((await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_STOP, 7)).success).toBe(false);
		expect((await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_STATUS, "")).success).toBe(false);
		await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_START, "t1");
		const child = state.child;
		const stopped = await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_STOP, "t1");
		expect(child?.kill).toHaveBeenCalled();
		expect(stopped.data).toEqual({ running: false, round: undefined, error: "The follow-through stopped (exit null)" });
		expect((await call(IPC_CHANNELS.TASK_PR_FOLLOWUP_STOP, "t1")).success).toBe(true);
	});
});

describe("runner line parsing and arguments", () => {
	it("reads rounds, results and errors, and ignores anything else", () => {
		expect(parseFollowupLine("plain text")).toBeNull();
		expect(parseFollowupLine("{not json")).toBeNull();
		expect(parseFollowupLine('{"event": "round", "round": {}}')).toBeNull();
		expect(parseFollowupLine(JSON.stringify({ result: ROUND }))).toEqual({
			round: ROUND,
			final: true,
		});
		expect(parseFollowupLine('{"error": "x"}')).toEqual({ error: "x" });
	});

	it("bounds the options", () => {
		expect(sanitizeFollowupOptions(undefined)).toEqual({ maxRounds: 3, fixReviewThreads: true });
		expect(sanitizeFollowupOptions({ maxRounds: -1 }).maxRounds).toBe(3);
		expect(sanitizeFollowupOptions({ maxRounds: 1.5 }).maxRounds).toBe(3);
		expect(sanitizeFollowupOptions({ maxRounds: 0 }).maxRounds).toBe(0);
		expect(sanitizeFollowupOptions("x")).toEqual({ maxRounds: 3, fixReviewThreads: true });
	});

	it("passes every value as its own argument", () => {
		const args = buildFollowupArgs({
			runnerPath: "/b/runners/pr_followup_runner.py",
			projectPath: "/p q",
			specDir: "/p q/.workpilot/specs/001-x",
			specId: "001-x",
			worktreePath: "/p q/.workpilot/worktrees/tasks/001-x",
			prUrl: "https://github.com/acme/app/pull/7",
			options: { maxRounds: 2, fixReviewThreads: true },
		});
		expect(args[args.indexOf("--project-dir") + 1]).toBe("/p q");
		expect(args).not.toContain("--no-review-threads");
	});
});
