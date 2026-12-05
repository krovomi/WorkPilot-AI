import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StandInBackend, nextEvent, record, standInBackend } from "./stand-in-runner";

const h = vi.hoisted(() => ({
	runnerEnv: vi.fn(async (_backend: string) => ({
		...(process.env as Record<string, string>),
		STAND_IN_MARK: "arch",
	})),
	userData: "/nonexistent-user-data",
}));

vi.mock("../utils/python-runner-env", () => ({ pythonRunnerEnv: h.runnerEnv }));
vi.mock("electron", () => ({ app: { getPath: () => h.userData } }));

import {
	ArchitectureVisualizerService,
	architectureVisualizerService,
} from "../architecture-visualizer-service";

const RUNNER = "architecture_visualizer_runner.py";
const sentinel = (result: object) => `__ARCH_VIZ_RESULT__:${JSON.stringify(result)}\n`;

const DELTA = {
	status: "mapped",
	reason: "",
	baselineRevision: "a",
	headRevision: "b",
	summary: { components: { added: 1 } },
	continuity: { reliable: true },
	artifact: null,
	receipt: null,
	generatedAt: "2026-11-29T12:00:00Z",
	hasChanges: true,
};

describe("ArchitectureVisualizerService", () => {
	let backend: StandInBackend;
	let service: ArchitectureVisualizerService;

	beforeEach(() => {
		backend = standInBackend(RUNNER);
		service = new ArchitectureVisualizerService();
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

	describe("doctor", () => {
		it("returns the readiness quietly, without touching the shared events", async () => {
			const readiness = { ok: true, node: "v22", archifyRoot: "/a", conditions: [] };
			backend.script({
				out: ["checking\n", sentinel({ status: "success", action: "doctor", readiness })],
			});
			const seen = record(service, "status", "stream-chunk", "complete");
			expect(await service.doctor("/proj")).toEqual({
				status: "success",
				action: "doctor",
				readiness,
			});
			expect(seen).toEqual([]);
			const run = backend.seen();
			expect(run.argv).toEqual(["--action", "doctor", "--project-dir", "/proj"]);
			expect(run.cwd).toBe(backend.dir);
			expect(run.env.STAND_IN_MARK).toBe("arch");
		});

		it("reports stderr, or a missing result, when the runner printed no sentinel", async () => {
			backend.script({ out: ["__ARCH_VIZ_RESULT__:{cut\n"], err: "node missing", code: 1 });
			expect(await service.doctor("/proj")).toEqual({ status: "error", error: "node missing" });
			backend.script({});
			expect(await service.doctor("/proj")).toEqual({
				status: "error",
				error: "the runner produced no result",
			});
			expect(console.error).not.toHaveBeenCalled();
		});

		it("reports an interpreter that cannot start", async () => {
			service.configure(path.join(backend.dir, "missing-python"));
			const result = await service.doctor("/proj");
			expect(result.status).toBe("error");
			expect(result.error).toMatch(/ENOENT/);
		});

		it("says so without a runner", async () => {
			rmSync(path.join(backend.dir, "runners", RUNNER));
			expect(await service.doctor("/proj")).toEqual({
				status: "error",
				error: "architecture_visualizer_runner.py not found",
			});
		});
	});

	describe("map", () => {
		it("streams the runner's lines and completes with its result", async () => {
			const result = { status: "success", action: "map", components: 4, connections: 3 };
			backend.script({ out: ["Reading the code\n\n", sentinel(result)], err: "a warning" });
			const seen = record(service, "status", "stream-chunk");
			const done = nextEvent(service, "complete", "error");
			await service.map({ projectDir: "/proj", model: "sonnet", thinkingLevel: "low" });
			expect(await done).toEqual({ event: "complete", args: [result] });
			expect(seen).toEqual([
				["status", "Starting architecture mapping..."],
				["status", "Reading the code"],
				["stream-chunk", "Reading the code\n"],
			]);
			expect(backend.seen().argv).toEqual([
				"--action",
				"map",
				"--project-dir",
				"/proj",
				"--model",
				expect.stringMatching(/^claude-sonnet/),
				"--thinking-level",
				"low",
			]);
			expect(console.error).toHaveBeenCalledWith("[ArchViz]", "a warning");
			expect(service.busy).toBe(false);
		});

		it("reads a sentinel split across reads and one left without a final newline", async () => {
			const big = { status: "success", action: "map", title: "x".repeat(200_000) };
			const line = sentinel(big);
			backend.script({ out: [line.slice(0, 1000), line.slice(1000, -1)] });
			const done = nextEvent(service, "complete", "error");
			await service.map({ projectDir: "/proj" });
			const { event, args } = await done;
			expect(event).toBe("complete");
			expect((args[0] as { title: string }).title).toHaveLength(200_000);
		});

		it("reports a run with no result, and a result that is an error", async () => {
			backend.script({ err: "Traceback", code: 3 });
			let done = nextEvent(service, "error", "complete");
			await service.map({ projectDir: "/proj" });
			expect((await done).args[0]).toBe("Architecture mapping failed (exit code 3). Traceback");

			backend.script({ out: [sentinel({ status: "error", error: "no node" })] });
			done = nextEvent(service, "error", "complete");
			await service.map({ projectDir: "/proj" });
			expect((await done).args[0]).toBe("no node");

			backend.script({ out: [sentinel({ status: "error" })] });
			done = nextEvent(service, "error", "complete");
			await service.map({ projectDir: "/proj" });
			expect((await done).args[0]).toBe("Architecture mapping failed");
		});

		it("reports an interpreter that cannot start", async () => {
			service.configure(path.join(backend.dir, "missing-python"));
			const done = nextEvent(service, "error");
			await service.map({ projectDir: "/proj" });
			expect((await done).args[0]).toMatch(/^Failed to start architecture visualizer: .*ENOENT/);
		});

		it("cancels silently, and a new run replaces the old one without a stale error", async () => {
			expect(service.cancel()).toBe(false);
			backend.script({ sleepMs: 10_000 });
			const seen = record(service, "error", "complete");
			await service.map({ projectDir: "/proj" });
			expect(service.busy).toBe(true);

			const result = { status: "success", action: "map" };
			backend.script({ out: [sentinel(result)] });
			const done = nextEvent(service, "complete");
			await service.map({ projectDir: "/proj" });
			await done;

			backend.script({ sleepMs: 10_000 });
			await service.map({ projectDir: "/proj" });
			expect(service.cancel()).toBe(true);
			service.configure(path.join(backend.dir, "missing-python"));
			await service.map({ projectDir: "/proj" });
			expect(service.cancel()).toBe(true);
			await new Promise((r) => setTimeout(r, 300));
			expect(seen).toEqual([["complete", result]]);
		});

		it("refuses without a runner", async () => {
			rmSync(path.join(backend.dir, "runners", RUNNER));
			const done = nextEvent(service, "error");
			await service.map({ projectDir: "/proj" });
			expect((await done).args[0]).toMatch(/Cannot locate architecture_visualizer_runner\.py/);
		});
	});

	describe("delta", () => {
		it("passes the task's files, summary and force flag, and sends the delta record", async () => {
			backend.script({
				out: [sentinel({ status: "success", action: "delta", delta: DELTA })],
			});
			const statuses = record(service, "delta-status", "status");
			const done = nextEvent(service, "complete");
			await service.delta({
				projectDir: "/proj",
				specDir: "/proj/spec",
				changedFiles: ["a.ts", "b.ts"],
				taskSummary: "add b",
				force: true,
				model: "custom-model",
			});
			await done;
			expect(backend.seen().argv).toEqual([
				"--action",
				"delta",
				"--project-dir",
				"/proj",
				"--spec-dir",
				"/proj/spec",
				"--changed-files",
				"a.ts\nb.ts",
				"--task-summary",
				"add b",
				"--force",
				"--model",
				"custom-model",
			]);
			expect(statuses).toEqual([
				["status", "Comparing this task against the baseline..."],
				["delta-status", DELTA],
			]);
		});

		it("sends the record even when the run reports an error, and leaves flags out when unset", async () => {
			backend.script({
				out: [sentinel({ status: "error", action: "delta", error: "unreliable", delta: DELTA })],
			});
			const seen = record(service, "delta-status");
			const done = nextEvent(service, "error");
			await service.delta({ projectDir: "/p", specDir: "/p/s", changedFiles: [] });
			expect((await done).args[0]).toBe("unreliable");
			expect(seen).toEqual([["delta-status", DELTA]]);
			expect(backend.seen().argv).toEqual([
				"--action",
				"delta",
				"--project-dir",
				"/p",
				"--spec-dir",
				"/p/s",
			]);
		});

		it("sends no record for a delta result without one", async () => {
			backend.script({ out: [sentinel({ status: "success", action: "delta" })] });
			const seen = record(service, "delta-status");
			const done = nextEvent(service, "complete");
			await service.delta({ projectDir: "/p", specDir: "/p/s" });
			await done;
			expect(seen).toEqual([]);
		});
	});

	describe("finding the backend", () => {
		let root: string;
		const cwd = process.cwd();

		beforeEach(() => {
			// Resolved: process.cwd() reads /private/var/… for /var/… on macOS.
			root = realpathSync(mkdtempSync(path.join(tmpdir(), "wp-arch-find-")));
		});

		afterEach(() => {
			process.chdir(cwd);
			h.userData = "/nonexistent-user-data";
			rmSync(root, { recursive: true, force: true });
		});

		function backendAt(dir: string) {
			mkdirSync(path.join(dir, "runners"), { recursive: true });
			writeFileSync(path.join(dir, "runners", RUNNER), "", "utf-8");
		}

		it("looks next to the user data folder first, then under the cwd", async () => {
			h.userData = path.join(root, "userData");
			backendAt(path.join(root, "auto-claude"));
			const fresh = new ArchitectureVisualizerService();
			fresh.configure(path.join(root, "missing-python"));
			expect((await fresh.doctor("/p")).error).toMatch(/ENOENT/);
			expect(h.runnerEnv).toHaveBeenLastCalledWith(path.join(root, "userData", "..", "auto-claude"));

			const second = new ArchitectureVisualizerService();
			second.configure(path.join(root, "missing-python"));
			h.userData = "/nonexistent-user-data";
			backendAt(path.join(root, "apps", "backend"));
			process.chdir(root);
			await second.doctor("/p");
			expect(h.runnerEnv).toHaveBeenLastCalledWith(path.join(root, "apps", "backend"));
		});

		it("falls back to the packaged resources, and gives up when nothing is there", async () => {
			const realResources = process.resourcesPath;
			process.chdir(root);
			try {
				Object.defineProperty(process, "resourcesPath", {
					value: undefined,
					configurable: true,
				});
				const none = new ArchitectureVisualizerService();
				expect((await none.doctor("/p")).error).toBe(
					"architecture_visualizer_runner.py not found",
				);

				Object.defineProperty(process, "resourcesPath", { value: root, configurable: true });
				backendAt(path.join(root, "backend"));
				const packaged = new ArchitectureVisualizerService();
				packaged.configure(path.join(root, "missing-python"));
				await packaged.doctor("/p");
				expect(h.runnerEnv).toHaveBeenLastCalledWith(path.join(root, "backend"));
			} finally {
				Object.defineProperty(process, "resourcesPath", {
					value: realResources,
					configurable: true,
				});
			}
		});
	});

	it("exports a shared instance", () => {
		expect(architectureVisualizerService).toBeInstanceOf(ArchitectureVisualizerService);
	});
});
