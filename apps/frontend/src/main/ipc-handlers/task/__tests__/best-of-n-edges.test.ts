/**
 * The best-of-N handlers when things do not go to plan: a runner that cannot
 * start, fails or answers nothing useful, builds that do not start or do not
 * stop at once, a step asked for while another one runs, and a renderer that
 * names a task the app does not know. Real state files; the runner and the
 * agent manager are fakes.
 */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../../shared/constants";
import type { BestOfNState } from "../../../../shared/types";

type Reply = Record<string, unknown> | "hold";

const state = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	runs: [] as Array<{ command: string; args: string[]; cwd: string }>,
	reply: (_command: string, _args: string[]): unknown => ({ error: "no reply set" }),
	spawnError: null as unknown,
	childError: null as Error | null,
	held: [] as Array<() => void>,
	task: undefined as unknown,
	project: undefined as unknown,
	python: "python3" as string | null,
	packaged: false,
	arbiterBroken: false,
	sent: [] as unknown[][],
	window: true,
	warn: vi.fn(),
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
		handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
			state.handlers.set(channel, fn),
	},
}));
vi.mock("node:child_process", () => ({
	spawn: (_command: string, args: string[], options: { cwd: string }) => {
		if (state.spawnError !== null) throw state.spawnError;
		const command = args[1];
		state.runs.push({ command, args, cwd: options.cwd });
		const child = Object.assign(new EventEmitter(), {
			stdout: new PassThrough(),
			stderr: new PassThrough(),
		});
		setImmediate(() => {
			if (state.childError) {
				child.emit("error", state.childError);
				return;
			}
			const reply = state.reply(command, args) as Reply;
			if (reply === "hold") {
				state.held.push(() => {
					child.stdout.write(`${JSON.stringify({ state: readStateFile() })}\n`);
					child.emit("close", 0);
				});
				return;
			}
			child.stderr.write("runner warning\n");
			child.stdout.write(`${JSON.stringify(reply)}\n`);
			setImmediate(() => child.emit("close", 0));
		});
		return child;
	},
}));
vi.mock("../shared", () => ({
	findTaskAndProject: (id: string) =>
		(state.task as { id?: string } | undefined)?.id === id
			? { task: state.task, project: state.project }
			: { task: undefined, project: undefined },
}));
vi.mock("../../../utils/ensure-python", () => ({ readyPythonPath: async () => state.python }));
vi.mock("../../../python-detector", () => ({ parsePythonCommand: (p: string) => [p, []] }));
vi.mock("../../../utils/python-runner-env", () => ({
	pythonRunnerEnv: async () => ({ PATH: "/usr/bin" }),
}));
vi.mock("../../../services/page-llm-config", () => ({
	getPageFeatureSettings: () => {
		if (state.arbiterBroken) throw new Error("settings unreadable");
		return { provider: "google", model: "model-g" };
	},
	getPageProviderEnv: () => ({}),
}));
vi.mock("../../../project-store", () => ({ projectStore: { invalidateTasksCache: vi.fn() } }));
vi.mock("../../../app-logger", () => ({ appLog: { debug: state.debug, warn: state.warn } }));

import {
	parseRunnerOutput,
	readState,
	registerBestOfNHandlers,
	sanitizeEngines,
} from "../best-of-n-handlers";

class FakeAgentManager extends EventEmitter {
	running = new Set<string>();
	failStart = new Set<string>();
	/** Builds that take one poll to stop after a halt. */
	slowStop = new Set<string>();
	isRunning(id: string) {
		return this.running.has(id);
	}
	async startTaskExecution(id: string) {
		if (this.failStart.has(id)) throw new Error("no credentials");
		this.running.add(id);
	}
	haltTask(id: string) {
		if (this.slowStop.has(id)) {
			setTimeout(() => this.running.delete(id), 100);
			return true;
		}
		this.running.delete(id);
		return true;
	}
	end(id: string, code: number | null) {
		this.running.delete(id);
		this.emit("exit", id, code);
	}
}

const ENGINES = [
	{ provider: "anthropic", model: "model-a", effort: "high" },
	{ provider: "openai", model: "model-b", effort: "medium" },
];

const agents = new FakeAgentManager();
registerBestOfNHandlers(agents as never, () =>
	state.window ? ({ webContents: { send: (...a: unknown[]) => state.sent.push(a) } } as never) : null,
);

type Result = {
	success: boolean;
	error?: string;
	data?: { state: BestOfNState | null; running: string[]; busy?: string } & unknown[];
};
const call = (channel: string, ...args: unknown[]) =>
	state.handlers.get(channel)?.({}, ...args) as Promise<Result>;

let root: string;
let specDir: string;
let spec: string;
let counter = 0;

function stateFile() {
	return path.join(specDir, "best_of_n.json");
}

