import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StandInBackend, nextEvent, record, standInBackend } from "./stand-in-runner";

const h = vi.hoisted(() => ({
	runnerEnv: vi.fn(async (_backend: string, _opts?: unknown) => ({
		...(process.env as Record<string, string>),
		STAND_IN_MARK: "nlgit",
	})),
	exists: null as null | ((p: string) => boolean),
}));

vi.mock("../utils/python-runner-env", () => ({ pythonRunnerEnv: h.runnerEnv }));
vi.mock("node:fs", async (orig) => {
	const real = await orig<typeof import("node:fs")>();
	return { ...real, existsSync: (p: string) => (h.exists ? h.exists(p) : real.existsSync(p)) };
});

import {
	NaturalLanguageGitService,
	naturalLanguageGitService,
} from "../natural-language-git-service";

const RUNNER = "natural_language_git_runner.py";
const RESULT = {
	generatedCommand: "git log --oneline -5",
	explanation: "Shows the last five commits",
	executionOutput: "abc first",
	success: true,
};

describe("NaturalLanguageGitService", () => {
	let backend: StandInBackend;
	let service: NaturalLanguageGitService;

	beforeEach(() => {
		backend = standInBackend(RUNNER);
		service = new NaturalLanguageGitService();
		service.configure(backend.python, backend.dir);
		// The IPC layer always listens; an EventEmitter throws on an unheard "error".
		service.on("error", () => {});
		h.exists = null;
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		service.cancel();
		backend.cleanup();
		vi.restoreAllMocks();
	});

	it("streams status lines and completes with the structured result", async () => {
		const line = `__GIT_RESULT__:${JSON.stringify(RESULT)}\n`;
		backend.script({
			out: ["__STATUS__:Thinking\n", "log text\n\n", "__GIT_RESULT__:{cut\n", line.slice(0, 20), line.slice(20)],
			err: "progress on stderr",
		});
		const seen = record(service, "status", "stream-chunk");
		const done = nextEvent(service, "complete", "error");
		await service.execute({
			projectPath: "/repo",
			command: "show the last five commits",
			model: "opus",
			thinkingLevel: "medium",
		});
		expect(await done).toEqual({ event: "complete", args: [RESULT] });
		expect(seen).toEqual([
			["status", "Processing natural language command..."],
			["status", "Thinking"],
			["stream-chunk", "log text\n"],
			["status", "Command executed"],
		]);
		const run = backend.seen();
		expect(run.argv).toEqual([
			"--project-dir",
			"/repo",
			"--command",
			"show the last five commits",
			"--model",
			expect.stringMatching(/^claude-opus/),
			"--thinking-level",
			"medium",
		]);
		expect(h.runnerEnv).toHaveBeenCalledWith(backend.dir, { page: "natural-language-git" });
		expect(console.error).toHaveBeenCalledWith(
			"[NaturalLanguageGit] Failed to parse result:",
			expect.any(Error),
		);
	});

	it("passes an unknown model through as is", async () => {
		backend.script({ out: [`__GIT_RESULT__:${JSON.stringify(RESULT)}\n`] });
		const done = nextEvent(service, "complete");
		await service.execute({ projectPath: "/r", command: "c", model: "llama" });
		await done;
		expect(backend.seen().argv.slice(-2)).toEqual(["--model", "llama"]);
	});

	it.each([
		["Rate limit", "Rate limit reached. Please try again in a few moments."],
		["rate_limit", "Rate limit reached. Please try again in a few moments."],
		["authentication", "Authentication error. Please check your Claude credentials in Settings."],
		["CLAUDE_OAUTH_TOKEN", "Authentication error. Please check your Claude credentials in Settings."],
		["fatal: not a git repository", "Command execution failed (exit code 128). fatal: not a git repository"],
	])("explains a failure mentioning %s", async (err, message) => {
		backend.script({ err, code: 128 });
		const done = nextEvent(service, "error");
		await service.execute({ projectPath: "/r", command: "c" });
		expect((await done).args[0]).toBe(message);
	});

	it("reports a run that printed text but no result, or nothing at all", async () => {
		backend.script({ out: ["__ERROR__:refused\n", "I cannot\n"] });
		const errors = record(service, "error");
		await service.execute({ projectPath: "/r", command: "c" });
		await vi.waitFor(() => expect(errors).toHaveLength(2));
		expect(errors).toEqual([
			["error", "refused"],
			["error", "Command completed but no structured result: I cannot"],
		]);

		backend.script({});
		const done = nextEvent(service, "error");
		await service.execute({ projectPath: "/r", command: "c" });
		expect((await done).args[0]).toBe("Command execution completed but produced no output.");
	});

	it("reports an interpreter that cannot start", async () => {
		service.configure(path.join(backend.dir, "missing-python"));
		const done = nextEvent(service, "error");
		await service.execute({ projectPath: "/r", command: "c" });
		expect((await done).args[0]).toMatch(/^Failed to start Git processor: .*ENOENT/);
	});

	it("cancels silently, and a new run replaces the old one", async () => {
		expect(service.cancel()).toBe(false);
		backend.script({ sleepMs: 10_000 });
		const seen = record(service, "complete", "error");
		await service.execute({ projectPath: "/r", command: "slow" });
		backend.script({ out: [`__GIT_RESULT__:${JSON.stringify(RESULT)}\n`] });
		const done = nextEvent(service, "complete");
		await service.execute({ projectPath: "/r", command: "fast" });
		await done;
		service.configure(path.join(backend.dir, "missing-python"));
		await service.execute({ projectPath: "/r", command: "c" });
		expect(service.cancel()).toBe(true);
		await new Promise((r) => setTimeout(r, 300));
		expect(seen).toEqual([["complete", RESULT]]);
	});

	describe("finding the backend", () => {
		it("refuses when no backend exists anywhere", async () => {
			h.exists = () => false;
			const done = nextEvent(service, "error");
			await service.execute({ projectPath: "/r", command: "c" });
			expect((await done).args[0]).toMatch(/Cannot locate natural_language_git_runner\.py/);
		});

		it("refuses when the configured folder has the marker but no runner file", async () => {
			const runner = path.join(backend.dir, "runners", RUNNER);
			h.exists = (p) => p !== runner;
			const done = nextEvent(service, "error");
			await service.execute({ projectPath: "/r", command: "c" });
			expect((await done).args[0]).toBe(
				"natural_language_git_runner.py not found in auto-claude directory",
			);
		});

		it("falls back to the packaged resources and the source tree", async () => {
			const { app } = await import("electron");
			const realPackaged = app.isPackaged;
			const realResources = process.resourcesPath;
			(app as { isPackaged: boolean }).isPackaged = true;
			Object.defineProperty(process, "resourcesPath", { value: path.dirname(backend.dir), configurable: true });
			try {
				const fresh = new NaturalLanguageGitService();
				fresh.on("error", () => {});
				fresh.configure(path.join(backend.dir, "missing-python"), path.join(backend.dir, "gone"));
				const done = nextEvent(fresh, "error");
				await fresh.execute({ projectPath: "/r", command: "c" });
				expect((await done).args[0]).toMatch(/^Failed to start/);
				expect(h.runnerEnv).toHaveBeenLastCalledWith(
					expect.stringMatching(/backend$/),
					{ page: "natural-language-git" },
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

	it("exports a shared instance", () => {
		expect(naturalLanguageGitService).toBeInstanceOf(NaturalLanguageGitService);
	});
});
