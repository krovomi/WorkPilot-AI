import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StandInBackend, nextEvent, record, standInBackend } from "./stand-in-runner";

const h = vi.hoisted(() => ({
	runnerEnv: vi.fn(async (_backend: string) => ({
		...(process.env as Record<string, string>),
		STAND_IN_MARK: "mesh",
	})),
	exists: null as null | ((p: string) => boolean),
}));

vi.mock("../utils/python-runner-env", () => ({ pythonRunnerEnv: h.runnerEnv }));
vi.mock("node:fs", async (orig) => {
	const real = await orig<typeof import("node:fs")>();
	return { ...real, existsSync: (p: string) => (h.exists ? h.exists(p) : real.existsSync(p)) };
});

import { ContextMeshService, contextMeshService } from "../context-mesh-service";

const RUNNER = "context_mesh_runner.py";
const ev = (event: object) => `CONTEXT_MESH_EVENT:${JSON.stringify(event)}\n`;

describe("ContextMeshService", () => {
	let backend: StandInBackend;
	let service: ContextMeshService;

	beforeEach(() => {
		backend = standInBackend(RUNNER);
		service = new ContextMeshService();
		service.configure(backend.python, backend.dir);
		// The IPC layer always listens; an EventEmitter throws on an unheard "error".
		service.on("error", () => {});
		h.exists = null;
	});

	afterEach(() => {
		service.cancel();
		backend.cleanup();
	});

	it("streams events and completes with the result, even split across reads", async () => {
		const big = { projects: "p".repeat(100_000) };
		const complete = ev({ type: "complete", data: big });
		backend.script({
			out: [
				ev({ type: "status", message: "Scanning" }),
				ev({ type: "stream_chunk", data: "chunk" }),
				ev({ type: "other" }),
				"CONTEXT_MESH_EVENT:{bad\n",
				"plain\n\n",
				complete.slice(0, 500),
				complete.slice(500),
			],
		});
		const seen = record(service, "status", "stream-chunk");
		const done = nextEvent(service, "complete", "error");
		await service.execute({ command: "analyze", model: "haiku", thinkingLevel: "low" });
		expect(await done).toEqual({ event: "complete", args: [big] });
		expect(seen).toEqual([
			["status", "Running context mesh: analyze..."],
			["status", "Scanning"],
			["stream-chunk", "chunk"],
			["stream-chunk", "plain\n"],
		]);
		const run = backend.seen();
		expect(run.argv).toEqual([
			"analyze",
			"--model",
			expect.stringMatching(/^claude-haiku/),
			"--thinking-level",
			"low",
		]);
		expect(run.cwd).toBe(backend.dir);
		expect(run.env.STAND_IN_MARK).toBe("mesh");
	});

	it.each([
		["register", { projectDir: "/p" }, ["register", "--project-dir", "/p"]],
		["unregister", { projectDir: "/p" }, ["unregister", "--project-dir", "/p"]],
		[
			"recommendations",
			{ projectDir: "/p", phase: "coding", model: "x" },
			["recommendations", "--project-dir", "/p", "--phase", "coding"],
		],
		["summary", { projectDir: "/p", phase: "coding" }, ["summary"]],
		["analyze", { model: "my-model" }, ["analyze", "--model", "my-model"]],
		["analyze", {}, ["analyze"]],
	] as const)("builds the %s arguments", async (command, extra, argv) => {
		backend.script({ out: [ev({ type: "complete", data: {} })] });
		const done = nextEvent(service, "complete");
		await service.execute({ command, ...extra });
		await done;
		expect(backend.seen().argv).toEqual(argv);
	});

	it.each([
		["Rate limit", "Rate limit reached. Please try again in a few moments."],
		["rate_limit", "Rate limit reached. Please try again in a few moments."],
		["authentication", "Authentication error. Please check your credentials in Settings."],
		["CLAUDE_OAUTH_TOKEN", "Authentication error. Please check your credentials in Settings."],
		["boom", "Context mesh operation failed (exit code 1). boom"],
	])("explains a failure mentioning %s", async (err, message) => {
		backend.script({ err, code: 1 });
		const done = nextEvent(service, "error");
		await service.execute({ command: "summary" });
		expect((await done).args[0]).toBe(message);
	});

	it("reports the runner's own error event, then the missing result", async () => {
		backend.script({ out: [ev({ type: "error", message: "No projects" })] });
		const errors = record(service, "error");
		await service.execute({ command: "summary" });
		await vi.waitFor(() => expect(errors).toHaveLength(2));
		expect(errors).toEqual([
			["error", "No projects"],
			["error", "Context mesh operation completed but produced no output."],
		]);
	});

	it("reports an interpreter that cannot start", async () => {
		service.configure(path.join(backend.dir, "missing-python"));
		const done = nextEvent(service, "error");
		await service.execute({ command: "summary" });
		expect((await done).args[0]).toMatch(/^Failed to start context mesh operation: .*ENOENT/);
	});

	it("cancels silently, and a new run replaces the old one", async () => {
		expect(service.cancel()).toBe(false);
		backend.script({ sleepMs: 10_000 });
		const seen = record(service, "complete", "error");
		await service.execute({ command: "summary" });
		backend.script({ out: [ev({ type: "complete", data: { n: 2 } })] });
		const done = nextEvent(service, "complete");
		await service.execute({ command: "summary" });
		await done;
		service.configure(path.join(backend.dir, "missing-python"));
		await service.execute({ command: "summary" });
		expect(service.cancel()).toBe(true);
		await new Promise((r) => setTimeout(r, 300));
		expect(seen).toEqual([["complete", { n: 2 }]]);
	});

	it("refuses when the runner is missing, or no backend can be found", async () => {
		service.configure(undefined, path.join(backend.dir, "nowhere"));
		let done = nextEvent(service, "error");
		await service.execute({ command: "summary" });
		expect((await done).args[0]).toBe("context_mesh_runner.py not found");

		const { app } = await import("electron");
		const realPackaged = app.isPackaged;
		const realResources = process.resourcesPath;
		(app as { isPackaged: boolean }).isPackaged = true;
		Object.defineProperty(process, "resourcesPath", { value: backend.dir, configurable: true });
		const looked: string[] = [];
		h.exists = (p) => {
			looked.push(p);
			return false;
		};
		try {
			const fresh = new ContextMeshService();
			fresh.on("error", () => {});
			done = nextEvent(fresh, "error");
			await fresh.execute({ command: "summary" });
			expect((await done).args[0]).toMatch(/Cannot locate context_mesh_runner\.py/);
			expect(looked).toHaveLength(4);
			expect(looked[0]).toBe(path.join(backend.dir, "backend", "runners", RUNNER));
		} finally {
			(app as { isPackaged: boolean }).isPackaged = realPackaged;
			Object.defineProperty(process, "resourcesPath", {
				value: realResources,
				configurable: true,
			});
		}
	});

	it("finds the source tree's backend when none was configured", async () => {
		const fresh = new ContextMeshService();
		fresh.on("error", () => {});
		fresh.configure(path.join(backend.dir, "missing-python"));
		const done = nextEvent(fresh, "error");
		await fresh.execute({ command: "summary" });
		expect((await done).args[0]).toMatch(/^Failed to start/);
		expect(h.runnerEnv).toHaveBeenLastCalledWith(expect.stringMatching(/backend$/));
	});

	it("exports a shared instance", () => {
		expect(contextMeshService).toBeInstanceOf(ContextMeshService);
	});
});
