/**
 * Pair programming sessions: the runner's JSON lines become the session's
 * messages, actions and status in the window; the person's messages reach
 * the runner through its private messages file; a session replaced or
 * stopped never changes the one that took its place.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";
import { type FakeProcess, fakeProcess } from "./fake-process";

const h = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	listeners: new Map<string, (...args: unknown[]) => unknown>(),
	sent: [] as unknown[][],
	spawn: vi.fn(),
	openReviewRun: vi.fn(),
	runnerExists: true,
	python: "python3" as string | null,
}));
vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => unknown) => h.handlers.set(channel, fn),
		on: (channel: string, fn: (...args: unknown[]) => unknown) => h.listeners.set(channel, fn),
	},
}));
vi.mock("node:child_process", () => ({ spawn: (...args: unknown[]) => h.spawn(...args) }));
vi.mock("node:fs", async (importOriginal) => {
	const real = await importOriginal<typeof import("node:fs")>();
	const existsSync = (p: string) =>
		String(p).endsWith("pair_programming_runner.py") ? h.runnerExists : real.existsSync(p);
	return { ...real, default: { ...real, existsSync }, existsSync };
});
vi.mock("../../project-store", () => ({
	projectStore: {
		getProject: (id: string) => (id.startsWith("p") ? { id, path: `/work/${id}` } : undefined),
	},
}));
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => h.python }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));
vi.mock("../../generated-review/review-run", () => ({
	openReviewRun: (...args: unknown[]) => h.openReviewRun(...args),
}));
vi.mock("../utils", () => ({
	safeSendToRenderer: (_win: unknown, ...args: unknown[]) => h.sent.push(args),
}));

import { registerPairProgrammingHandlers } from "../pair-programming-handlers";

interface Session {
	id: string;
	status: string;
	messages: Array<{ role: string; content: string; isQuestion?: boolean }>;
	aiActions: Array<Record<string, unknown>>;
}

const runs: FakeProcess[] = [];
const review = () => ({
	root: "/work/p1/.workpilot/worktrees/tasks/001-pair",
	finish: vi.fn(async () => ({ committed: true, branch: "workpilot/001-pair" })),
	abandon: vi.fn(async () => undefined),
});
let currentReview = review();

async function start(projectId = "p1", goal = "Add JWT auth") {
	h.spawn.mockImplementationOnce(() => {
		const proc = fakeProcess({ hang: true });
		runs.push(proc);
		return proc;
	});
	return (await h.handlers.get(IPC_CHANNELS.PAIR_PROGRAMMING_START)?.(
		{},
		{ projectId, goal, devScope: "front", aiScope: "API" },
	)) as { success: boolean; data?: Session; error?: string };
}
async function session(projectId = "p1"): Promise<Session | null> {
	const handler = h.handlers.get(IPC_CHANNELS.PAIR_PROGRAMMING_GET_SESSION);
	if (!handler) throw new Error("no session handler");
	return ((await handler({}, projectId)) as { data: Session | null }).data;
}
const say = (proc: FakeProcess, ...events: unknown[]) =>
	proc.stdout.emit(
		"data",
		Buffer.from(events.map((e) => (typeof e === "string" ? e : JSON.stringify(e))).join("\n") + "\n"),
	);
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
const argOf = (args: string[], flag: string) => args[args.indexOf(flag) + 1];

beforeEach(async () => {
	h.handlers.clear();
	h.listeners.clear();
	h.sent.length = 0;
	h.spawn.mockReset();
	h.runnerExists = true;
	h.python = "python3";
	currentReview = review();
	h.openReviewRun.mockReset().mockImplementation(async () => currentReview);
	runs.length = 0;
	registerPairProgrammingHandlers(() => null);
	// No session is left over from an earlier test.
	for (const id of ["p1", "p2"]) {
		await h.handlers.get(IPC_CHANNELS.PAIR_PROGRAMMING_STOP)?.({}, id, "s");
	}
	h.sent.length = 0;
});

describe("start", () => {
	it("refuses an unknown project and a missing runner", async () => {
		await expect(start("nope")).resolves.toEqual({ success: false, error: "Project not found" });
		h.runnerExists = false;
		const out = await start();
		expect(out.success).toBe(false);
		expect(out.error).toMatch(/^Runner not found: .*pair_programming_runner\.py$/);
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("passes the session to the runner with a private messages file", async () => {
		h.python = null;
		const out = await start("p1", `  ${"word ".repeat(20)} `);
		expect(out.success).toBe(true);
		expect(out.data).toMatchObject({ projectId: "p1", status: "planning", messages: [], aiActions: [] });
		const [python, args, options] = h.spawn.mock.calls[0];
		expect(python).toBe("python3");
		expect(argOf(args, "--project-dir")).toBe(currentReview.root);
		expect(argOf(args, "--session-id")).toBe(out.data?.id);
		expect(argOf(args, "--dev-scope")).toBe("front");
		expect(options.env).toEqual({ RUNNER: "1" });
		const file = argOf(args, "--messages-file");
		expect(JSON.parse(readFileSync(file, "utf-8"))).toEqual({ pending: [] });
		expect(h.openReviewRun.mock.calls[0][2]).toBe(`${"word ".repeat(10).trim()}…`);
	});

	it("names an empty goal's card and reports a refusal that is not an Error", async () => {
		await start("p1", "   ");
		expect(h.openReviewRun.mock.calls[0][2]).toBe("session");
		h.openReviewRun.mockRejectedValueOnce("no git");
		await expect(start("p2")).resolves.toEqual({ success: false, error: "no git" });
	});

	it("stops the project's running session before starting another", async () => {
		await start();
		await start();
		expect(runs[0].signals).toEqual(["SIGTERM"]);
		runs[0].finish(1);
		await flush();
		// The replaced session's exit says nothing about the new one.
		expect((await session())?.status).toBe("planning");
		expect(h.sent.filter((s) => s[0] === IPC_CHANNELS.PAIR_PROGRAMMING_STATUS)).toEqual([]);
	});
});

describe("runner events", () => {
	it("keeps the session's status and forwards it", async () => {
		await start();
		say(
			runs[0],
			{ type: "status", status: "active", message: "Coding" },
			{ type: "status", status: "thinking", message: "Hmm" },
		);
		expect((await session())?.status).toBe("active");
		expect(h.sent).toEqual([
			[IPC_CHANNELS.PAIR_PROGRAMMING_STATUS, "p1", "active", "Coding"],
			[IPC_CHANNELS.PAIR_PROGRAMMING_STATUS, "p1", "thinking", "Hmm"],
		]);
	});

	it("joins streamed text into one AI message until the person speaks", async () => {
		await start();
		say(runs[0], { type: "stream", content: "Hel" });
		say(runs[0], { type: "stream", content: "lo" });
		h.listeners.get(IPC_CHANNELS.PAIR_PROGRAMMING_SEND_MESSAGE)?.({}, "p1", "s", "Use RS256");
		say(runs[0], { type: "stream", content: "OK" });
		expect((await session())?.messages.map((m) => [m.role, m.content])).toEqual([
			["ai", "Hello"],
			["user", "Use RS256"],
			["ai", "OK"],
		]);
		const file = argOf(h.spawn.mock.calls[0][1], "--messages-file");
		expect(JSON.parse(readFileSync(file, "utf-8")).pending).toMatchObject([{ content: "Use RS256" }]);
	});

	it("records actions, questions, conflicts, the end and errors", async () => {
		await start();
		say(
			runs[0],
			{ type: "action", action_type: "edit", description: "Edit auth.py", file_path: "auth.py", timestamp: "T" },
			{ type: "action", action_type: "run", description: "Run tests" },
			{ type: "question", content: "Which algorithm?" },
			{ type: "conflict", file_path: "auth.py", message: "You edit it too" },
			{ type: "unknown" },
			{ type: "done", summary: "Done" },
		);
		let current = await session();
		expect(current?.aiActions).toMatchObject([
			{ actionType: "edit", filePath: "auth.py", timestamp: "T", status: "completed" },
			{ actionType: "run", filePath: undefined },
		]);
		expect(current?.messages.at(-1)).toMatchObject({ isQuestion: true, content: "Which algorithm?" });
		expect(current?.status).toBe("completed");
		say(runs[0], { type: "error", message: "Model refused" });
		current = await session();
		expect(current?.status).toBe("error");
		expect(h.sent.map((s) => s[0])).toEqual([
			IPC_CHANNELS.PAIR_PROGRAMMING_AI_ACTION,
			IPC_CHANNELS.PAIR_PROGRAMMING_AI_ACTION,
			IPC_CHANNELS.PAIR_PROGRAMMING_STREAM_CHUNK,
			IPC_CHANNELS.PAIR_PROGRAMMING_CONFLICT,
			IPC_CHANNELS.PAIR_PROGRAMMING_STREAM_CHUNK,
			IPC_CHANNELS.PAIR_PROGRAMMING_COMPLETE,
			IPC_CHANNELS.PAIR_PROGRAMMING_ERROR,
		]);
		expect(h.sent[3]).toEqual([IPC_CHANNELS.PAIR_PROGRAMMING_CONFLICT, "p1", "auth.py", "You edit it too"]);
	});

	it("forwards other output as text and waits for the rest of a split line", async () => {
		await start();
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		runs[0].stdout.emit("data", Buffer.from('debug: loading\n\n{"type":"stream",'));
		runs[0].stderr.emit("data", Buffer.from("  \n"));
		runs[0].stderr.emit("data", Buffer.from("warning"));
		runs[0].stdout.emit("data", Buffer.from('"content":"x"}\n'));
		expect(error).toHaveBeenCalledTimes(1);
		error.mockRestore();
		expect(h.sent).toEqual([
			[IPC_CHANNELS.PAIR_PROGRAMMING_STREAM_CHUNK, "p1", { type: "stream", content: "debug: loading\n" }],
			[IPC_CHANNELS.PAIR_PROGRAMMING_STREAM_CHUNK, "p1", { type: "stream", content: "x" }],
		]);
	});
});

describe("end of a session", () => {
	it("marks a failed exit and shows no card when nothing was committed", async () => {
		currentReview.finish.mockResolvedValueOnce({ committed: false, branch: "" });
		await start();
		runs[0].finish(2);
		await flush();
		expect((await session())?.status).toBe("error");
		expect(h.sent).toEqual([
			[IPC_CHANNELS.PAIR_PROGRAMMING_STATUS, "p1", "error", ""],
			[IPC_CHANNELS.PAIR_PROGRAMMING_REVIEW, "p1", null],
		]);
	});

	it("says where the work is when the commit fails with a value that is not an Error", async () => {
		currentReview.finish.mockRejectedValueOnce("locked");
		await start();
		runs[0].finish(0);
		await flush();
		expect((await session())?.status).toBe("completed");
		expect(h.sent.at(-1)?.[2]).toBe(
			`The AI's changes could not be committed on the review branch; they are still in ${currentReview.root}. locked`,
		);
	});

	it("commits once even when the runner also fails to start", async () => {
		await start();
		runs[0].emit("error", new Error("ENOENT"));
		runs[0].finish(1);
		await flush();
		expect(currentReview.abandon).toHaveBeenCalledTimes(1);
		expect(currentReview.finish).not.toHaveBeenCalled();
		currentReview.abandon.mockRejectedValueOnce(new Error("busy"));
		await start("p2");
		runs[1].emit("error", new Error("ENOENT"));
		await flush();
		expect(h.sent).toContainEqual([IPC_CHANNELS.PAIR_PROGRAMMING_ERROR, "p2", "ENOENT"]);
	});

	it("stops on request, and refuses when no session runs", async () => {
		await expect(
			h.handlers.get(IPC_CHANNELS.PAIR_PROGRAMMING_STOP)?.({}, "p1", "s"),
		).resolves.toEqual({ success: false, error: "No active session" });
		await start();
		await expect(
			h.handlers.get(IPC_CHANNELS.PAIR_PROGRAMMING_STOP)?.({}, "p1", "s"),
		).resolves.toEqual({ success: true });
		expect(runs[0].signals).toEqual(["SIGTERM"]);
		expect(await session()).toBeNull();
		runs[0].finish(null);
		await flush();
		expect(h.sent.filter((s) => s[0] === IPC_CHANNELS.PAIR_PROGRAMMING_STATUS)).toEqual([
			[IPC_CHANNELS.PAIR_PROGRAMMING_STATUS, "p1", "completed", "Session stopped by user."],
		]);
	});
});

describe("messages", () => {
	it("ignores a message without a session, and a messages file it cannot read", async () => {
		h.listeners.get(IPC_CHANNELS.PAIR_PROGRAMMING_SEND_MESSAGE)?.({}, "p1", "s", "hi");
		expect(await session()).toBeNull();
		await start();
		const file = argOf(h.spawn.mock.calls[0][1], "--messages-file");
		writeFileSync(file, "{broken", "utf-8");
		h.listeners.get(IPC_CHANNELS.PAIR_PROGRAMMING_SEND_MESSAGE)?.({}, "p1", "s", "hi");
		expect(readFileSync(file, "utf-8")).toBe("{broken");
		expect((await session())?.messages).toMatchObject([{ role: "user", content: "hi" }]);
		writeFileSync(file, "{}", "utf-8");
		h.listeners.get(IPC_CHANNELS.PAIR_PROGRAMMING_SEND_MESSAGE)?.({}, "p1", "s", "again");
		expect(JSON.parse(readFileSync(file, "utf-8")).pending).toMatchObject([{ content: "again" }]);
	});
});