function readStateFile(): BestOfNState {
	return JSON.parse(readFileSync(stateFile(), "utf-8"));
}

function writeStateFile(next: Partial<BestOfNState>) {
	writeFileSync(
		stateFile(),
		JSON.stringify({ parent: spec, createdAt: "x", variants: [], ...next }),
	);
}

function variant(index: number, specId = `${spec}-bon${index}`) {
	return { index, specId, engine: ENGINES[0] as never, exitCode: null };
}

const settle = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
	counter += 1;
	spec = `10${counter}-edges`;
	root = mkdtempSync(path.join(tmpdir(), "bon-edges-"));
	specDir = path.join(root, ".workpilot", "specs", spec);
	mkdirSync(specDir, { recursive: true });
	state.project = { id: "p1", path: root, autoBuildPath: "" };
	state.task = { id: spec, specId: spec };
	state.runs = [];
	state.sent = [];
	state.held = [];
	state.spawnError = null;
	state.childError = null;
	state.python = "python3";
	state.packaged = false;
	state.arbiterBroken = false;
	state.window = true;
	state.warn.mockClear();
	state.debug.mockClear();
	state.reply = () => ({ error: "no reply set" });
	agents.running.clear();
	agents.failStart.clear();
	agents.slowStop.clear();
});

afterEach(async () => {
	vi.useRealTimers();
	// Let a ranking a test set off answer before its folder goes.
	await settle();
	rmSync(root, { recursive: true, force: true });
});

describe("what the renderer and the runner hand over", () => {
	it("refuses a variant that is not an object or has no valid effort", () => {
		expect(sanitizeEngines([null, ENGINES[1]])).toBe("Each variant must be an object");
		expect(sanitizeEngines([{ ...ENGINES[0], effort: "Very High" }, ENGINES[1]])).toBe(
			"A variant has no valid effort",
		);
	});

	it("keeps only the runner's own JSON line", () => {
		expect(parseRunnerOutput('{"metrics": [{"month": "2026-11"}]}')).toEqual({
			metrics: [{ month: "2026-11" }],
		});
		expect(parseRunnerOutput('{"other": true}\n{ broken')).toEqual({
			error: "The best-of-N runner gave no answer",
		});
	});

	it("reads no state from a file that is not one", () => {
		writeFileSync(stateFile(), "null");
		expect(readState(specDir)).toBeNull();
		writeFileSync(stateFile(), '{"variants": 3}');
		expect(readState(specDir)).toBeNull();
	});
});

describe("the runner", () => {
	it("runs from the packaged backend once the app is packaged", async () => {
		state.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: "/opt/wp/resources", configurable: true });
		state.reply = () => ({ metrics: [] });
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_ARBITER_METRICS, spec)).toEqual({
			success: true,
			data: [],
		});
		expect(state.runs[0].cwd).toBe(path.resolve("/opt/wp/resources", "backend"));
		// The task's spec folder under the default specs dir.
		expect(state.runs[0].args).toEqual(expect.arrayContaining(["--spec-dir", specDir]));
	});

	it("reports a Python that is not ready, a runner that cannot start or that fails", async () => {
		state.python = null;
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_ARBITER_METRICS, spec)).toEqual({
			success: false,
			error: "Python environment not ready",
		});
		state.python = "python3";

		state.spawnError = new Error("spawn python3 ENOENT");
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_ARBITER_METRICS, spec)).toEqual({
			success: false,
			error: "spawn python3 ENOENT",
		});
		state.spawnError = "refused";
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_ARBITER_METRICS, spec)).toEqual({
			success: false,
			error: "Failed to start",
		});
		state.spawnError = null;

		state.childError = new Error("killed");
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_ARBITER_METRICS, spec)).toEqual({
			success: false,
			error: "killed",
		});
		state.childError = null;

		// A state where metrics were asked for: an empty track record.
		state.reply = () => ({ state: { variants: [] } });
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_ARBITER_METRICS, spec)).toEqual({
			success: true,
			data: [],
		});
		expect(state.debug).toHaveBeenCalledWith("[BEST_OF_N]", "runner warning");
	});
});

describe("a task the app does not know", () => {
	it("is refused by every channel", async () => {
		const channels = [
			IPC_CHANNELS.TASK_BEST_OF_N_START,
			IPC_CHANNELS.TASK_BEST_OF_N_STATUS,
			IPC_CHANNELS.TASK_BEST_OF_N_RANK,
			IPC_CHANNELS.TASK_BEST_OF_N_ARBITRATE,
			IPC_CHANNELS.TASK_BEST_OF_N_CHALLENGE,
			IPC_CHANNELS.TASK_BEST_OF_N_ARBITER_METRICS,
			IPC_CHANNELS.TASK_BEST_OF_N_ADOPT,
			IPC_CHANNELS.TASK_BEST_OF_N_DISCARD,
		];
		for (const channel of channels) {
			expect(await call(channel, "nope", ENGINES)).toEqual({ success: false, error: "Task not found" });
			expect(await call(channel, 42, ENGINES)).toEqual({ success: false, error: "taskId is required" });
			expect(await call(channel, "", ENGINES)).toEqual({ success: false, error: "taskId is required" });
		}
		expect(state.runs).toEqual([]);
	});
});

