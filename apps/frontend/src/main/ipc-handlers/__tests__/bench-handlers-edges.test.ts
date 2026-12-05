/**
 * The repo bench handlers at their edges: the settings read from the
 * environment, what the renderer may not send, a runner that cannot start or
 * answers wrong, the runs and results read back from disk, builds that fail
 * to start or end twice, and the discards of runs this app does not drive.
 */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import os, { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import type { BenchManifest, BenchStatus } from "../../../shared/types";

type Answer = Record<string, unknown> | null;

const state = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	runs: [] as Array<{ args: string[]; env: Record<string, string>; cwd: string }>,
	reply: (_args: string[]): Answer => ({ error: "no reply set" }),
	tasks: [] as unknown[],
	projects: new Map<string, unknown>(),
	packaged: false,
	pythonEnv: { PYTHONPATH: "/bundled" } as Record<string, string | undefined>,
	readyPythonPath: vi.fn(async (): Promise<string | null> => "python3"),
	debug: vi.fn(),
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return state.packaged;
		},
		getAppPath: () => "/app/frontend",
	},
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(channel, fn),
	},
}));
// The runner answers what `state.reply` says: `throw` is thrown by spawn
// itself, `fail` is the process's error event, `stderr` is written there too.
vi.mock("node:child_process", () => ({
	spawn: (_command: string, args: string[], options: { env: Record<string, string>; cwd: string }) => {
		state.runs.push({ args, env: options.env, cwd: options.cwd });
		const answer = state.reply(args);
		if (answer && "throw" in answer) throw answer.throw;
		const child = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			stderr: new PassThrough(),
		});
		queueMicrotask(() => {
			if (answer && "fail" in answer) {
				child.emit("error", new Error(String(answer.fail)));
				return;
			}
			if (answer && "stderr" in answer) child.stderr.write(String(answer.stderr));
			child.stdout.write(`${JSON.stringify(answer)}\n`);
			child.stdout.end();
			setImmediate(() => child.emit("close", 0));
		});
		return child;
	},
}));
vi.mock("../../project-store", () => ({
	projectStore: {
		getProject: (id: string) => state.projects.get(id),
		getTasks: () => state.tasks,
	},
}));
vi.mock("../../python-env-manager", () => ({
	pythonEnvManager: { getPythonEnv: () => state.pythonEnv },
}));
vi.mock("../../utils/ensure-python", () => ({ readyPythonPath: state.readyPythonPath }));
vi.mock("../../python-detector", () => ({ parsePythonCommand: (p: string) => [p, []] }));
vi.mock("../../env-utils", () => ({ getAugmentedEnv: () => ({ PATH: "/usr/bin" }) }));
vi.mock("../../app-logger", () => ({ appLog: { debug: state.debug, warn: vi.fn() } }));

const dataDir = mkdtempSync(path.join(tmpdir(), "bench-edges-data-"));
const projectDir = mkdtempSync(path.join(tmpdir(), "bench-edges-project-"));
process.env.WORKPILOT_DATA_DIR = dataDir;
process.env.WORKPILOT_BENCH_CONCURRENCY = "2";
state.projects.set("p1", { id: "p1", path: projectDir });

import {
	benchRoot,
	concurrency,
	parseRunnerOutput,
	registerBenchHandlers,
	sanitizeCommits,
	sanitizeEngines,
} from "../bench-handlers";

class FakeAgentManager extends EventEmitter {
	running = new Set<string>();
	started: string[] = [];
	halted: string[] = [];
	failNextStart = false;
	isRunning(id: string) {
		return this.running.has(id);
	}
	async startTaskExecution(taskId: string) {
		if (this.failNextStart) {
			this.failNextStart = false;
			throw new Error("spawn failed");
		}
		this.started.push(taskId);
		this.running.add(taskId);
	}
	haltTask(id: string) {
		this.halted.push(id);
		this.end(id, null);
		return true;
	}
	end(id: string, code: number | null) {
		this.running.delete(id);
		this.emit("exit", id, code);
	}
}

const agents = new FakeAgentManager();
registerBenchHandlers(agents as never, () => ({ webContents: { send: () => undefined } }) as never);

type Result<T> = { success: boolean; error?: string; data?: T };
const call = <T>(channel: string, ...args: unknown[]) =>
	state.handlers.get(channel)?.({}, ...args) as Promise<Result<T>>;
