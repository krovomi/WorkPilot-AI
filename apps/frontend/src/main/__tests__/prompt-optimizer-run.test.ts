/**
 * A prompt optimization run, against a stand-in for the runner process.
 * The line protocol itself is pinned by `prompt-optimizer-service.test.ts`.
 */
import { existsSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
	PROMPT_OPTIMIZER_RUNNER,
	type PromptOptimizeRequest,
	PromptOptimizerService,
	type PromptOptimizerRuntime,
	promptOptimizerService,
} from "../prompt-optimizer-service";
import { type StandInBackend, nextEvent, record, standInBackend } from "./stand-in-runner";

const REQUEST: PromptOptimizeRequest = {
	projectDir: "/proj",
	prompt: "make it faster\nplease",
	agentType: "coding",
};

describe("PromptOptimizerService", () => {
	let backend: StandInBackend;
	let runtime: PromptOptimizerRuntime;
	let service: PromptOptimizerService;

	beforeEach(() => {
		backend = standInBackend(path.basename(PROMPT_OPTIMIZER_RUNNER));
		runtime = { pythonPath: backend.python, backendPath: backend.dir, env: { STAND_IN_MARK: "opt" } };
		service = new PromptOptimizerService();
		// The IPC layer always listens; an EventEmitter throws on an unheard "error".
		service.on("error", () => {});
		vi.spyOn(console, "warn").mockImplementation(() => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		service.cancel();
		backend.cleanup();
		vi.restoreAllMocks();
	});

	it("passes the prompt through a file, streams and completes with the result", async () => {
		backend.script({
			out: [
				"__STATUS__:generating\n",
				`__DELTA__:${JSON.stringify("Better ")}\n`,
				"a log line\n",
				'__OPTIMIZED_PROMPT__:{"optimized": "Make it fast", "changes": ["shorter"]}',
			],
		});
		const seen = record(service, "status", "stream-chunk");
		const done = nextEvent(service, "complete", "error");
		service.optimize({ ...REQUEST, model: "opus", thinkingLevel: "high" }, runtime);
		expect(service.isRunning()).toBe(true);
		expect(await done).toEqual({
			event: "complete",
			args: [{ optimized: "Make it fast", changes: ["shorter"], reasoning: "" }],
		});
		expect(service.isRunning()).toBe(false);
		expect(seen).toEqual([
			["status", "context"],
			["status", "generating"],
			["stream-chunk", "Better "],
		]);
		expect(console.warn).toHaveBeenCalledWith("[PromptOptimizer]", "a log line");

		const run = backend.seen();
		const fileArg = run.argv[run.argv.indexOf("--prompt-file") + 1];
		expect(run.files[fileArg]).toBe(REQUEST.prompt);
		expect(existsSync(fileArg)).toBe(false);
		expect(run.argv).toEqual([
			"--project-dir",
			"/proj",
			"--prompt-file",
			fileArg,
			"--agent-type",
			"coding",
			"--model",
			expect.stringMatching(/^claude-opus/),
			"--thinking-level",
			"high",
		]);
		expect(run.env).toMatchObject({ STAND_IN_MARK: "opt", PYTHONUNBUFFERED: "1", PYTHONUTF8: "1" });
	});

	it("passes an unknown model through", async () => {
		backend.script({ out: ['__OPTIMIZED_PROMPT__:{"optimized": "x"}\n'] });
		const done = nextEvent(service, "complete");
		service.optimize({ ...REQUEST, model: "local-model" }, runtime);
		await done;
		expect(backend.seen().argv.slice(-2)).toEqual(["--model", "local-model"]);
	});

	it("reports the runner's coded error first, then the exit with the end of stderr", async () => {
		backend.script({ out: ['__ERROR__:{"code": "auth", "message": "sign in"}\n'], code: 1 });
		let done = nextEvent(service, "error", "complete");
		service.optimize(REQUEST, runtime);
		expect((await done).args[0]).toEqual({ code: "auth", message: "sign in" });

		backend.script({ err: "one\ntwo\nthree\nfour\n", code: 3 });
		done = nextEvent(service, "error", "complete");
		service.optimize(REQUEST, runtime);
		expect((await done).args[0]).toEqual({ code: "process_failed", message: "exit 3 — two three four" });
		expect(console.error).toHaveBeenCalledWith("[PromptOptimizer] stderr:", "one\ntwo\nthree\nfour\n");

		backend.script({});
		done = nextEvent(service, "error", "complete");
		service.optimize(REQUEST, runtime);
		expect((await done).args[0]).toEqual({ code: "process_failed", message: "exit 0" });
	});

	it("reports a runner that is missing, or an interpreter that cannot start", async () => {
		let done = nextEvent(service, "error");
		service.optimize(REQUEST, { ...runtime, backendPath: path.join(backend.dir, "nowhere") });
		expect((await done).args[0]).toEqual({
			code: "runner_missing",
			message: path.join(backend.dir, "nowhere", PROMPT_OPTIMIZER_RUNNER),
		});

		done = nextEvent(service, "error");
		service.optimize(REQUEST, { ...runtime, pythonPath: path.join(backend.dir, "missing-python") });
		const { args } = await done;
		expect((args[0] as { code: string }).code).toBe("spawn_failed");
		expect((args[0] as { message: string }).message).toMatch(/ENOENT/);
	});

	it("reports an interpreter spawn refuses outright", async () => {
		const done = nextEvent(service, "error");
		// A NUL byte makes spawn throw synchronously instead of emitting "error".
		service.optimize(REQUEST, { ...runtime, pythonPath: "py\u0000thon" });
		const { args } = await done;
		expect((args[0] as { code: string }).code).toBe("spawn_failed");
		expect(service.isRunning()).toBe(false);
	});

	it("cancels silently, and a new run supersedes the old one", async () => {
		expect(service.cancel()).toBe(false);
		backend.script({ sleepMs: 10_000 });
		const seen = record(service, "complete", "error", "stream-chunk");
		service.optimize(REQUEST, runtime);
		await vi.waitFor(() => expect(backend.ran()).toBe(true));
		backend.script({ out: ['__OPTIMIZED_PROMPT__:{"optimized": "second"}\n'] });
		const done = nextEvent(service, "complete");
		service.optimize(REQUEST, runtime);
		await done;

		service.optimize(REQUEST, { ...runtime, pythonPath: path.join(backend.dir, "missing-python") });
		expect(service.cancel()).toBe(true);
		await new Promise((r) => setTimeout(r, 300));
		expect(seen).toEqual([["complete", { optimized: "second", changes: [], reasoning: "" }]]);
	});

	it("exports a shared instance", () => {
		expect(promptOptimizerService).toBeInstanceOf(PromptOptimizerService);
	});
});
