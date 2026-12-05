import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StandInBackend, nextEvent, record, standInBackend } from "./stand-in-runner";

const h = vi.hoisted(() => ({
	runnerEnv: vi.fn(async (_backend: string) => ({
		...(process.env as Record<string, string>),
		STAND_IN_MARK: "playground",
	})),
	userData: "/nonexistent-user-data",
}));

vi.mock("../utils/python-runner-env", () => ({ pythonRunnerEnv: h.runnerEnv }));
vi.mock("electron", () => ({ app: { getPath: () => h.userData } }));

import {
	CodePlaygroundService,
	type CodePlaygroundRequest,
	codePlaygroundService,
} from "../code-playground-service";

const RUNNER = "code_playground_runner.py";
const REQUEST: CodePlaygroundRequest = {
	projectDir: "/proj",
	idea: "a counter",
	playgroundType: "react",
	sandboxType: "iframe",
};

describe("CodePlaygroundService", () => {
	let backend: StandInBackend;
	let service: CodePlaygroundService;

	beforeEach(() => {
		backend = standInBackend(RUNNER);
		service = new CodePlaygroundService();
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

	it("reports tool use and completes with a large result split across reads", async () => {
		const result = {
			files: [{ path: "App.tsx", content: "x".repeat(150_000), size: 150_000 }],
			playgroundType: "react",
			sandboxType: "iframe",
		};
		const line = `__PLAYGROUND_RESULT__:${JSON.stringify(result)}\n`;
		backend.script({
			out: [
				'__TOOL_START__:{"tool": "Write"}\n',
				"__TOOL_START__:{broken\n",
				"__TOOL_END__:{}\n",
				"writing files\n\n",
				"__PLAYGROUND_RESULT__:{cut\n",
				line.slice(0, 1000),
				line.slice(1000),
			],
			err: "progress",
		});
		const seen = record(service, "status", "stream-chunk");
		const done = nextEvent(service, "complete", "error");
		await service.generate({ ...REQUEST, model: "sonnet", thinkingLevel: "high" });
		const outcome = await done;
		expect(outcome.event).toBe("complete");
		expect(outcome.args[0]).toEqual(result);
		expect(seen).toEqual([
			["status", "Creating playground environment..."],
			["status", "Using Write..."],
			["stream-chunk", "writing files\n"],
			["status", "Playground ready"],
		]);
		expect(backend.seen().argv).toEqual([
			"--project-dir",
			"/proj",
			"--idea",
			"a counter",
			"--playground-type",
			"react",
			"--sandbox-type",
			"iframe",
			"--model",
			expect.stringMatching(/^claude-sonnet/),
			"--thinking-level",
			"high",
		]);
		expect(console.error).toHaveBeenCalledWith("[CodePlayground]", "progress");
	});

	it("turns raw output into a basic HTML playground, and reports an empty run", async () => {
		backend.script({ out: ["<h1>Hi</h1>\n"] });
		let done = nextEvent(service, "complete", "error");
		await service.generate({ ...REQUEST, playgroundType: "html", model: "custom" });
		expect(await done).toEqual({
			event: "complete",
			args: [
				{
					html: "<h1>Hi</h1>",
					playgroundType: "html",
					sandboxType: "iframe",
					integrationNotes: "Basic HTML playground generated from raw output.",
				},
			],
		});
		expect(backend.seen().argv.slice(-2)).toEqual(["--model", "custom"]);

		backend.script({});
		done = nextEvent(service, "complete", "error");
		await service.generate(REQUEST);
		expect((await done).args[0]).toBe("Playground generation completed but produced no output.");
	});

	it.each([
		["Rate limit", "Rate limit reached. Please try again in a few moments."],
		["rate_limit", "Rate limit reached. Please try again in a few moments."],
		["authentication", "Authentication error. Please check your Claude credentials in Settings."],
		["CLAUDE_OAUTH_TOKEN", "Authentication error. Please check your Claude credentials in Settings."],
		["SyntaxError", "Playground generation failed (exit code 1). SyntaxError"],
	])("explains a failure mentioning %s", async (err, message) => {
		backend.script({ err, code: 1 });
		const done = nextEvent(service, "error");
		await service.generate(REQUEST);
		expect((await done).args[0]).toBe(message);
	});

	it("reports an interpreter that cannot start", async () => {
		service.configure(path.join(backend.dir, "missing-python"));
		const done = nextEvent(service, "error");
		await service.generate(REQUEST);
		expect((await done).args[0]).toMatch(/^Failed to start playground generator: .*ENOENT/);
	});

	it("cancels silently, and a new run replaces the old one", async () => {
		expect(service.cancel()).toBe(false);
		backend.script({ sleepMs: 10_000 });
		const seen = record(service, "complete", "error");
		await service.generate(REQUEST);
		backend.script({ out: ["<p>2</p>\n"] });
		const done = nextEvent(service, "complete");
		await service.generate(REQUEST);
		await done;
		service.configure(path.join(backend.dir, "missing-python"));
		await service.generate(REQUEST);
		expect(service.cancel()).toBe(true);
		await new Promise((r) => setTimeout(r, 300));
		expect(seen).toHaveLength(1);
	});

	it("refuses when the configured backend has no runner", async () => {
		rmSync(path.join(backend.dir, "runners", RUNNER));
		const done = nextEvent(service, "error");
		await service.generate(REQUEST);
		expect((await done).args[0]).toBe(
			"code_playground_runner.py not found in auto-claude directory",
		);
	});

	describe("finding the backend", () => {
		let root: string;
		const cwd = process.cwd();

		beforeEach(() => {
			// Resolved: process.cwd() reads /private/var/… for /var/… on macOS.
			root = realpathSync(mkdtempSync(path.join(tmpdir(), "wp-playground-find-")));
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
			const none = new CodePlaygroundService();
			none.on("error", () => {});
			let done = nextEvent(none, "error");
			await none.generate(REQUEST);
			expect((await done).args[0]).toMatch(/Cannot locate code_playground_runner\.py/);

			h.userData = path.join(root, "userData");
			backendAt(path.join(root, "auto-claude"));
			const first = new CodePlaygroundService();
			first.on("error", () => {});
			first.configure(path.join(root, "missing-python"));
			done = nextEvent(first, "error");
			await first.generate(REQUEST);
			await done;
			expect(h.runnerEnv).toHaveBeenLastCalledWith(path.join(root, "userData", "..", "auto-claude"));

			h.userData = "/nonexistent-user-data";
			backendAt(path.join(root, "apps", "backend"));
			const second = new CodePlaygroundService();
			second.on("error", () => {});
			second.configure(path.join(root, "missing-python"));
			done = nextEvent(second, "error");
			await second.generate(REQUEST);
			await done;
			expect(h.runnerEnv).toHaveBeenLastCalledWith(path.join(root, "apps", "backend"));
		});
	});

	it("exports a shared instance", () => {
		expect(codePlaygroundService).toBeInstanceOf(CodePlaygroundService);
	});
});