const status = () => call<BenchStatus>(IPC_CHANNELS.BENCH_STATUS, "p1");

const ENGINE = { provider: "anthropic", model: "model-a", effort: "high" };
const PAST_RUN = "20200101T000000-abcdef";

function finished(...ids: string[]) {
	const updatedAt = new Date().toISOString();
	state.tasks = ids.map((specId) => ({ id: specId, specId, title: `Card ${specId}`, status: "done", updatedAt }));
}

/** The runner as the backend answers; `errors` answers one call of a command with an error. */
function backend(builds: number, errors: Record<string, string> = {}) {
	let manifest: BenchManifest | null = null;
	return (args: string[]): Answer => {
		const command = args[1];
		if (errors[command]) {
			const error = errors[command];
			delete errors[command];
			return { error };
		}
		const runId = args[args.indexOf("--run-id") + 1];
		if (command === "prepare") {
			manifest = {
				runId,
				createdAt: "now",
				phase: "running",
				engines: [{ ...ENGINE, id: "v1" }],
				cases: [{ caseId: "001-a", status: "ready" }],
				builds: Array.from({ length: builds }, (_, i) => ({
					id: `b${i + 1}`,
					caseId: "001-a",
					engineId: "v1",
					taskId: `bench-${runId.toLowerCase()}-b${i + 1}`,
					copy: path.join(benchRoot(), "k", "r", "builds", `b${i + 1}`),
					state: "pending" as const,
				})),
			} as BenchManifest;
			return { data: manifest };
		}
		if (command === "judge" && manifest) {
			const build = manifest.builds.find((b) => b.id === args[args.indexOf("--build") + 1]);
			if (build) build.state = "judged";
			if (manifest.builds.every((b) => b.state !== "pending")) manifest.phase = "done";
			return { data: manifest };
		}
		return { data: { runId, phase: "discarded" } };
	};
}

async function tick(ms: number) {
	const step = 50;
	for (let elapsed = 0; elapsed <= ms; elapsed += step) {
		for (let i = 0; i < 4; i++) await new Promise((resolve) => setImmediate(resolve));
		await vi.advanceTimersByTimeAsync(Math.min(step, ms - elapsed) || 0);
	}
}

const judged = () =>
	state.runs
		.filter((r) => r.args[1] === "judge")
		.map((r) => [r.args[r.args.indexOf("--build") + 1], r.args[r.args.indexOf("--outcome") + 1]]);

/** Discards the run still going, whatever happened to it. */
async function discardActive() {
	const runId = (await status()).data?.activeRunId;
	if (!runId) return;
	const done = call(IPC_CHANNELS.BENCH_DISCARD, "p1", runId);
	await tick(3000);
	await done;
}

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
	state.runs = [];
	agents.started = [];
	agents.halted = [];
	agents.running.clear();
	state.readyPythonPath.mockImplementation(async () => "python3");
});

afterEach(async () => {
	await discardActive();
	vi.useRealTimers();
	rmSync(path.join(projectDir, ".workpilot"), { recursive: true, force: true });
});

afterAll(() => {
	rmSync(dataDir, { recursive: true, force: true });
	rmSync(projectDir, { recursive: true, force: true });
});

describe("settings from the environment", () => {
	it("builds 1 to 4 at a time, 2 when nothing says how many", () => {
		const original = process.env.WORKPILOT_BENCH_CONCURRENCY;
		try {
			for (const [raw, expected] of [
				["9", 4],
				["0", 1],
				["three", 2],
			] as const) {
				process.env.WORKPILOT_BENCH_CONCURRENCY = raw;
				expect(concurrency()).toBe(expected);
			}
			delete process.env.WORKPILOT_BENCH_CONCURRENCY;
			expect(concurrency()).toBe(2);
		} finally {
			process.env.WORKPILOT_BENCH_CONCURRENCY = original;
		}
	});

	it("keeps the bench in the home folder when no data folder is set", () => {
		delete process.env.WORKPILOT_DATA_DIR;
		try {
			expect(benchRoot()).toBe(path.resolve(os.homedir(), ".workpilot", "bench"));
		} finally {
			process.env.WORKPILOT_DATA_DIR = dataDir;
		}
	});
});

