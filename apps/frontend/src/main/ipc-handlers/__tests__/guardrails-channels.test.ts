/**
 * Guardrails channels: the rules are read from and written to the project's
 * guardrails.json, never replaced by an empty list when the file is broken;
 * every judgement runs the Python runner with checked arguments, stopped
 * after two minutes, and answers its result line or its error.
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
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
import { registerGuardrailsHandlers } from "../guardrails-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, request?: unknown) => h.handlers.get(channel)?.({}, request);
const backend = path.resolve("/app/frontend", "..", "backend");
let project: string;
const procs: FakeProcess[] = [];
const rulesFile = () => path.join(project, ".workpilot", "guardrails.json");

function next(r: FakeRun) {
	h.spawn.mockImplementationOnce(() => {
		const proc = fakeProcess(r);
		procs.push(proc);
		return proc;
	});
}

beforeEach(() => {
	h.handlers.clear();
	h.spawn.mockReset();
	h.app.isPackaged = false;
	procs.length = 0;
	project = mkdtempSync(path.join(tmpdir(), "guardrails-channels-"));
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	registerGuardrailsHandlers();
});
afterEach(() => {
	vi.useRealTimers();
	rmSync(project, { recursive: true, force: true });
});

describe("guardrails rules file", () => {
	it("reads no rules when there is no file, then the rules saved", async () => {
		await expect(call(C.GUARDRAILS_LOAD, { projectPath: project })).resolves.toEqual({ version: 1, rules: [] });
		const rule = { id: "no-env", description: "", action: "deny", when: { path_glob: ".env" } };
		await expect(call(C.GUARDRAILS_SAVE, { projectPath: project, doc: { rules: [rule] } })).resolves.toBe(true);
		expect(JSON.parse(readFileSync(rulesFile(), "utf-8"))).toEqual({ version: 1, rules: [rule] });
		await call(C.GUARDRAILS_SAVE, { projectPath: project, doc: { version: 2, rules: [] } });
		await expect(call(C.GUARDRAILS_LOAD, { projectPath: project })).resolves.toEqual({ version: 2, rules: [] });
		writeFileSync(rulesFile(), JSON.stringify({ rules: [rule] }));
		await expect(call(C.GUARDRAILS_LOAD, { projectPath: project })).resolves.toEqual({ version: 1, rules: [rule] });
	});

	it("refuses a broken file instead of answering no rules, and a save without a list", async () => {
		mkdirSync(path.dirname(rulesFile()), { recursive: true });
		writeFileSync(rulesFile(), "{oops");
		await expect(call(C.GUARDRAILS_LOAD, { projectPath: project })).rejects.toThrow(
			/^guardrails\.json is not valid JSON: /,
		);
		writeFileSync(rulesFile(), '{"version":1}');
		await expect(call(C.GUARDRAILS_LOAD, { projectPath: project })).rejects.toThrow(
			"guardrails.json has no 'rules' list",
		);
		await expect(call(C.GUARDRAILS_SAVE, { projectPath: project })).rejects.toThrow("doc.rules must be a list");
		await expect(call(C.GUARDRAILS_SAVE, { projectPath: project, doc: { rules: {} } })).rejects.toThrow(
			"doc.rules must be a list",
		);
		await expect(call(C.GUARDRAILS_LOAD, undefined)).rejects.toThrow("projectPath must be an absolute path");
		expect(readFileSync(rulesFile(), "utf-8")).toBe('{"version":1}');
	});
});

describe("guardrails runner channels", () => {
	it("run the runner with each channel's checked command", async () => {
		const requests: [string, Record<string, unknown>, string[]][] = [
			[C.GUARDRAILS_TEST, { toolName: "Bash", toolInput: { command: "ls" } }, ["test", "--tool", "Bash"]],
			[C.GUARDRAILS_VALIDATE, {}, ["validate"]],
			[C.GUARDRAILS_ACTIVITY, {}, ["activity"]],
			[C.GUARDRAILS_ANSWER, { requestId: "0123456789ab", approve: true }, ["answer", "--request"]],
			[C.GUARDRAILS_CHECK_DIFF, { ref: "main" }, ["check-diff", "--ref", "main"]],
		];
		for (const [channel, request] of requests) {
			next({ stdout: 'log\nGUARDRAILS_RESULT:{"ok":true}\n', stderr: "warning" });
			await expect(call(channel, { projectPath: project, ...request })).resolves.toEqual({ ok: true });
		}
		const runner = path.resolve(backend, "runners", "guardrails_runner.py");
		expect(h.spawn.mock.calls[1]).toEqual([
			"/venv/bin/python",
			[runner, "validate", "--project-path", project],
			{ cwd: backend, env: { RUNNER: "1" } },
		]);
		h.spawn.mock.calls.forEach(([, args], i) => {
			const expected = requests[i][2];
			expect((args as string[]).slice(1)).toEqual(expect.arrayContaining(expected));
		});
	});

	it("refuse a request it cannot check before starting anything", async () => {
		await expect(call(C.GUARDRAILS_VALIDATE)).rejects.toThrow("projectPath must be an absolute path");
		await expect(call(C.GUARDRAILS_ANSWER, { projectPath: project, requestId: "../x" })).rejects.toThrow(
			"invalid request id",
		);
		expect(h.spawn).not.toHaveBeenCalled();
	});

	it("refuse with the runner's error, a missing answer or a failure to start", async () => {
		next({ stdout: 'GUARDRAILS_ERROR:"bad rule"\n', code: 1 });
		await expect(call(C.GUARDRAILS_VALIDATE, { projectPath: project })).rejects.toThrow(/^bad rule$/);
		next({ stdout: "nothing\n" });
		await expect(call(C.GUARDRAILS_VALIDATE, { projectPath: project })).rejects.toThrow(
			"the guardrails runner gave no answer",
		);
		next({ error: new Error("ENOENT") });
		await expect(call(C.GUARDRAILS_VALIDATE, { projectPath: project })).rejects.toThrow(
			"Failed to start the guardrails runner: ENOENT",
		);
	});

	it("stop a runner still running after two minutes", async () => {
		vi.useFakeTimers();
		next({ hang: true });
		const pending = call(C.GUARDRAILS_ACTIVITY, { projectPath: project });
		await vi.waitFor(() => expect(procs).toHaveLength(1));
		await vi.advanceTimersByTimeAsync(120_000);
		expect(procs[0].signals).toEqual(["SIGTERM"]);
		procs[0].finish(null);
		await expect(pending).rejects.toThrow("the guardrails runner gave no answer");
	});

	it("use the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		next({ stdout: 'GUARDRAILS_RESULT:{"ok":1}\n' });
		await call(C.GUARDRAILS_VALIDATE, { projectPath: project });
		expect(h.spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});
});
