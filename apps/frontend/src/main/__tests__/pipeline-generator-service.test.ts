import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type StandInBackend, nextEvent, record, standInBackend } from "./stand-in-runner";

const h = vi.hoisted(() => ({
	runnerEnv: vi.fn(async (_backend: string) => ({
		...(process.env as Record<string, string>),
		STAND_IN_MARK: "pipelines",
	})),
	userData: "/nonexistent-user-data",
}));

vi.mock("../utils/python-runner-env", () => ({ pythonRunnerEnv: h.runnerEnv }));
vi.mock("electron", () => ({ app: { getPath: () => h.userData } }));

import {
	PipelineGeneratorService,
	SUPPORTED_CI_PLATFORMS,
	pipelineGeneratorService,
} from "../pipeline-generator-service";

const RUNNER = "pipeline_generator_runner.py";
const MARK = "__PIPELINE_GENERATOR_RESULT__:";

describe("PipelineGeneratorService", () => {
	let backend: StandInBackend;
	let project: string;
	let service: PipelineGeneratorService;

	beforeEach(() => {
		backend = standInBackend(RUNNER);
		project = mkdtempSync(path.join(tmpdir(), "wp-pipelines-proj-"));
		service = new PipelineGeneratorService();
		service.configure(backend.python, backend.dir);
		// The IPC layer always listens; an EventEmitter throws on an unheard "error".
		service.on("error", () => {});
		vi.spyOn(console, "error").mockImplementation(() => {});
	});

	afterEach(() => {
		service.cancel();
		backend.cleanup();
		rmSync(project, { recursive: true, force: true });
		vi.restoreAllMocks();
	});

	it("lists the platforms it supports", () => {
		expect(SUPPORTED_CI_PLATFORMS).toEqual(["github", "gitlab", "circleci", "azure", "bitbucket"]);
	});

	it("maps the runner's progress lines to statuses and completes with a large result", async () => {
		const result = {
			status: "success",
			pipelines: { github: "y".repeat(120_000) },
			saved_files: {},
			stack: {},
			platforms_generated: ["github"],
		};
		const line = `${MARK}${JSON.stringify(result)}\n`;
		backend.script({
			out: [
				"Analyzing project...\n",
				"Generating pipelines\n",
				"✅ github pipeline generated\n",
				"Saved: .github/workflows/ci.yml\n",
				"other line\n\n",
				`${MARK}{cut\n`,
				line.slice(0, 2000),
				line.slice(2000),
			],
			err: "warn",
		});
		const seen = record(service, "status", "stream-chunk");
		const done = nextEvent(service, "complete", "error");
		await service.generate({
			projectDir: project,
			platforms: ["github", "github", "azure", "jenkins" as never],
			model: "m",
			thinkingLevel: "low",
			refresh: true,
			writeToprojectDir: true,
		});
		const outcome = await done;
		expect(outcome.event).toBe("complete");
		expect(outcome.args[0]).toEqual(result);
		expect(seen.filter(([e]) => e === "status").map(([, s]) => s)).toEqual([
			"Analyzing project stack...",
			"Analyzing project stack...",
			"Generating CI/CD pipelines with AI...",
			"✅ github pipeline generated",
			"Saving generated pipelines...",
		]);
		expect(seen.filter(([e]) => e === "stream-chunk")).toHaveLength(5);
		expect(backend.seen().argv).toEqual([
			"--project",
			project,
			"--platforms",
			"github,azure",
			"--model",
			"m",
			"--thinking-level",
			"low",
			"--refresh",
			"--write-to-project",
		]);
		expect(console.error).toHaveBeenCalledWith("[PipelineGenerator]", "warn");
	});

	it("asks for GitHub and GitLab by default", async () => {
		backend.script({ out: [`${MARK}{"status": "success"}\n`] });
		const done = nextEvent(service, "complete");
		await service.generate({ projectDir: project });
		await done;
		expect(backend.seen().argv).toEqual(["--project", project, "--platforms", "github,gitlab"]);
	});

	it.each([
		["no known platform", { platforms: ["jenkins"] }, "No supported CI/CD platform requested"],
		["an empty list", { platforms: [] }, "No supported CI/CD platform requested"],
		["a relative folder", { projectDir: "relative/dir" }, "Project folder not found"],
		["a missing folder", { projectDir: path.join(tmpdir(), "wp-no-such-project") }, "Project folder not found"],
		["a folder that is not text", { projectDir: 42 }, "Project folder not found"],
	])("refuses %s from the renderer", async (_label, extra, message) => {
		const done = nextEvent(service, "error");
		await service.generate({ projectDir: project, ...(extra as object) } as never);
		expect((await done).args[0]).toBe(message);
		expect(backend.ran()).toBe(false);
	});

	it("reports a run without a result, and an interpreter that cannot start", async () => {
		backend.script({ err: "Traceback", code: 2 });
		let done = nextEvent(service, "error", "complete");
		await service.generate({ projectDir: project });
		expect((await done).args[0]).toBe("Pipeline generation failed (exit code 2). Traceback");

		service.configure(path.join(backend.dir, "missing-python"));
		done = nextEvent(service, "error");
		await service.generate({ projectDir: project });
		expect((await done).args[0]).toMatch(/^Failed to start pipeline generator: .*ENOENT/);
	});

	it("cancels silently, and a new run replaces the old one", async () => {
		expect(service.cancel()).toBe(false);
		backend.script({ sleepMs: 10_000 });
		const seen = record(service, "complete", "error");
		await service.generate({ projectDir: project });
		backend.script({ out: [`${MARK}{"status": "success"}\n`] });
		const done = nextEvent(service, "complete");
		await service.generate({ projectDir: project });
		await done;
		service.configure(path.join(backend.dir, "missing-python"));
		await service.generate({ projectDir: project });
		expect(service.cancel()).toBe(true);
		await new Promise((r) => setTimeout(r, 300));
		expect(seen).toEqual([["complete", { status: "success" }]]);
	});

	it("refuses when the configured backend has no runner", async () => {
		rmSync(path.join(backend.dir, "runners", RUNNER));
		const done = nextEvent(service, "error");
		await service.generate({ projectDir: project });
		expect((await done).args[0]).toBe("pipeline_generator_runner.py not found");
	});

	describe("finding the backend", () => {
		let root: string;
		const cwd = process.cwd();

		beforeEach(() => {
			// Resolved: process.cwd() reads /private/var/… for /var/… on macOS.
			root = realpathSync(mkdtempSync(path.join(tmpdir(), "wp-pipelines-find-")));
		});

		afterEach(() => {
			process.chdir(cwd);
			h.userData = "/nonexistent-user-data";
			rmSync(root, { recursive: true, force: true });
		});

		it("looks next to the user data folder, then under the cwd, else refuses", async () => {
			process.chdir(root);
			const none = new PipelineGeneratorService();
			none.on("error", () => {});
			let done = nextEvent(none, "error");
			await none.generate({ projectDir: project });
			expect((await done).args[0]).toMatch(/Cannot locate pipeline_generator_runner\.py/);

			for (const [userData, dir] of [
				[path.join(root, "userData"), path.join(root, "auto-claude")],
				["/nonexistent-user-data", path.join(root, "apps", "backend")],
			]) {
				h.userData = userData;
				mkdirSync(path.join(dir, "runners"), { recursive: true });
				writeFileSync(path.join(dir, "runners", RUNNER), "", "utf-8");
				const found = new PipelineGeneratorService();
				found.on("error", () => {});
				found.configure(path.join(root, "missing-python"));
				done = nextEvent(found, "error");
				await found.generate({ projectDir: project });
				await done;
				expect(h.runnerEnv).toHaveBeenLastCalledWith(dir.includes("auto-claude") ? path.join(userData, "..", "auto-claude") : dir);
			}
		});
	});

	it("exports a shared instance", () => {
		expect(pipelineGeneratorService).toBeInstanceOf(PipelineGeneratorService);
	});
});
