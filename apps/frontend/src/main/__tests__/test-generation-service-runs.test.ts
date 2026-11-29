/**
 * The test generation service against a stand-in runner: the arguments of
 * each action, the live events it forwards, the pre-flight questions that
 * must never disturb a generation, and the review card a writing run commits to.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StandInBackend, nextEvent, record, standInBackend } from "./stand-in-runner";

const RUNNER = "test_generation_runner.py";
const RESULT = "__TEST_GENERATION_RESULT__:";
const PROJECT = path.join(tmpdir(), "wp-tg-project");
const WORKTREE = path.join(PROJECT, ".workpilot", "worktrees", "tasks", "007-tests");

interface FakeRun {
	root: string;
	map: (target: string | undefined) => string | undefined;
	finish: ReturnType<typeof vi.fn>;
	abandon: ReturnType<typeof vi.fn>;
}

const h = vi.hoisted(() => ({
	open: vi.fn(),
	project: undefined as undefined | { path: string },
	card: null as null | { worktreePath: string },
	language: "en",
	userData: "/nonexistent-user-data",
	appPath: "/nonexistent-app",
}));

vi.mock("electron", () => ({
	app: { getPath: () => h.userData, getAppPath: () => h.appPath },
}));
vi.mock("../ipc-handlers/github/utils/runner-env", () => ({
	getRunnerEnv: async (extra: Record<string, string>) => ({
		...(process.env as Record<string, string>),
		STAND_IN_MARK: "tests",
		...extra,
	}),
}));
vi.mock("../generated-review/review-run", () => ({
	openReviewRun: (...args: unknown[]) => h.open(...args),
	findLocalProject: () => h.project,
	ReviewUnavailableError: class ReviewUnavailableError extends Error {
		constructor(
			message: string,
			readonly details?: string,
		) {
			super(message);
		}
	},
}));
vi.mock("../generated-review/review-card", () => ({ findOpenReviewCard: () => h.card }));
vi.mock("../app-language", () => ({ getAppLanguage: () => h.language }));

const { TestGenerationService, testGenerationService } = await import("../test-generation-service");
const { ReviewUnavailableError } = await import("../generated-review/review-run");

/** A review run whose worktree mirrors PROJECT. */
function fakeRun(committed = true): FakeRun {
	return {
		root: WORKTREE,
		map: (target) =>
			target?.startsWith(PROJECT + path.sep) ? path.join(WORKTREE, path.relative(PROJECT, target)) : undefined,
		finish: vi.fn(async (step: unknown) => ({ committed, step, taskId: "007-tests" })),
		abandon: vi.fn(async () => undefined),
	};
}

const inProject = (...parts: string[]) => path.join(PROJECT, ...parts);
const result = (payload: unknown) => `${RESULT}${JSON.stringify(payload)}\n`;