describe("what the renderer may not send", () => {
	it("refuses an engine that is not an object or has no valid effort", () => {
		expect(sanitizeEngines([null])).toMatch(/object/);
		expect(sanitizeEngines(["anthropic"])).toMatch(/object/);
		expect(sanitizeEngines([{ ...ENGINE, effort: "MAX!" }])).toMatch(/effort/);
	});

	it("refuses commits that are not a map of texts, and skips a blank one", () => {
		expect(sanitizeCommits("abcdef1", ["001-a"])).toMatch(/Invalid commits/);
		expect(sanitizeCommits(["abcdef1"], ["001-a"])).toMatch(/Invalid commits/);
		expect(sanitizeCommits({ "001-a": 7 }, ["001-a"])).toMatch(/Invalid commit/);
		expect(sanitizeCommits({ "001-a": "  " }, ["001-a"])).toEqual({});
		expect(sanitizeCommits(null, [])).toEqual({});
	});

	it("reads no answer from a JSON line with neither data nor error", () => {
		expect(parseRunnerOutput('{"progress": 1}\n{ broken')).toEqual({
			error: "The bench runner gave no answer",
		});
	});

	it("refuses a project id that is not one, or a project it does not know", async () => {
		expect(await call(IPC_CHANNELS.BENCH_STATUS, 42)).toEqual({
			success: false,
			error: "projectId is required",
		});
		expect((await call(IPC_CHANNELS.BENCH_STATUS, "nope")).error).toBe("Project not found");
		expect((await call(IPC_CHANNELS.BENCH_CANDIDATES, "")).error).toBe("projectId is required");
		expect((await call(IPC_CHANNELS.BENCH_DISCARD, "nope", PAST_RUN)).error).toBe("Project not found");
	});

	it("refuses a run with a bad engine or bad commits before starting anything", async () => {
		finished("001-a");
		expect((await call(IPC_CHANNELS.BENCH_START, "p1", ["001-a"], [{}], {})).error).toMatch(/provider/);
		expect((await call(IPC_CHANNELS.BENCH_START, "p1", ["001-a"], [ENGINE], { "002-b": "abcdef1" })).error).toMatch(
			/not chosen/,
		);
		expect(state.runs).toHaveLength(0);
	});
});

describe("the runner", () => {
	it("lists no candidate without a finished card, and refuses a card discovery did not describe", async () => {
		state.tasks = [];
		expect(await call(IPC_CHANNELS.BENCH_CANDIDATES, "p1")).toEqual({ success: true, data: [] });
		expect(state.runs).toHaveLength(0);
		finished("001-a");
		state.reply = () => ({ data: {} });
		const listed = await call<Array<{ case: unknown }>>(IPC_CHANNELS.BENCH_CANDIDATES, "p1");
		expect(listed.data?.[0].case).toEqual({ caseId: "001-a", status: "refused" });
	});

	it("says why it could not run: no Python, no process, or its own error", async () => {
		finished("001-a");
		state.readyPythonPath.mockResolvedValueOnce(null);
		expect((await call(IPC_CHANNELS.BENCH_CANDIDATES, "p1")).error).toBe("Python environment not ready");

		state.reply = () => ({ throw: new Error("spawn python3 ENOENT") });
		expect((await call(IPC_CHANNELS.BENCH_CANDIDATES, "p1")).error).toBe("spawn python3 ENOENT");
		state.reply = () => ({ throw: "odd" });
		expect((await call(IPC_CHANNELS.BENCH_CANDIDATES, "p1")).error).toBe("Failed to start");
		state.reply = () => ({ fail: "EACCES" });
		expect((await call(IPC_CHANNELS.BENCH_CANDIDATES, "p1")).error).toBe("EACCES");
		state.reply = () => ({ error: "not a git repository" });
		expect((await call(IPC_CHANNELS.BENCH_CANDIDATES, "p1")).error).toBe("not a git repository");
	});

	it("logs what the runner writes to its error output", async () => {
		finished("001-a");
		state.reply = () => ({ stderr: "calibrating 001-a\n", data: { cases: [] } });
		await call(IPC_CHANNELS.BENCH_CANDIDATES, "p1");
		expect(state.debug).toHaveBeenCalledWith("[BENCH]", "calibrating 001-a");
	});

	it("runs the backend shipped with a packaged app, with only it on the Python path", async () => {
		finished("001-a");
		state.reply = () => ({ data: { cases: [] } });
		state.packaged = true;
		state.pythonEnv = {};
		const original = process.resourcesPath;
		Object.defineProperty(process, "resourcesPath", { value: "/opt/app/resources", configurable: true });
		try {
			await call(IPC_CHANNELS.BENCH_CANDIDATES, "p1");
			const backendDir = path.resolve("/opt/app/resources", "backend");
			expect(state.runs[0].cwd).toBe(backendDir);
			expect(state.runs[0].env.PYTHONPATH).toBe(backendDir);
		} finally {
			Object.defineProperty(process, "resourcesPath", { value: original, configurable: true });
			state.packaged = false;
			state.pythonEnv = { PYTHONPATH: "/bundled" };
		}
	});
});

