/**
 * Formula Lab: the matrix runner gets the ticket in argv and answers with
 * its last JSON line; the refine runner reads the candidates on stdin; an
 * error line, an exit code or unreadable output each become a refusal.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type FakeProcess, fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
	spawn: vi.fn(),
}));
vi.mock("electron", () => ({
	app: h.app,
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ spawn: h.spawn }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "/venv/bin/python" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerFormulaMatrixHandlers } from "../formula-matrix-handlers";

const runs: FakeProcess[] = [];
function next(run: FakeRun) {
	h.spawn.mockImplementationOnce(() => {
		const proc = fakeProcess(run);
		runs.push(proc);
		return proc;
	});
}
const call = (channel: string, req: unknown) => h.handlers.get(channel)?.({}, req);
const backend = path.resolve("/app/frontend", "..", "backend");
const CANDIDATE = {
	key: "claude/sonnet/high",
	provider: "claude",
	model: "sonnet",
	effort: "high",
	tier: "mid",
	base_probability: 0.7,
};

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.app.isPackaged = false;
	runs.length = 0;
	registerFormulaMatrixHandlers();
});

describe("formulaMatrix:run", () => {
	it("needs a ticket", async () => {
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_RUN, {})).rejects.toThrow("ticketId is required");
	});

	it("passes each value the ticket has, and returns the matrix of the last line", async () => {
		next({ stdout: 'progress\n{"matrix":[{"key":"a"}]}\n' });
		await expect(
			call(IPC_CHANNELS.FORMULA_MATRIX_RUN, {
				ticketId: "T-1",
				description: "Add login",
				projectPath: "/work/repo",
				specDir: "/work/repo/.workpilot/specs/001",
				providers: ["claude", "openai"],
				complexity: 0,
			}),
		).resolves.toEqual({ matrix: [{ key: "a" }] });
		expect(h.spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[
				path.resolve(backend, "runners", "formula_matrix_runner.py"),
				"--ticket-id",
				"T-1",
				"--description",
				"Add login",
				"--project-root",
				"/work/repo",
				"--spec-dir",
				"/work/repo/.workpilot/specs/001",
				"--providers",
				"claude,openai",
				"--complexity",
				"0",
			],
			{ cwd: backend, env: { RUNNER: "1" } },
		);
	});

	it("passes only the ticket when nothing else is given, from the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: '{"matrix":[]}' });
		await call(IPC_CHANNELS.FORMULA_MATRIX_RUN, { ticketId: "T-1", providers: [] });
		const packaged = path.resolve("/opt/WorkPilot/resources", "backend");
		expect(h.spawn.mock.calls[0][1]).toEqual([
			path.resolve(packaged, "runners", "formula_matrix_runner.py"),
			"--ticket-id",
			"T-1",
		]);
		expect(h.spawn.mock.calls[0][2].cwd).toBe(packaged);
	});

	it("refuses on the runner's error, its exit code, unreadable output or a failure to start", async () => {
		next({ stdout: '{"error":"unknown provider"}', code: 1 });
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_RUN, { ticketId: "T" })).rejects.toThrow("unknown provider");
		next({ stdout: '{"matrix":[]}', stderr: "Traceback", code: 2 });
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_RUN, { ticketId: "T" })).rejects.toThrow(
			"formula_matrix_runner exited with 2: Traceback",
		);
		next({ stdout: "not json" });
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_RUN, { ticketId: "T" })).rejects.toThrow(
			/Failed to parse formula matrix output: .* \(stdout=not json\)/,
		);
		next({});
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_RUN, { ticketId: "T" })).rejects.toThrow(
			"Failed to parse formula matrix output",
		);
		next({ error: new Error("ENOENT") });
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_RUN, { ticketId: "T" })).rejects.toThrow("ENOENT");
	});
});

describe("formulaMatrix:refine", () => {
	it("refines nothing without candidates", async () => {
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_REFINE, {})).resolves.toEqual({ refined: [] });
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_REFINE, { candidates: [] })).resolves.toEqual({
			refined: [] });
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("sends the candidates on stdin and returns the refined ones", async () => {
		const refined = [{ key: CANDIDATE.key, success_probability: 0.8, reason: "fits" }];
		next({ stdout: JSON.stringify({ refined }) });
		await expect(
			call(IPC_CHANNELS.FORMULA_MATRIX_REFINE, { description: "Add login", candidates: [CANDIDATE] }),
		).resolves.toEqual({ refined });
		expect(h.spawn.mock.calls[0][1]).toEqual([path.resolve(backend, "runners", "formula_refine_runner.py")]);
		expect(JSON.parse(runs[0].stdin.written[0])).toEqual({ description: "Add login", candidates: [CANDIDATE] });
		next({ stdout: "{}" });
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_REFINE, { candidates: [CANDIDATE] })).resolves.toEqual({
			refined: [],
		});
		expect(JSON.parse(runs[1].stdin.written[0]).description).toBe("");
	});

	it("refuses on the runner's error, its exit code, unreadable output or a failure to start", async () => {
		const req = { candidates: [CANDIDATE] };
		next({ stdout: '{"error":"no model"}', code: 1 });
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_REFINE, req)).rejects.toThrow("no model");
		next({ stdout: "{}", stderr: "boom", code: 3 });
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_REFINE, req)).rejects.toThrow(
			"formula_refine_runner exited with 3: boom",
		);
		next({ stdout: "oops" });
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_REFINE, req)).rejects.toThrow(
			/Failed to parse formula refine output: .* \(stdout=oops\)/,
		);
		next({});
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_REFINE, req)).rejects.toThrow(
			"Failed to parse formula refine output",
		);
		next({ error: new Error("ENOENT") });
		await expect(call(IPC_CHANNELS.FORMULA_MATRIX_REFINE, req)).rejects.toThrow("ENOENT");
	});

	it("uses the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: "{}" });
		await call(IPC_CHANNELS.FORMULA_MATRIX_REFINE, { candidates: [CANDIDATE] });
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});