describe("starting a run", () => {
	it("refuses engines the runner would not accept", async () => {
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_START, spec, "all")).toEqual({
			success: false,
			error: "The variants must be a list",
		});
	});

	it("says the setup failed when the runner gives no state", async () => {
		state.reply = () => ({ metrics: [] });
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_START, spec, ENGINES)).toEqual({
			success: false,
			error: "Setup failed",
		});
	});

	it("skips a variant name it does not trust, and ranks at once when no build could start", async () => {
		state.reply = (command) => {
			if (command === "prepare") {
				const prepared = {
					parent: spec,
					phase: "running",
					createdAt: "x",
					variants: [variant(1), variant(2, "../../escape")],
				};
				writeFileSync(stateFile(), JSON.stringify(prepared));
				return { state: prepared };
			}
			const ranked = { ...readStateFile(), phase: "ranked" };
			writeFileSync(stateFile(), JSON.stringify(ranked));
			return { state: ranked };
		};
		agents.failStart.add(`${spec}-bon1`);

		const result = await call(IPC_CHANNELS.TASK_BEST_OF_N_START, spec, ENGINES);
		expect(result.success).toBe(true);
		expect(state.warn).toHaveBeenCalledWith(
			"[BEST_OF_N] a variant did not start:",
			expect.any(Error),
		);
		await settle();
		expect(state.runs.map((r) => r.command)).toEqual(["prepare", "rank"]);
		expect(readStateFile().variants[0].exitCode).toBe(-1);
		expect(readStateFile().phase).toBe("ranked");
	});

	it("does not rank when the run is no longer running after its builds failed to start", async () => {
		state.reply = () => {
			const prepared = { parent: spec, phase: "ranked", createdAt: "x", variants: [variant(1)] };
			writeFileSync(stateFile(), JSON.stringify(prepared));
			return { state: prepared };
		};
		agents.failStart.add(`${spec}-bon1`);
		state.window = false;
		expect((await call(IPC_CHANNELS.TASK_BEST_OF_N_START, spec, ENGINES)).success).toBe(true);
		await settle();
		expect(state.runs.map((r) => r.command)).toEqual(["prepare"]);
		expect(state.sent).toEqual([]);
	});
});

describe("builds that end", () => {
	async function startOne() {
		state.reply = (command) => {
			if (command === "prepare") {
				const prepared = { parent: spec, phase: "running", createdAt: "x", variants: [variant(1)] };
				writeFileSync(stateFile(), JSON.stringify(prepared));
				return { state: prepared };
			}
			return { state: { parent: spec, phase: "ranked", createdAt: "x", variants: [] } };
		};
		expect((await call(IPC_CHANNELS.TASK_BEST_OF_N_START, spec, ENGINES)).success).toBe(true);
	}

	it("record an exit with no code as a failure", async () => {
		await startOne();
		// A board task's exit is not a variant's.
		agents.end(spec, 0);
		expect(readStateFile().variants[0].exitCode).toBeNull();
		agents.end(`${spec}-bon1`, null);
		expect(readStateFile().variants[0].exitCode).toBe(-1);
	});

	it("keep the first exit code of a variant", async () => {
		await startOne();
		const ended = readStateFile();
		ended.variants[0].exitCode = 3;
		writeFileSync(stateFile(), JSON.stringify(ended));
		agents.end(`${spec}-bon1`, 0);
		expect(readStateFile().variants[0].exitCode).toBe(3);
	});

	it("count a build that could not start, once it is still not running a second later", async () => {
		await startOne();
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		// Not a variant: nothing happens.
		agents.emit("error", spec);
		// Still running a second later: it started after all.
		agents.emit("error", `${spec}-bon1`);
		await vi.advanceTimersByTimeAsync(1000);
		expect(readStateFile().variants[0].exitCode).toBeNull();

		agents.running.delete(`${spec}-bon1`);
		agents.emit("error", `${spec}-bon1`);
		await vi.advanceTimersByTimeAsync(1000);
		expect(readStateFile().variants[0].exitCode).toBe(-1);
	});
});