describe("runs and results read back", () => {
	const runs = () => path.join(projectDir, ".workpilot", "bench", "runs");

	it("lists the well-formed runs, newest first, and marks the ones no one drives", async () => {
		expect((await status()).data?.runs).toEqual([]);
		mkdirSync(runs(), { recursive: true });
		const manifest = (runId: string, phase: string) =>
			JSON.stringify({ runId, phase, cases: [], builds: [{ id: "b1", copy: "/somewhere/b1" }] });
		writeFileSync(path.join(runs(), "20261201T100000-aaaaaa.json"), manifest("20261201T100000-aaaaaa", "running"));
		writeFileSync(path.join(runs(), "20261202T100000-bbbbbb.json"), manifest("20261202T100000-bbbbbb", "done"));
		writeFileSync(
			path.join(runs(), "20261203T100000-cccccc.json"),
			manifest("20261203T100000-cccccc", "calibrating"),
		);
		writeFileSync(path.join(runs(), "20261204T100000-dddddd.json"), "{ broken");
		writeFileSync(path.join(runs(), "20261205T100000-eeeeee.json"), JSON.stringify({ builds: "none" }));
		writeFileSync(path.join(runs(), "notes.json"), manifest("notes", "done"));
		writeFileSync(path.join(runs(), "20261206T100000-ffffff.txt"), "x");
		const listed = (await status()).data?.runs ?? [];
		expect(listed.map((run) => [run.runId, run.stale])).toEqual([
			["20261203T100000-cccccc", true],
			["20261202T100000-bbbbbb", false],
			["20261201T100000-aaaaaa", true],
		]);
		expect(listed[0].builds[0].copy).toBe("");
	});

	it("reads the table and recommendations, and nothing from what is not one", async () => {
		const results = path.join(projectDir, ".workpilot", "bench", "results.json");
		mkdirSync(path.dirname(results), { recursive: true });
		writeFileSync(results, JSON.stringify({ table: [{ engineId: "v1" }], recommendations: { best: "v1" } }));
		expect((await status()).data).toMatchObject({
			table: [{ engineId: "v1" }],
			recommendations: { best: "v1" },
		});
		writeFileSync(results, JSON.stringify({ table: "v1", recommendations: ["v1"] }));
		expect((await status()).data).toMatchObject({ table: [], recommendations: {} });
	});
});

describe("starting a run", () => {
	it("passes the commits the person gave, and ends when the preparation fails", async () => {
		finished("001-a");
		state.reply = backend(1, { prepare: "no commit before this card" });
		const started = await call(IPC_CHANNELS.BENCH_START, "p1", ["001-a"], [ENGINE], { "001-a": "abcdef1" });
		expect(started.success).toBe(true);
		await tick(10);
		const prepare = state.runs.find((r) => r.args[1] === "prepare")?.args ?? [];
		expect(JSON.parse(prepare[prepare.indexOf("--commits") + 1])).toEqual({ "001-a": "abcdef1" });
		const after = (await status()).data;
		expect(after?.activeRunId).toBeNull();
	});

	it("says the preparation failed when the runner gave no manifest", async () => {
		finished("001-a");
		state.reply = (args) => (args[1] === "prepare" ? { data: null } : { data: {} });
		await call(IPC_CHANNELS.BENCH_START, "p1", ["001-a"], [ENGINE], undefined);
		await tick(10);
		expect((await status()).data?.activeRunId).toBeNull();
		expect(state.runs.find((r) => r.args[1] === "prepare")?.args).not.toContain("--commits");
	});

	it("ends at once when no build is left to run", async () => {
		finished("001-a");
		state.reply = backend(0);
		await call(IPC_CHANNELS.BENCH_START, "p1", ["001-a"], [ENGINE], {});
		await tick(10);
		expect((await status()).data?.activeRunId).toBeNull();
		expect(agents.started).toHaveLength(0);
	});
});

