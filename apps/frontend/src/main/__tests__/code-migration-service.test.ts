import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StandInBackend, nextEvent, record, standInBackend } from "./stand-in-runner";

const h = vi.hoisted(() => ({
	runnerEnv: vi.fn(async (_backend: string) => ({
		...(process.env as Record<string, string>),
		STAND_IN_MARK: "migration",
	})),
	userData: "/nonexistent-user-data",
}));

vi.mock("../utils/python-runner-env", () => ({ pythonRunnerEnv: h.runnerEnv }));
vi.mock("electron", () => ({ app: { getPath: () => h.userData } }));

import { type CodeMigrationRequest, CodeMigrationService, codeMigrationService } from "../code-migration-service";

const RUNNER = "code_migration_runner.py";
const REQUEST: CodeMigrationRequest = { projectDir: "/proj", migrationDescription: "React 18 to 19" };

describe("CodeMigrationService", () => {
	let backend: StandInBackend;
	let service: CodeMigrationService;

	beforeEach(() => {
		backend = standInBackend(RUNNER);
		service = new CodeMigrationService();
		service.configure(backend.python, backend.dir);
		// The IPC layer always listens; an EventEmitter throws on an unheard "error".
		service.on("error", () => undefined);
		vi.spyOn(console, "error").mockImplementation(() => undefined);
	});

	afterEach(() => {
		service.cancel();
		backend.cleanup();
		vi.restoreAllMocks();
	});

	it("reports phases and progress, and completes with a large result split across reads", async () => {
		const result = {
			status: "success",
			migration_description: "React 18 to 19",
			dry_run: true,
			plan: { migration_id: "m1", description: "x".repeat(120_000) },
			execution: { status: "skipped" },
			summary: { migration_id: "m1", description: "d", dry_run: true, plan_status: "ok", execution_status: "skipped", files_modified: 0 },
		};
		const line = `__MIGRATION_RESULT__:${JSON.stringify(result)}\n`;
		backend.script({
			out: [
				"1. Phase one: analysis\n",
				'__TASK_PROGRESS__:{"current": 1, "total": 2, "file": "a.tsx"}\n',
				"__TASK_PROGRESS__:{broken\n",
				"plain output\n\n",
				"__MIGRATION_RESULT__:{cut\n",
				line.slice(0, 1000),
				line.slice(1000),
			],
			err: "warming up",
		});
		const seen = record(service, "status", "stream-chunk", "task-progress");
		const done = nextEvent(service, "complete", "error");
		await service.startMigration({ ...REQUEST, model: "sonnet", thinkingLevel: "high", dryRun: true, batchSize: 5 });
		const outcome = await done;
		expect(outcome).toEqual({ event: "complete", args: [result] });
		expect(seen).toEqual([
			["status", "Initializing Code Migration Agent..."],
			["stream-chunk", "1. Phase one: analysis\n"],
			["status", "Phase one: analysis"],
			["task-progress", { current: 1, total: 2, file: "a.tsx" }],
			["stream-chunk", "plain output\n"],
			["status", "Migration complete"],
		]);
		expect(backend.seen().argv).toEqual([
			"--project-dir",
			"/proj",
			"--migration-description",
			"React 18 to 19",
			"--model",
			expect.stringMatching(/^claude-sonnet/),
			"--thinking-level",
			"high",
			"--dry-run",
			"--batch-size",
			"5",
		]);
		expect(backend.seen().env.STAND_IN_MARK).toBe("migration");
		expect(console.error).toHaveBeenCalledWith("[CodeMigration]", "warming up");
	});

	it("completes with an empty summary from plain output, and passes an unknown model as is", async () => {
		backend.script({ out: ["done without a result"] });
		const done = nextEvent(service, "complete", "error");
		await service.startMigration({ ...REQUEST, model: "custom-model" });
		expect(await done).toEqual({
			event: "complete",
			args: [{ status: "success", migration_description: "", dry_run: false, plan: {}, execution: {}, summary: { files_modified: 0 } }],
		});
		expect(backend.seen().argv.slice(-2)).toEqual(["--model", "custom-model"]);
	});

	it.each([
		[{ err: "anthropic rate_limit_error", code: 1 }, "Rate limit reached. Please try again in a few moments."],
		[{ out: ["rate_limit hit\n"], code: 2 }, "Rate limit reached. Please try again in a few moments."],
		[{ err: "Traceback: boom", code: 1 }, "Migration failed (exit code 1). Traceback: boom"],
		[{}, "Migration failed (exit code 0). "],
	])("explains a run that ends without a result (%o)", async (script, message) => {
		backend.script(script);
		const done = nextEvent(service, "error");
		await service.startMigration(REQUEST);
		expect((await done).args[0]).toBe(message);
	});

	it("reports an interpreter that cannot start", async () => {
		service.configure(path.join(backend.dir, "missing-python"));
		const done = nextEvent(service, "error");
		await service.startMigration(REQUEST);
		expect((await done).args[0]).toMatch(/^Failed to start code migration: .*ENOENT/);
	});

	it("cancels silently, and a new run replaces the old one", async () => {
		expect(service.cancel()).toBe(false);
		backend.script({ sleepMs: 10_000 });
		const seen = record(service, "complete", "error");
		await service.startMigration(REQUEST);
		backend.script({ out: ["second run\n"] });
		const done = nextEvent(service, "complete");
		await service.startMigration(REQUEST);
		await done;
		service.configure(path.join(backend.dir, "missing-python"));
		await service.startMigration(REQUEST);
		expect(service.cancel()).toBe(true);
		await new Promise((r) => setTimeout(r, 300));
		expect(seen).toHaveLength(1);
	});

	it("refuses when the configured backend has no runner", async () => {
		rmSync(path.join(backend.dir, "runners", RUNNER));
		const done = nextEvent(service, "error");
		await service.startMigration(REQUEST);
		expect((await done).args[0]).toBe("code_migration_runner.py not found");
	});

	describe("finding the backend", () => {
		let root: string;
		const cwd = process.cwd();

		beforeEach(() => {
			// Resolved: process.cwd() reads /private/var/… for /var/… on macOS.
			root = realpathSync(mkdtempSync(path.join(tmpdir(), "wp-migration-find-")));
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

		it("looks next to the user data folder, then under the cwd, else refuses", async () => {
			process.chdir(root);
			const none = new CodeMigrationService();
			none.on("error", () => undefined);
			let done = nextEvent(none, "error");
			await none.startMigration(REQUEST);
			expect((await done).args[0]).toBe("WorkPilot AI source not found. Cannot locate code_migration_runner.py");

			h.userData = path.join(root, "userData");
			backendAt(path.join(root, "auto-claude"));
			const first = new CodeMigrationService();
			first.on("error", () => undefined);
			first.configure(path.join(root, "missing-python"));
			done = nextEvent(first, "error");
			await first.startMigration(REQUEST);
			await done;
			expect(h.runnerEnv).toHaveBeenLastCalledWith(path.join(root, "userData", "..", "auto-claude"));

			h.userData = "/nonexistent-user-data";
			backendAt(path.join(root, "apps", "backend"));
			const second = new CodeMigrationService();
			second.on("error", () => undefined);
			second.configure(path.join(root, "missing-python"));
			done = nextEvent(second, "error");
			await second.startMigration(REQUEST);
			await done;
			expect(h.runnerEnv).toHaveBeenLastCalledWith(path.join(root, "apps", "backend"));
		});
	});

	it("exports a shared instance", () => {
		expect(codeMigrationService).toBeInstanceOf(CodeMigrationService);
	});
});
