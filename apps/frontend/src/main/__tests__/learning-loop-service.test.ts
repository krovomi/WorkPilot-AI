import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StandInBackend, nextEvent, record, standInBackend } from "./stand-in-runner";

const h = vi.hoisted(() => ({
	runnerEnv: vi.fn(async (_backend: string) => ({
		...(process.env as Record<string, string>),
		STAND_IN_MARK: "runner-env",
	})),
	exists: null as null | ((p: string) => boolean),
}));

vi.mock("../utils/python-runner-env", () => ({ pythonRunnerEnv: h.runnerEnv }));
vi.mock("node:fs", async (orig) => {
	const real = await orig<typeof import("node:fs")>();
	return { ...real, existsSync: (p: string) => (h.exists ? h.exists(p) : real.existsSync(p)) };
});

import { LearningLoopService, learningLoopService } from "../learning-loop-service";

const RUNNER = "learning_loop_runner.py";
const ev = (event: object) => `LEARNING_LOOP_EVENT:${JSON.stringify(event)}\n`;

describe("LearningLoopService", () => {
	let backend: StandInBackend;
	let service: LearningLoopService;

	beforeEach(() => {
		backend = standInBackend(RUNNER);
		service = new LearningLoopService();
		service.configure(backend.python, backend.dir);
		h.exists = null;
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

	describe("analyze", () => {
		it("streams the runner's events and completes with its result", async () => {
			backend.script({
				out: [
					ev({ type: "status", message: "Reading builds" }),
					"plain line\n\n",
					ev({ type: "stream_chunk", content: "chunk" }),
					ev({ type: "mystery" }),
					"LEARNING_LOOP_EVENT:{broken\n",
					ev({ type: "complete", data: { patterns: 2 } }),
				],
			});
			const seen = record(service, "status", "stream-chunk", "error");
			const done = nextEvent(service, "complete", "error");
			await service.analyze({
				projectDir: "/proj",
				specId: "001",
				model: "opus",
				thinkingLevel: "high",
			});
			const { event, args } = await done;
			expect(event).toBe("complete");
			expect(args[0]).toEqual({ patterns: 2 });
			expect(seen).toEqual([
				["status", "Initializing Learning Loop analysis..."],
				["status", "Reading builds"],
				["stream-chunk", "plain line\n"],
				["stream-chunk", "chunk"],
			]);

			const run = backend.seen();
			expect(run.cwd).toBe(backend.dir);
			expect(run.env.STAND_IN_MARK).toBe("runner-env");
			expect(run.argv).toEqual([
				"--project-dir",
				"/proj",
				"--spec-id",
				"001",
				"--model",
				expect.stringMatching(/^claude-opus/),
				"--thinking-level",
				"high",
			]);
			expect(h.runnerEnv).toHaveBeenCalledWith(backend.dir);
		});

		it("passes an unknown model id through and leaves optional flags out", async () => {
			backend.script({ out: [ev({ type: "complete", data: {} })] });
			const done = nextEvent(service, "complete");
			await service.analyze({ projectDir: "/p", model: "llama3:8b" });
			await done;
			expect(backend.seen().argv).toEqual(["--project-dir", "/p", "--model", "llama3:8b"]);
		});

		it.each([
			["a rate limit", "Rate limit hit", "Rate limit reached. Please try again in a few moments."],
			["a rate_limit code", "error: rate_limit", "Rate limit reached. Please try again in a few moments."],
			[
				"an auth failure",
				"authentication failed",
				"Authentication error. Please check your Claude credentials in Settings.",
			],
			[
				"a missing token",
				"CLAUDE_OAUTH_TOKEN unset",
				"Authentication error. Please check your Claude credentials in Settings.",
			],
			["anything else", "Traceback: boom", "Learning loop analysis failed (exit code 2). Traceback: boom"],
		])("explains %s", async (_label, err, message) => {
			backend.script({ err, code: 2 });
			const done = nextEvent(service, "error");
			await service.analyze({ projectDir: "/p" });
			expect((await done).args[0]).toBe(message);
		});

		it("says so when the runner exits cleanly without a result", async () => {
			backend.script({ out: [ev({ type: "error", message: "No builds" })] });
			const errors = record(service, "error");
			await service.analyze({ projectDir: "/p" });
			await vi.waitFor(() => expect(errors).toHaveLength(2));
			expect(errors).toEqual([
				["error", "No builds"],
				["error", "Learning loop analysis completed but produced no output."],
			]);
		});

		it("reports an interpreter that cannot start", async () => {
			service.configure(`${backend.dir}/missing-python`);
			const done = nextEvent(service, "error");
			await service.analyze({ projectDir: "/p" });
			expect((await done).args[0]).toMatch(/^Failed to start learning loop analysis: .*ENOENT/);
		});

		it("cancels a running analysis silently, and a new one replaces the old", async () => {
			expect(service.cancel()).toBe(false);
			backend.script({ sleepMs: 10_000 });
			const seen = record(service, "complete", "error");
			await service.analyze({ projectDir: "/p" });
			// The first run is killed; its exit must not report on the second.
			backend.script({ out: [ev({ type: "complete", data: { second: true } })] });
			const done = nextEvent(service, "complete", "error");
			await service.analyze({ projectDir: "/p" });
			expect(await done).toEqual({ event: "complete", args: [{ second: true }] });

			backend.script({ sleepMs: 10_000 });
			await service.analyze({ projectDir: "/p" });
			expect(service.cancel()).toBe(true);
			expect(service.cancel()).toBe(false);
			// Nor does a start failure of a run cancelled before it was reported.
			service.configure(`${backend.dir}/missing-python`);
			await service.analyze({ projectDir: "/p" });
			expect(service.cancel()).toBe(true);
			await new Promise((r) => setTimeout(r, 300));
			expect(seen).toEqual([["complete", { second: true }]]);
		});

		it("refuses when the runner is missing from the configured backend", async () => {
			const done = nextEvent(service, "error");
			service.configure(undefined, `${backend.dir}/nowhere`);
			await service.analyze({ projectDir: "/p" });
			expect((await done).args[0]).toBe(
				"learning_loop_runner.py not found in auto-claude directory",
			);
		});
	});

	describe("finding the backend", () => {
		it("uses the source tree's backend when none was configured", async () => {
			const fresh = new LearningLoopService();
			fresh.on("error", () => {});
			fresh.configure(`${backend.dir}/missing-python`);
			const done = nextEvent(fresh, "error");
			await fresh.analyze({ projectDir: "/p" });
			// It found apps/backend and got as far as starting the interpreter.
			expect((await done).args[0]).toMatch(/^Failed to start/);
		});

		it("looks in the packaged resources first", async () => {
			const { app } = await import("electron");
			const realPackaged = app.isPackaged;
			const realResources = process.resourcesPath;
			(app as { isPackaged: boolean }).isPackaged = true;
			Object.defineProperty(process, "resourcesPath", {
				value: backend.dir.replace(/[\\/][^\\/]+$/, ""),
				configurable: true,
			});
			const looked: string[] = [];
			h.exists = (p) => {
				looked.push(p);
				return false;
			};
			try {
				const fresh = new LearningLoopService();
				fresh.on("error", () => {});
				const done = nextEvent(fresh, "error");
				await fresh.analyze({ projectDir: "/p" });
				expect((await done).args[0]).toBe(
					"WorkPilot AI source not found. Cannot locate learning_loop_runner.py",
				);
				expect(looked[0]).toContain("backend");
				expect(looked).toHaveLength(4);
				fresh.recordTaskOutcome("/p", "001", "approved");
				expect(console.warn).toHaveBeenCalledWith(
					"[LearningLoop] Cannot record outcome: backend source not found",
				);
			} finally {
				(app as { isPackaged: boolean }).isPackaged = realPackaged;
				Object.defineProperty(process, "resourcesPath", {
					value: realResources,
					configurable: true,
				});
			}
		});
	});

	describe("recordTaskOutcome", () => {
		async function waitForRun() {
			for (let i = 0; i < 100 && !backend.ran(); i++) {
				await new Promise((r) => setTimeout(r, 20));
			}
		}

		it("records the verdict in the background with bounded details", async () => {
			service.recordTaskOutcome("/proj", "002", "rejected", "x".repeat(3000));
			await waitForRun();
			const argv = backend.seen().argv;
			expect(argv.slice(0, 6)).toEqual([
				"--project-dir",
				"/proj",
				"--spec-id",
				"002",
				"--record-outcome",
				"rejected",
			]);
			expect(argv[6]).toBe("--outcome-details");
			expect(argv[7]).toHaveLength(2000);
		});

		it("leaves the details out when there are none", async () => {
			service.recordTaskOutcome("/proj", "003", "build_failed");
			await waitForRun();
			expect(backend.seen().argv).toHaveLength(6);
		});

		it("only warns when the recorder cannot start or its env cannot be built", async () => {
			service.configure(`${backend.dir}/missing-python`);
			service.recordTaskOutcome("/proj", "004", "approved");
			await vi.waitFor(() =>
				expect(console.warn).toHaveBeenCalledWith(
					"[LearningLoop] Outcome recording failed:",
					expect.stringContaining("ENOENT"),
				),
			);

			h.runnerEnv.mockRejectedValueOnce(new Error("no env"));
			service.recordTaskOutcome("/proj", "004", "approved");
			await vi.waitFor(() =>
				expect(console.warn).toHaveBeenCalledWith(
					"[LearningLoop] Failed to spawn outcome recorder:",
					expect.any(Error),
				),
			);
		});
	});

	it("exports a shared instance", () => {
		expect(learningLoopService).toBeInstanceOf(LearningLoopService);
	});
});