describe("builds", () => {
	it("judges a build that did not start, ignores other tasks, and counts each exit once", async () => {
		finished("001-a");
		state.reply = backend(3, { judge: "judge broke" });
		agents.failNextStart = true;
		await call(IPC_CHANNELS.BENCH_START, "p1", ["001-a"], [ENGINE], {});
		await tick(3500);
		// b1 failed to start; b2 and b3 run.
		expect(agents.started).toHaveLength(2);
		expect(judged()).toEqual([["b1", "not-started"]]);
		// The judge's own failure is shown, and the run goes on.
		expect((await status()).data?.error).toBe("judge broke");
		const [b2, b3] = agents.started;

		// Events of a board task are not the bench's.
		agents.emit("exit", "task-123", 0);
		agents.emit("error", "task-123");
		agents.emit("sdk-rate-limit", {});
		agents.emit("sdk-rate-limit", { taskId: "task-123" });
		// An error while the build still runs is not an end.
		agents.emit("error", b2);
		await tick(2100);
		expect(judged()).toHaveLength(1);
		expect(agents.halted).toEqual([]);

		// The build's process is gone after its error: it never started.
		agents.running.delete(b2);
		agents.emit("error", b2);
		await tick(1100);
		expect(judged()[1]).toEqual(["b2", "not-started"]);
		// Its exit afterwards is not judged again, nor a lost sign-in after it.
		agents.end(b2, 1);
		agents.emit("auth-failure", b2);
		await tick(2100);
		expect(judged()).toHaveLength(2);

		// A lost sign-in says nothing about the model.
		agents.emit("auth-failure", b3);
		await tick(2100);
		expect(judged()[2]).toEqual(["b3", "interrupted"]);
		// b1's judgement never landed: the runner does not call the run done.
		expect((await status()).data?.running).toEqual([]);
	});

	it("keeps judging after a runner call that failed", async () => {
		finished("001-a");
		state.reply = backend(2);
		await call(IPC_CHANNELS.BENCH_START, "p1", ["001-a"], [ENGINE], {});
		await tick(1600);
		const [b1, b2] = agents.started;
		state.readyPythonPath.mockRejectedValueOnce(new Error("Python went away"));
		agents.end(b1, 0);
		await tick(2100);
		agents.end(b2, 0);
		await tick(2100);
		expect(judged()).toEqual([["b2", "ended"]]);
	});
});

describe("discarding", () => {
	it("discards a run this app does not drive, and says when the runner cannot", async () => {
		state.reply = () => ({ data: { phase: "discarded" } });
		expect((await call<BenchStatus>(IPC_CHANNELS.BENCH_DISCARD, "p1", PAST_RUN)).success).toBe(true);
		expect(state.runs[0].args).toContain(PAST_RUN);
		state.reply = () => ({ error: "no such run" });
		expect(await call(IPC_CHANNELS.BENCH_DISCARD, "p1", PAST_RUN)).toEqual({
			success: false,
			error: "no such run",
		});
	});

	it("leaves the run going when another run is discarded, and frees the project when its own discard fails", async () => {
		finished("001-a");
		state.reply = backend(1, { discard: "copy is locked" });
		await call(IPC_CHANNELS.BENCH_START, "p1", ["001-a"], [ENGINE], {});
		await tick(10);
		const runId = (await status()).data?.activeRunId;
		expect(runId).toBeTruthy();
		const other = await call(IPC_CHANNELS.BENCH_DISCARD, "p1", PAST_RUN);
		expect(other.error).toBe("copy is locked");
		expect((await status()).data?.activeRunId).toBe(runId);

		state.reply = backend(1, { discard: "copy is locked" });
		const discarding = call(IPC_CHANNELS.BENCH_DISCARD, "p1", runId);
		await tick(3000);
		expect(await discarding).toEqual({ success: false, error: "copy is locked" });
		expect((await status()).data?.activeRunId).toBeNull();
	});
});