describe("TestGenerationService", () => {
	let backend: StandInBackend;
	let service: InstanceType<typeof TestGenerationService>;
	let run: FakeRun;

	beforeEach(() => {
		backend = standInBackend(RUNNER);
		service = new TestGenerationService();
		service.configure(backend.python, backend.dir);
		service.on("error", () => undefined);
		run = fakeRun();
		h.open.mockReset().mockResolvedValue(run);
		h.project = undefined;
		h.card = null;
		h.language = "en";
		vi.spyOn(console, "error").mockImplementation(() => undefined);
	});

	afterEach(() => {
		service.cancel();
		vi.useRealTimers();
		backend.cleanup();
		vi.restoreAllMocks();
	});

	describe("analysing coverage", () => {
		it("passes the file, the existing tests and the project, and sends the result as is", async () => {
			backend.script({ out: [result({ coverage: 42 })] });
			const done = nextEvent(service, "result", "error");
			await service.analyzeCoverage("/src/a.py", "/tests/test_a.py", "/proj");
			expect(await done).toEqual({ event: "result", args: [{ coverage: 42 }] });
			const seen = backend.seen();
			expect(seen.argv).toEqual([
				"--action",
				"analyze-coverage",
				"--file-path",
				"/src/a.py",
				"--existing-test-path",
				"/tests/test_a.py",
				"--project-path",
				"/proj",
			]);
			expect(seen.cwd).toBe(backend.dir);
			expect(seen.env.STAND_IN_MARK).toBe("tests");
			expect(h.open).not.toHaveBeenCalled();

			backend.script({ out: [result({ coverage: 1 })] });
			const second = nextEvent(service, "result");
			await service.analyzeCoverage("/src/a.py");
			await second;
			expect(backend.seen().argv).toEqual(["--action", "analyze-coverage", "--file-path", "/src/a.py"]);
		});
	});

	describe("generating", () => {
		it("writes unit tests into the card's worktree and commits them with the run's log", async () => {
			backend.script({
				out: [
					'__TG_EVENT__:{"type": "stage", "stage": "detect", "language": "python", "framework": "pytest"}\n',
					'__TG_EVENT__:{"type": "stage", "stage": "write", "status": "done", "detail": "tests/test_a.py"}\n',
					'__TG_EVENT__:{"type": "stage", "stage": "done"}\n',
					'__TG_EVENT__:{"type": "code", "delta": "def test_a():"}\n',
					'__TG_EVENT__:{"type": "other"}\n',
					"__TG_EVENT__:{broken\n",
					"  Writing tests  \n\n",
					result({ files: ["tests/test_a.py"] }),
				],
			});
			const seen = record(service, "progress", "code", "status");
			const done = nextEvent(service, "complete", "error");
			await service.generateUnitTests(
				inProject("src", "a.py"),
				inProject("tests", "test_old.py"),
				90,
				PROJECT,
				inProject("tests"),
				["pytest", "hypothesis"],
			);
			expect(await done).toEqual({
				event: "complete",
				args: [
					{
						files: ["tests/test_a.py"],
						review: expect.objectContaining({ committed: true, taskId: "007-tests" }),
					},
				],
			});
			expect(h.open).toHaveBeenCalledWith(PROJECT, "test-studio", "a.py");
			expect(backend.seen().argv).toEqual([
				"--action",
				"generate-unit",
				"--file-path",
				path.join(WORKTREE, "src", "a.py"),
				"--coverage-target",
				"90",
				"--project-path",
				WORKTREE,
				"--existing-test-path",
				path.join(WORKTREE, "tests", "test_old.py"),
				"--test-dir",
				path.join(WORKTREE, "tests"),
				"--test-libraries",
				"pytest,hypothesis",
			]);
			expect(seen.map(([event]) => event)).toEqual([
				"progress",
				"progress",
				"progress",
				"code",
				"status",
				"status",
			]);
			expect(seen.at(-1)).toEqual(["status", "Test generation complete"]);
			expect(run.finish).toHaveBeenCalledWith({
				message: "test: add generated unit tests for a.py",
				summary: "Unit tests for a.py",
				log: ["detect: python · pytest", "write (done): tests/test_a.py", "done", "Writing tests"],
			});
			expect(console.error).toHaveBeenCalledWith("[TestGeneration] Failed to parse event:", expect.any(Error));
		});

		it("asks for 80 % by default, and keeps a run that wrote nothing off the card", async () => {
			backend.script({ out: [result(7)] });
			run = fakeRun(false);
			h.open.mockResolvedValue(run);
			const done = nextEvent(service, "complete", "error");
			await service.generateUnitTests(inProject("src", "a.py"), undefined, undefined, PROJECT);
			expect(await done).toEqual({ event: "complete", args: [{ result: 7, review: null }] });
			expect(backend.seen().argv).toEqual([
				"--action",
				"generate-unit",
				"--file-path",
				path.join(WORKTREE, "src", "a.py"),
				"--coverage-target",
				"80",
				"--project-path",
				WORKTREE,
			]);
		});

		it("writes E2E tests for a user story, naming the module inside the worktree", async () => {
			h.language = "fr-FR";
			backend.script({ out: [result({ ok: 1 })] });
			const done = nextEvent(service, "complete", "error");
			await service.generateE2ETests("As a user I log in", inProject("src", "login"), PROJECT, inProject("e2e"), ["playwright"]);
			expect((await done).event).toBe("complete");
			expect(backend.seen().argv).toEqual([
				"--action",
				"generate-e2e",
				"--user-story",
				"As a user I log in",
				"--target-module",
				path.join(WORKTREE, "src", "login"),
				"--project-path",
				WORKTREE,
				"--test-dir",
				path.join(WORKTREE, "e2e"),
				"--test-libraries",
				"playwright",
			]);
			expect(run.finish).toHaveBeenCalledWith(
				expect.objectContaining({ summary: "Tests E2E : login", message: "test: add generated e2e tests for login" }),
			);
		});

		it("keeps a module name that is no path, and names the run after the story without one", async () => {
			backend.script({ out: [result({ ok: 1 })] });
			const done = nextEvent(service, "complete", "error");
			await service.generateE2ETests("Checkout works", "", PROJECT);
			await done;
			expect(h.open).toHaveBeenCalledWith(PROJECT, "test-studio", "Checkout works");
			expect(backend.seen().argv.slice(4, 6)).toEqual(["--target-module", ""]);
			expect(backend.seen().argv).toHaveLength(8);
		});

		it("writes TDD tests for a known language, falling back on a function snippet", async () => {
			backend.script({ out: [result({ ok: 1 })] });
			let done = nextEvent(service, "complete", "error");
			await service.generateTDDTests("Parse a date\nwith time zones", "python", "class", PROJECT, inProject("tests"), ["pytest"]);
			await done;
			expect(backend.seen().argv).toEqual([
				"--action",
				"generate-tdd",
				"--description",
				"Parse a date\nwith time zones",
				"--language",
				"python",
				"--snippet-type",
				"class",
				"--project-path",
				WORKTREE,
				"--test-dir",
				path.join(WORKTREE, "tests"),
				"--test-libraries",
				"pytest",
			]);
			expect(h.open).toHaveBeenLastCalledWith(PROJECT, "test-studio", "Parse a date");

			done = nextEvent(service, "complete", "error");
			await service.generateTDDTests("Sum", "python", "rm -rf", PROJECT);
			await done;
			expect(backend.seen().argv).toEqual([
				"--action",
				"generate-tdd",
				"--description",
				"Sum",
				"--language",
				"python",
				"--snippet-type",
				"function",
				"--project-path",
				WORKTREE,
			]);
		});

		it("refuses a language it does not know before opening anything", async () => {
			const done = nextEvent(service, "error");
			await service.generateTDDTests("x", `cobol${"!".repeat(50)}`, "function", PROJECT);
			expect((await done).args[0]).toMatchObject({
				code: "invalid_input",
				message: `"cobol${"!".repeat(35)}" is not a language the test generator supports.`,
			});
			expect(h.open).not.toHaveBeenCalled();
			expect(backend.ran()).toBe(false);
		});

		it("reports a card that cannot be prepared, whatever was thrown", async () => {
			h.open.mockRejectedValueOnce(new ReviewUnavailableError("Not a project of this computer.", "server project"));
			let done = nextEvent(service, "error");
			await service.generateE2ETests("s", "m", "/elsewhere");
			expect((await done).args[0]).toMatchObject({
				message: "Not a project of this computer.",
				code: "write_failed",
				stage: "write",
				details: "server project",
			});

			h.open.mockRejectedValueOnce(new Error("git worktree add failed"));
			done = nextEvent(service, "error");
			await service.generateTDDTests("d", "python", "api", PROJECT);
			expect((await done).args[0]).toMatchObject({
				message: "The review branch for these tests could not be prepared.",
				details: "git worktree add failed",
			});

			h.open.mockRejectedValueOnce("disk full");
			done = nextEvent(service, "error");
			await service.generateE2ETests("s", "m", PROJECT);
			expect((await done).args[0]).toMatchObject({ details: "disk full" });
			expect(backend.ran()).toBe(false);
		});

		it("joins a long run's log to its last lines", async () => {
			const lines = Array.from({ length: 405 }, (_, i) => `line ${i}`).join("\n");
			backend.script({ out: [`${lines}\n`, result({ ok: 1 })] });
			const done = nextEvent(service, "complete", "error");
			await service.generateUnitTests(inProject("a.py"), undefined, 50, PROJECT);
			await done;
			const log = (run.finish.mock.calls[0][0] as { log: string[] }).log;
			expect(log).toHaveLength(400);
			expect(log[0]).toBe("line 5");
		});

		it("reads a result that ends without a newline", async () => {
			backend.script({ out: ["Working\n", `${RESULT}{"ok": true}`] });
			const done = nextEvent(service, "complete", "error");
			await service.generateUnitTests(inProject("a.py"), undefined, 50, PROJECT);
			expect((await done).args[0]).toMatchObject({ ok: true });
		});

		it("says a parse failure of a result or an error line, then reports the run as empty", async () => {
			backend.script({ out: [`${RESULT}{cut\n`, "__TG_ERROR__:{cut\n"] });
			const done = nextEvent(service, "error");
			await service.generateUnitTests(inProject("a.py"), undefined, 50, PROJECT);
			expect((await done).args[0]).toMatchObject({ code: "no_output", exitCode: 0 });
			expect(console.error).toHaveBeenCalledWith("[TestGeneration] Failed to parse result:", expect.any(Error));
			expect(console.error).toHaveBeenCalledWith("[TestGeneration] Failed to parse error:", expect.any(Error));
			expect(run.abandon).toHaveBeenCalled();
		});

		it("hands back the files when the commit fails, and takes the card back", async () => {
			run.finish.mockRejectedValueOnce(new Error("nothing to commit"));
			run.abandon.mockRejectedValueOnce(new Error("already gone"));
			backend.script({ out: [result({ ok: 1 })] });
			let done = nextEvent(service, "error", "complete");
			await service.generateUnitTests(inProject("a.py"), undefined, 50, PROJECT);
			expect((await done).args[0]).toMatchObject({ code: "write_failed", details: "nothing to commit" });

			run.finish.mockRejectedValueOnce("index.lock");
			backend.script({ out: [result({ ok: 1 })] });
			done = nextEvent(service, "error", "complete");
			await service.generateUnitTests(inProject("a.py"), undefined, 50, PROJECT);
			expect((await done).args[0]).toMatchObject({ details: "index.lock" });
		});
	});

	describe("process failures", () => {
		it.each([
			["Error: insufficient_quota", "quota"],
			["HTTP 401 Unauthorized", "auth"],
			["request timed out", "timeout"],
			["getaddrinfo ENOTFOUND api", "network"],
			["ModuleNotFoundError: No module named 'x'", "provider_unavailable"],
			["PermissionError: [Errno 13]", "write_failed"],
		])("classifies %s as %s", async (err, code) => {
			backend.script({ err: `\u001b[31m${err}\u001b[0m ──`, code: 1 });
			const done = nextEvent(service, "error");
			await service.analyzeCoverage("/a.py");
			expect((await done).args[0]).toMatchObject({ code, exitCode: 1, details: err });
		});

		it("reports an interpreter that cannot start, once, and takes the card back", async () => {
			service.configure(path.join(backend.dir, "missing-python"));
			const errors = record(service, "error");
			await service.generateUnitTests(inProject("a.py"), undefined, 50, PROJECT);
			await vi.waitFor(() => expect(errors).toHaveLength(1));
			expect(errors[0][1]).toMatchObject({
				code: "provider_unavailable",
				message: expect.stringMatching(/^The Python interpreter could not be started: .*ENOENT/),
			});
			await vi.waitFor(() => expect(run.abandon).toHaveBeenCalled());
		});

		it("reports a backend without the runner script, and takes the card back", async () => {
			rmSync(path.join(backend.dir, "runners", RUNNER));
			// A card that cannot be taken back does not hide the reason either.
			run.abandon.mockRejectedValueOnce(new Error("card already gone"));
			const done = nextEvent(service, "error");
			await service.generateUnitTests(inProject("a.py"), undefined, 50, PROJECT);
			expect((await done).args[0]).toMatchObject({
				code: "backend_missing",
				details: `Expected file: ${path.join(backend.dir, "runners", RUNNER)}`,
			});
			expect(run.abandon).toHaveBeenCalled();
		});

		it("lets a newer run replace the one in flight without a word from the old one", async () => {
			backend.script({ sleepMs: 10_000 });
			const seen = record(service, "error", "result");
			await service.analyzeCoverage("/slow.py");
			backend.script({ out: [result({ fast: true })] });
			const done = nextEvent(service, "result");
			await service.analyzeCoverage("/fast.py");
			await done;
			await new Promise((r) => setTimeout(r, 200));
			expect(seen).toEqual([["result", { fast: true }]]);
		});
	});

	describe("pre-flight questions", () => {
		it("asks where the tests would go, inside the open card's worktree", async () => {
			h.project = { path: PROJECT };
			h.card = { worktreePath: WORKTREE };
			backend.script({
				out: [
					"noise\n",
					result({ destination: { directory: "tests", file_name: "test_a.py", candidates: [] } }),
				],
			});
			const destination = await service.resolveDestination(inProject("src", "a.py"), PROJECT, inProject("tests", "old.py"));
			expect(destination).toMatchObject({ directory: "tests", fileName: "test_a.py", path: "tests/test_a.py" });
			expect(backend.seen().argv).toEqual([
				"--action",
				"resolve-destination",
				"--file-path",
				path.join(WORKTREE, "src", "a.py"),
				"--project-path",
				WORKTREE,
				"--existing-test-path",
				path.join(WORKTREE, "tests", "old.py"),
			]);
		});

		it("keeps paths outside the project or relative, and asks the project itself without a card", async () => {
			h.project = { path: PROJECT };
			h.card = { worktreePath: WORKTREE };
			const elsewhere = path.join(tmpdir(), "wp-tg-elsewhere", "b.py");
			backend.script({ out: [result({})] });
			expect(await service.resolveDestination(elsewhere, PROJECT, "rel/old.py")).toBeNull();
			expect(backend.seen().argv).toEqual([
				"--action",
				"resolve-destination",
				"--file-path",
				elsewhere,
				"--project-path",
				WORKTREE,
				"--existing-test-path",
				"rel/old.py",
			]);

			h.card = null;
			expect(await service.resolveDestination(inProject("a.py"), PROJECT)).toBeNull();
			expect(backend.seen().argv).toEqual([
				"--action",
				"resolve-destination",
				"--file-path",
				inProject("a.py"),
				"--project-path",
				PROJECT,
			]);

			expect(await service.resolveDestination("/a.py")).toBeNull();
			expect(backend.seen().argv).toEqual(["--action", "resolve-destination", "--file-path", "/a.py"]);
		});

		it("asks which libraries the tests would use, naming only a known language", async () => {
			backend.script({ out: [result({ libraries: { libraries: [{ id: "pytest" }], missing: [] } })] });
			const selection = await service.resolveLibraries(inProject("a.py"), PROJECT, ["pytest"], "python");
			expect(selection?.libraries).toEqual([expect.objectContaining({ id: "pytest", name: "pytest" })]);
			expect(backend.seen().argv).toEqual([
				"--action",
				"resolve-libraries",
				"--file-path",
				inProject("a.py"),
				"--language",
				"python",
				"--project-path",
				PROJECT,
				"--test-libraries",
				"pytest",
			]);

			backend.script({ out: [result({})] });
			expect(await service.resolveLibraries("", undefined, [], "klingon")).toBeNull();
			expect(backend.seen().argv).toEqual(["--action", "resolve-libraries"]);
		});

		it("answers null for a runner that fails, prints no result, or a broken one", async () => {
			backend.script({ out: [`${RESULT}{cut\n`] });
			expect(await service.resolveDestination("/a.py")).toBeNull();
			backend.script({ out: ["nothing\n"], code: 1 });
			expect(await service.resolveDestination("/a.py")).toBeNull();
			service.configure(path.join(backend.dir, "missing-python"));
			expect(await service.resolveDestination("/a.py")).toBeNull();
		});

		it("answers null without a runner, and gives up on one that hangs", async () => {
			rmSync(path.join(backend.dir, "runners", RUNNER));
			expect(await service.resolveDestination("/a.py")).toBeNull();

			const lost = new TestGenerationService();
			expect(await lost.resolveDestination("/a.py")).toBeNull();

			const slow = standInBackend(RUNNER);
			try {
				slow.script({ sleepMs: 30_000 });
				const hung = new TestGenerationService();
				hung.configure(slow.python, slow.dir);
				vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
				const answer = hung.resolveDestination("/a.py");
				while (!slow.ran()) await new Promise((r) => setImmediate(r));
				vi.advanceTimersByTime(15_000);
				expect(await answer).toBeNull();
			} finally {
				vi.useRealTimers();
				slow.cleanup();
			}
		});

		it("does not cancel the generation in flight", async () => {
			backend.script({ sleepMs: 1_500, out: [result({ generated: true })] });
			const done = nextEvent(service, "result", "error");
			await service.analyzeCoverage("/a.py");
			const other = standInBackend(RUNNER);
			try {
				other.script({ out: [result({})] });
				const quiet = new TestGenerationService();
				quiet.configure(other.python, other.dir);
				await quiet.resolveDestination("/a.py");
			} finally {
				other.cleanup();
			}
			expect(await done).toEqual({ event: "result", args: [{ generated: true }] });
		});
	});

	describe("adding packages", () => {
		it("commits the manifests that changed on the card's branch", async () => {
			backend.script({ out: [result({ install: { ok: true, installed: ["xunit"], steps: [] } })] });
			const outcome = await service.addPackages(["xunit", "moq"], PROJECT, inProject("tests"), inProject("src", "A.cs"));
			expect(outcome.report).toMatchObject({ ok: true, installed: ["xunit"] });
			expect(outcome.review).toMatchObject({ committed: true });
			expect(h.open).toHaveBeenCalledWith(PROJECT, "test-studio", "xunit, moq");
			expect(backend.seen().argv).toEqual([
				"--action",
				"add-packages",
				"--project-path",
				WORKTREE,
				"--test-libraries",
				"xunit,moq",
				"--test-dir",
				path.join(WORKTREE, "tests"),
				"--file-path",
				path.join(WORKTREE, "src", "A.cs"),
			]);
			expect(run.finish).toHaveBeenCalledWith({
				message: "test: add test packages xunit, moq",
				summary: "Test packages: xunit, moq",
			});
		});

		it("takes the card back when nothing was installed, and hides a review with no commit", async () => {
			backend.script({ out: [result({ install: { ok: false, installed: [], reason: "offline" } })] });
			let outcome = await service.addPackages(["xunit"], PROJECT);
			expect(outcome).toEqual({ report: expect.objectContaining({ reason: "offline" }), review: null });
			expect(run.abandon).toHaveBeenCalled();
			expect(backend.seen().argv).toEqual(["--action", "add-packages", "--project-path", WORKTREE, "--test-libraries", "xunit"]);

			backend.script({ out: ["no answer\n"] });
			outcome = await service.addPackages(["xunit"], PROJECT);
			expect(outcome).toEqual({ report: null, review: null });

			run = fakeRun(false);
			h.open.mockResolvedValue(run);
			backend.script({ out: [result({ install: { ok: true, installed: ["xunit"] } })] });
			outcome = await service.addPackages(["xunit"], PROJECT);
			expect(outcome.review).toBeNull();
		});
	});

	describe("finding the backend", () => {
		let root: string;

		beforeEach(() => {
			root = mkdtempSync(path.join(tmpdir(), "wp-tg-find-"));
		});

		afterEach(() => {
			h.userData = "/nonexistent-user-data";
			h.appPath = "/nonexistent-app";
			rmSync(root, { recursive: true, force: true });
		});

		function runnerAt(dir: string): void {
			mkdirSync(path.join(dir, "runners"), { recursive: true });
			writeFileSync(path.join(dir, "runners", RUNNER), "", "utf-8");
		}

		it("looks next to the user data folder, then beside the app, and remembers the one it found", async () => {
			h.userData = path.join(root, "userData");
			runnerAt(path.join(root, "auto-claude", "apps", "backend"));
			const first = new TestGenerationService();
			first.on("error", () => undefined);
			first.configure(path.join(root, "missing-python"));
			let done = nextEvent(first, "error");
			await first.analyzeCoverage("/a.py");
			expect((await done).args[0]).toMatchObject({
				details: expect.stringContaining(`cwd: ${path.join(h.userData, "..", "auto-claude", "apps", "backend")}`),
			});
			h.userData = "/nonexistent-user-data";
			done = nextEvent(first, "error");
			await first.analyzeCoverage("/a.py");
			expect((await done).args[0]).toMatchObject({ code: "provider_unavailable" });

			h.appPath = path.join(root, "apps", "frontend");
			runnerAt(path.join(root, "apps", "backend"));
			const second = new TestGenerationService();
			second.on("error", () => undefined);
			second.configure(path.join(root, "missing-python"));
			done = nextEvent(second, "error");
			await second.analyzeCoverage("/a.py");
			expect((await done).args[0]).toMatchObject({
				details: expect.stringContaining(`cwd: ${path.join(h.appPath, "..", "..", "apps", "backend")}`),
			});
		});
	});

	it("keeps its paths when configured with nothing, and exports a shared instance", async () => {
		service.configure();
		backend.script({ out: [result({ ok: 1 })] });
		const done = nextEvent(service, "result");
		await service.analyzeCoverage("/a.py");
		await done;
		expect(backend.ran()).toBe(true);
		expect(service.cancel()).toBe(false);
		expect(testGenerationService).toBeInstanceOf(TestGenerationService);
	});
});
