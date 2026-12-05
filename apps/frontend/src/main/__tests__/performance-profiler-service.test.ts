import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StandInBackend, nextEvent, record, standInBackend } from "./stand-in-runner";

const h = vi.hoisted(() => ({
	runnerEnv: vi.fn(async (_backend: string) => ({
		...(process.env as Record<string, string>),
		STAND_IN_MARK: "perf",
	})),
	userData: "/nonexistent-user-data",
}));

vi.mock("../utils/python-runner-env", () => ({ pythonRunnerEnv: h.runnerEnv }));
vi.mock("electron", () => ({ app: { getPath: () => h.userData } }));

import {
	PerformanceProfilerService,
	performanceProfilerService,
} from "../performance-profiler-service";

const RUNNER = "performance_profiler_runner.py";

describe("PerformanceProfilerService", () => {
	let backend: StandInBackend;
	let service: PerformanceProfilerService;

	beforeEach(() => {
		backend = standInBackend(RUNNER);
		service = new PerformanceProfilerService();
		service.configure(backend.python, backend.dir);
		// The IPC layer always listens; an EventEmitter throws on an unheard "error".
		service.on("error", () => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		service.cancel();
		backend.cleanup();
		vi.restoreAllMocks();
	});

	it("completes with the report, then the auto-implementation result", async () => {
		const result = { status: "success", report: { bottlenecks: [{ description: "d".repeat(90_000) }] } };
		const line = `__PERF_RESULT__:${JSON.stringify(result)}\n`;
		backend.script({
			out: [
				"Phase 1: scanning\n",
				"plain\n\n",
				"__PERF_RESULT__:{cut\n",
				"__PERF_IMPLEMENTATION__:{cut\n",
				line.slice(0, 700),
				line.slice(700),
				'__PERF_IMPLEMENTATION__:{"applied": 2}\n',
			],
			err: "warn",
		});
		const seen = record(service, "status", "stream-chunk", "complete", "implementation-complete");
		await service.startProfiling({
			projectDir: "/proj",
			autoImplement: true,
			model: "opus",
			thinkingLevel: "high",
		});
		await vi.waitFor(() => expect(seen.at(-1)?.[0]).toBe("implementation-complete"));
		expect(seen).toEqual([
			["status", "Initializing Performance Profiler..."],
			["stream-chunk", "Phase 1: scanning\n"],
			["status", "Phase 1: scanning"],
			["stream-chunk", "plain\n"],
			["status", "Profiling complete"],
			["complete", result],
			["implementation-complete", { applied: 2 }],
		]);
		expect(backend.seen().argv).toEqual([
			"--project-dir",
			"/proj",
			"--auto-implement",
			"--model",
			expect.stringMatching(/^claude-opus/),
			"--thinking-level",
			"high",
		]);
	});

	it("passes an unknown model through and sends no implementation result when none came", async () => {
		backend.script({ out: ['__PERF_RESULT__:{"status": "success"}\n'] });
		const seen = record(service, "implementation-complete");
		const done = nextEvent(service, "complete");
		await service.startProfiling({ projectDir: "/p", model: "local" });
		await done;
		expect(seen).toEqual([]);
		expect(backend.seen().argv).toEqual(["--project-dir", "/p", "--model", "local"]);
	});

	it("completes with an empty report when the runner only printed text", async () => {
		backend.script({ out: ["no structured output\n"] });
		const done = nextEvent(service, "complete", "error");
		await service.startProfiling({ projectDir: "/p" });
		expect(await done).toEqual({
			event: "complete",
			args: [
				{
					status: "success",
					report: { bottlenecks: [], suggestions: [], benchmarks: [], summary: {}, generated_at: "" },
					summary: {},
				},
			],
		});
	});

	it("reports an empty or failed run, and an interpreter that cannot start", async () => {
		backend.script({});
		let done = nextEvent(service, "error", "complete");
		await service.startProfiling({ projectDir: "/p" });
		expect((await done).args[0]).toBe("Performance profiling failed (exit code 0). ");

		backend.script({ err: "boom", code: 1 });
		done = nextEvent(service, "error", "complete");
		await service.startProfiling({ projectDir: "/p" });
		expect((await done).args[0]).toBe("Performance profiling failed (exit code 1). boom");

		service.configure(path.join(backend.dir, "missing-python"));
		done = nextEvent(service, "error");
		await service.startProfiling({ projectDir: "/p" });
		expect((await done).args[0]).toMatch(/^Failed to start performance profiler: .*ENOENT/);
	});

	it("cancels silently, and a new run replaces the old one", async () => {
		expect(service.cancel()).toBe(false);
		backend.script({ sleepMs: 10_000 });
		const seen = record(service, "complete", "error");
		await service.startProfiling({ projectDir: "/p" });
		backend.script({ out: ['__PERF_RESULT__:{"status": "success"}\n'] });
		const done = nextEvent(service, "complete");
		await service.startProfiling({ projectDir: "/p" });
		await done;
		service.configure(path.join(backend.dir, "missing-python"));
		await service.startProfiling({ projectDir: "/p" });
		expect(service.cancel()).toBe(true);
		await new Promise((r) => setTimeout(r, 300));
		expect(seen).toEqual([["complete", { status: "success" }]]);
	});

	it("refuses when the configured backend has no runner", async () => {
		rmSync(path.join(backend.dir, "runners", RUNNER));
		const done = nextEvent(service, "error");
		await service.startProfiling({ projectDir: "/p" });
		expect((await done).args[0]).toBe("performance_profiler_runner.py not found");
	});

	describe("finding the backend", () => {
		let root: string;
		const cwd = process.cwd();

		beforeEach(() => {
			// Resolved: process.cwd() reads /private/var/… for /var/… on macOS.
			root = realpathSync(mkdtempSync(path.join(tmpdir(), "wp-perf-find-")));
		});

		afterEach(() => {
			process.chdir(cwd);
			h.userData = "/nonexistent-user-data";
			rmSync(root, { recursive: true, force: true });
		});

		it("looks next to the user data folder, then under the cwd, else refuses", async () => {
			process.chdir(root);
			const none = new PerformanceProfilerService();
			none.on("error", () => {});
			let done = nextEvent(none, "error");
			await none.startProfiling({ projectDir: "/p" });
			expect((await done).args[0]).toMatch(/Cannot locate performance_profiler_runner\.py/);

			for (const [userData, dir, expected] of [
				[path.join(root, "userData"), path.join(root, "auto-claude"), path.join(root, "userData", "..", "auto-claude")],
				["/nonexistent-user-data", path.join(root, "apps", "backend"), path.join(root, "apps", "backend")],
			]) {
				h.userData = userData;
				mkdirSync(path.join(dir, "runners"), { recursive: true });
				writeFileSync(path.join(dir, "runners", RUNNER), "", "utf-8");
				const found = new PerformanceProfilerService();
				found.on("error", () => {});
				found.configure(path.join(root, "missing-python"));
				done = nextEvent(found, "error");
				await found.startProfiling({ projectDir: "/p" });
				await done;
				expect(h.runnerEnv).toHaveBeenLastCalledWith(expected);
			}
		});
	});

	it("exports a shared instance", () => {
		expect(performanceProfilerService).toBeInstanceOf(PerformanceProfilerService);
	});
});