describe("asking for a step", () => {
	function ranked(extra: Partial<BestOfNState> = {}) {
		writeStateFile({ phase: "ranked", variants: [variant(1), variant(2)], ...extra });
	}

	it("ranks on demand, and refuses while builds are going", async () => {
		state.reply = () => ({ state: { ...readStateFile(), phase: "ranked" } });
		writeStateFile({ phase: "running", variants: [variant(1), variant(2)] });
		const done = await call(IPC_CHANNELS.TASK_BEST_OF_N_RANK, spec);
		expect(done.success).toBe(true);
		expect(state.runs.map((r) => r.command)).toEqual(["rank"]);

		// A second task, with its builds going.
		const other = `${spec}-b`;
		state.task = { id: other, specId: other };
		mkdirSync(path.join(root, ".workpilot", "specs", other), { recursive: true });
		state.reply = (command) =>
			command === "prepare"
				? { state: { parent: other, phase: "running", createdAt: "x", variants: [variant(1, `${other}-bon1`)] } }
				: { error: "unexpected" };
		await call(IPC_CHANNELS.TASK_BEST_OF_N_START, other, ENGINES);
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_RANK, other)).toEqual({
			success: false,
			error: "Wait for every variant to end",
		});
	});

	it("refuses a second step while the arbiter is asked, then says what the runner said", async () => {
		ranked();
		state.reply = (command) => (command === "arbitrate" ? "hold" : { error: "challenge failed" });
		const first = call(IPC_CHANNELS.TASK_BEST_OF_N_ARBITRATE, spec);
		await settle();
		expect(state.held).toHaveLength(1);

		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_ARBITRATE, spec)).toEqual({
			success: false,
			error: "Wait for the current step to end",
		});
		ranked({ arbiter: { status: "done" } as never });
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_CHALLENGE, spec, "Why?")).toEqual({
			success: false,
			error: "Wait for the current step to end",
		});
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_DISCARD, spec)).toEqual({
			success: false,
			error: "Wait for the current step to end",
		});
		state.held[0]();
		expect((await first).success).toBe(true);

		// A verdict that needs a person can be questioned too; the runner refuses here.
		ranked({ arbiter: { status: "needs_human" } as never });
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_CHALLENGE, spec, "Why?")).toEqual({
			success: false,
			error: "challenge failed",
		});
	});

	it("reports an arbiter that fails, even when its engine setting cannot be read", async () => {
		ranked();
		state.arbiterBroken = true;
		state.reply = () => ({ error: "arbiter offline" });
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_ARBITRATE, spec)).toEqual({
			success: false,
			error: "arbiter offline",
		});
		expect(state.warn).toHaveBeenCalledWith(
			"[BEST_OF_N] the arbiter's engine setting could not be read:",
			expect.any(Error),
		);
		// No engine arguments: the runner falls back to its own default.
		expect(state.runs[0].args).not.toContain("--provider");
	});

	it("reports an adoption the runner refuses", async () => {
		ranked();
		state.reply = () => ({ error: "merge conflict" });
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_ADOPT, spec, `${spec}-bon1`)).toEqual({
			success: false,
			error: "merge conflict",
		});
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_ADOPT, spec, 7)).toEqual({
			success: false,
			error: "That variant is not part of this run",
		});
	});
});

describe("discarding a run", () => {
	it("works with no state file, and reports a runner that refuses", async () => {
		state.reply = () => ({ error: "nothing to discard" });
		expect(await call(IPC_CHANNELS.TASK_BEST_OF_N_DISCARD, spec)).toEqual({
			success: false,
			error: "nothing to discard",
		});
	});

	it("waits for a build that takes a moment to stop, and leaves stopped ones alone", async () => {
		writeStateFile({ phase: "running", variants: [variant(1), variant(2)] });
		agents.running.add(`${spec}-bon1`);
		agents.slowStop.add(`${spec}-bon1`);
		const halt = vi.spyOn(agents, "haltTask");
		state.reply = () => ({ state: { ...readStateFile(), phase: "discarded" } });

		const result = await call(IPC_CHANNELS.TASK_BEST_OF_N_DISCARD, spec);
		expect(result.success).toBe(true);
		expect(halt).toHaveBeenCalledTimes(1);
		expect(halt).toHaveBeenCalledWith(`${spec}-bon1`);
		expect(agents.running.size).toBe(0);
		halt.mockRestore();
	});

	it("can stop a ranking that is going", async () => {
		writeStateFile({ phase: "running", variants: [variant(1)] });
		state.reply = (command) =>
			command === "rank" ? "hold" : { state: { ...readStateFile(), phase: "discarded" } };
		const ranking = call(IPC_CHANNELS.TASK_BEST_OF_N_RANK, spec);
		await settle();
		const discarded = await call(IPC_CHANNELS.TASK_BEST_OF_N_DISCARD, spec);
		expect(discarded.success).toBe(true);
		state.held[0]();
		await ranking;
		expect(state.runs.map((r) => r.command)).toEqual(["rank", "discard"]);
	});
});
