/**
 * One snippet run's less travelled paths: the options passed on to the
 * runner, a Python that cannot even be spawned, a plain line logged, an error
 * with odd fields, a last line without its newline, and a process error after
 * the run was cancelled.
 */
import { EventEmitter } from "node:events";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../../shared/constants", () => ({ MODEL_ID_MAP: { sonnet: "claude-sonnet-test" } }));

const spawnMock = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const spawn = (...args: unknown[]) => spawnMock(...args);
	return { ...actual, default: { ...actual, spawn }, spawn };
});

import { CONTEXT_AWARE_SNIPPETS_RUNNER, ContextAwareSnippetsService, parseRunnerLine } from "../context-aware-snippets-service";

class FakeProcess extends EventEmitter {
	stdout = new EventEmitter();
	stderr = new EventEmitter();
	kill = vi.fn();

	print(text: string) {
		this.stdout.emit("data", Buffer.from(text, "utf-8"));
	}
}

const JOB = { projectDir: "/repo", snippetType: "function" as const, description: "validate an email" };

let backendPath: string;
let service: ContextAwareSnippetsService;
let events: Array<[string, unknown]>;
let processes: FakeProcess[];

const runtime = () => ({ pythonPath: "/venv/bin/python", backendPath, env: {} });

beforeEach(() => {
	backendPath = mkdtempSync(path.join(tmpdir(), "snippets-options-"));
	mkdirSync(path.join(backendPath, "runners"));
	writeFileSync(path.join(backendPath, CONTEXT_AWARE_SNIPPETS_RUNNER), "");
	processes = [];
	spawnMock.mockReset();
	spawnMock.mockImplementation(() => {
		const proc = new FakeProcess();
		processes.push(proc);
		return proc;
	});
	service = new ContextAwareSnippetsService();
	events = [];
	for (const name of ["status", "stream-chunk", "error", "complete"]) {
		service.on(name, (payload: unknown) => events.push([name, payload]));
	}
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
	rmSync(backendPath, { recursive: true, force: true });
	vi.restoreAllMocks();
});

describe("a runner line", () => {
	it("without a marker is a log line, and an error's odd fields fall back", () => {
		expect(parseRunnerLine("Loading project context")).toEqual({ kind: "log", text: "Loading project context" });
		expect(parseRunnerLine('__ERROR__:{"code":4,"message":null}')).toEqual({
			kind: "error",
			error: { code: "generic", message: "" },
		});
		expect(parseRunnerLine("__ERROR__:null")).toEqual({ kind: "error", error: { code: "generic", message: "" } });
		expect(parseRunnerLine("__DELTA__:42")).toBeNull();
		const full = parseRunnerLine('__SNIPPET__:{"snippet":"x","language":"go","description":"Checks it","reasoning":"Short"}');
		expect(full).toMatchObject({ kind: "result", result: { language: "go", description: "Checks it", reasoning: "Short" } });
	});
});

describe("a run", () => {
	it("passes the language, the model's full id and the thinking level to the runner", () => {
		service.generate({ ...JOB, language: "TypeScript", model: "sonnet", thinkingLevel: "high" }, runtime());
		const args = spawnMock.mock.calls[0][1] as string[];
		expect(args.slice(-6)).toEqual(["--language", "TypeScript", "--model", "claude-sonnet-test", "--thinking-level", "high"]);

		service.generate({ ...JOB, model: "custom-model" }, runtime());
		expect(spawnMock.mock.calls[1][1]).toContain("custom-model");
	});

	it("reports a Python that cannot be spawned, and is not left running", () => {
		spawnMock.mockImplementationOnce(() => {
			throw new Error("EACCES");
		});
		service.generate(JOB, runtime());
		expect(events.at(-1)).toEqual(["error", { code: "spawn_failed", message: "EACCES" }]);
		expect(service.isRunning()).toBe(false);

		spawnMock.mockImplementationOnce(() => {
			throw "no python";
		});
		service.generate(JOB, runtime());
		expect(events.at(-1)).toEqual(["error", { code: "spawn_failed", message: "no python" }]);
	});

	it("logs a plain line, skips a blank one, and reads a last line printed without a newline", () => {
		service.generate(JOB, runtime());
		const proc = processes[0];
		proc.print("Reading AGENTS.md\n\n");
		expect(console.warn).toHaveBeenCalledWith("[ContextAwareSnippets]", "Reading AGENTS.md");
		proc.print('__SNIPPET__:{"snippet":"const ok = true;"}');
		proc.emit("close", 0);
		expect(events.at(-1)).toEqual(["complete", expect.objectContaining({ snippet: "const ok = true;" })]);
		expect(service.isRunning()).toBe(false);
	});

	it("fails with only its exit code when the runner printed nothing", () => {
		service.generate(JOB, runtime());
		processes[0].emit("close", null);
		expect(events.at(-1)).toEqual(["error", { code: "process_failed", message: "exit ?" }]);
	});

	it("says nothing of a process error once the run was cancelled", () => {
		expect(service.cancel()).toBe(false);
		service.generate(JOB, runtime());
		expect(service.cancel()).toBe(true);
		expect(processes[0].kill).toHaveBeenCalled();
		const before = events.length;
		processes[0].emit("error", new Error("killed"));
		expect(events).toHaveLength(before);
	});
});
