/**
 * The changelog is written by the provider the person chose: the generator
 * builds the prompt from the cards or the commits, asks the one-shot runner
 * (`runOneShotLLM`, stood in for here), and reports what came back, a failure
 * or a stop. It never needs a CLI of its own.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	ChangelogGenerationProgress,
	ChangelogGenerationRequest,
	ChangelogGenerationResult,
	TaskSpecContent,
} from "../../../shared/types";
import type { OneShotLLMOptions } from "../../oneshot-llm";
import { ChangelogGenerator } from "../generator";

const NOTES = "## [1.1.0] - 2026-11-29\n\n### Added\n\n- Guest checkout";

const request = (overrides: Partial<ChangelogGenerationRequest> = {}): ChangelogGenerationRequest => ({
	projectId: "p1",
	sourceMode: "tasks",
	taskIds: ["001-guest-checkout"],
	version: "1.1.0",
	date: "2026-11-29",
	format: "keep-a-changelog",
	audience: "user-facing",
	...overrides,
});

const SPECS: TaskSpecContent[] = [
	{ taskId: "t1", specId: "001-guest-checkout", spec: "# Guest checkout\n\nCustomers pay without an account." },
];

interface Seen {
	progress: ChangelogGenerationProgress[];
	results: ChangelogGenerationResult[];
	errors: string[];
	rateLimits: unknown[];
}

function listen(generator: ChangelogGenerator): Seen {
	const seen: Seen = { progress: [], results: [], errors: [], rateLimits: [] };
	generator.on("generation-progress", (_id, progress) => seen.progress.push(progress));
	generator.on("generation-complete", (_id, result) => seen.results.push(result));
	generator.on("generation-error", (_id, error) => seen.errors.push(error));
	generator.on("rate-limit", (_id, info) => seen.rateLimits.push(info));
	return seen;
}

function generatorAnswering(answer: (options: OneShotLLMOptions) => Promise<string | null>) {
	const complete = vi.fn(answer);
	const generator = new ChangelogGenerator("python3", "/backend", false, complete);
	return { generator, complete, seen: listen(generator) };
}

let repo: string;

beforeEach(() => {
	repo = mkdtempSync(path.join(tmpdir(), "changelog-gen-"));
});

afterEach(() => {
	rmSync(repo, { recursive: true, force: true });
});

function commit(subject: string): void {
	writeFileSync(path.join(repo, `${subject.length}-${Date.now()}.txt`), subject);
	execFileSync("git", ["add", "-A"], { cwd: repo });
	execFileSync("git", ["-c", "user.name=E2E", "-c", "user.email=e2e@e2e.invalid", "commit", "-qm", subject], {
		cwd: repo,
	});
}

describe("ChangelogGenerator", () => {
	it("asks the active provider with the cards' specs, and reports the changelog", async () => {
		const { generator, complete, seen } = generatorAnswering(async () => `${NOTES}\n`);

		await generator.generate("p1", "/projects/shop", request(), SPECS);

		const options = complete.mock.calls[0][0];
		expect(options.prompt).toContain("Customers pay without an account.");
		expect(options).toMatchObject({
			projectDir: "/projects/shop",
			autoBuildSourcePath: "/backend",
			pythonPath: "python3",
			rateLimitSource: "changelog",
		});
		expect(seen.results).toEqual([{ success: true, changelog: NOTES, version: "1.1.0", tasksIncluded: 1 }]);
		expect(seen.progress.map((p) => p.stage)).toEqual(["loading_specs", "generating", "complete"]);
		expect(seen.errors).toEqual([]);
	});

	it("says so when no card is given, without asking the model", async () => {
		const { generator, complete, seen } = generatorAnswering(async () => NOTES);

		await generator.generate("p1", "/projects/shop", request(), []);

		expect(complete).not.toHaveBeenCalled();
		expect(seen.errors).toEqual(["No specs provided for changelog generation"]);
		expect(seen.progress.at(-1)).toMatchObject({ stage: "error", error: seen.errors[0] });
	});

	it("writes up the commits of the git history", async () => {
		execFileSync("git", ["init", "-q"], { cwd: repo });
		commit("feat: guest checkout");
		commit("fix: order total rounding");
		const { generator, complete, seen } = generatorAnswering(async () => NOTES);

		await generator.generate(
			"p1",
			repo,
			request({ sourceMode: "git-history", gitHistory: { type: "recent", count: 10 } }),
		);

		const prompt = complete.mock.calls[0][0].prompt;
		expect(prompt).toContain("feat: guest checkout");
		expect(prompt).toContain("fix: order total rounding");
		expect(seen.results[0]).toMatchObject({ changelog: NOTES, tasksIncluded: 2 });
	});

	it("writes up the commits a branch adds to its base", async () => {
		execFileSync("git", ["init", "-q", "-b", "main"], { cwd: repo });
		commit("chore: first");
		execFileSync("git", ["checkout", "-qb", "feature"], { cwd: repo });
		commit("feat: gift cards");
		const { generator, complete, seen } = generatorAnswering(async () => NOTES);

		await generator.generate(
			"p1",
			repo,
			request({ sourceMode: "branch-diff", branchDiff: { baseBranch: "main", compareBranch: "feature" } }),
		);

		const prompt = complete.mock.calls[0][0].prompt;
		expect(prompt).toContain("feat: gift cards");
		expect(prompt).not.toContain("chore: first");
		expect(seen.results[0]).toMatchObject({ tasksIncluded: 1 });
	});

	it("says so when the history or the branches hold no commit", async () => {
		execFileSync("git", ["init", "-q"], { cwd: repo });
		commit("feat: guest checkout");
		const { generator, complete, seen } = generatorAnswering(async () => NOTES);

		await generator.generate(
			"p1",
			repo,
			request({ sourceMode: "git-history", gitHistory: { type: "since-version", fromTag: "HEAD" } }),
		);
		await generator.generate(
			"p1",
			repo,
			request({ sourceMode: "branch-diff", branchDiff: { baseBranch: "HEAD", compareBranch: "HEAD" } }),
		);

		expect(complete).not.toHaveBeenCalled();
		expect(seen.errors).toEqual([
			"No commits found for the specified range",
			"No commits found between the specified branches",
		]);
	});

	it("shows the provider's reason when the model could not answer", async () => {
		const { generator, seen } = generatorAnswering(async (options) => {
			options.onFailure?.("Ollama is not running");
			return null;
		});

		await generator.generate("p1", "/projects/shop", request(), SPECS);

		expect(seen.results).toEqual([]);
		expect(seen.errors).toEqual(["Ollama is not running"]);
	});

	it("says the model returned nothing when it gave neither text nor reason", async () => {
		const { generator, seen } = generatorAnswering(async () => "   ");

		await generator.generate("p1", "/projects/shop", request(), SPECS);

		expect(seen.errors).toEqual(["The model returned no changelog"]);
	});

	it("passes a rate limit on, with the project it hit", async () => {
		const { generator, seen } = generatorAnswering(async (options) => {
			options.onRateLimit?.({ source: "changelog", resetTime: "6am" } as never);
			return null;
		});

		await generator.generate("p1", "/projects/shop", request(), SPECS);

		expect(seen.rateLimits).toEqual([{ source: "changelog", resetTime: "6am", projectId: "p1" }]);
	});

	it("stops a running generation, which then reports nothing", async () => {
		let signal: AbortSignal | undefined;
		const { generator, seen } = generatorAnswering(
			(options) =>
				new Promise((resolve) => {
					signal = options.signal;
					options.signal?.addEventListener("abort", () => resolve(null));
				}),
		);

		const running = generator.generate("p1", "/projects/shop", request(), SPECS);
		await vi.waitFor(() => expect(signal).toBeDefined());
		expect(generator.cancel("p1")).toBe(true);
		await running;

		expect(signal?.aborted).toBe(true);
		expect(seen.results).toEqual([]);
		expect(seen.errors).toEqual([]);
		expect(generator.cancel("p1")).toBe(false);
	});

	it("keeps only the newest generation of a project", async () => {
		const answers: Array<(text: string) => void> = [];
		const { generator, seen } = generatorAnswering(
			() => new Promise((resolve) => answers.push((text) => resolve(text))),
		);

		const first = generator.generate("p1", "/projects/shop", request(), SPECS);
		await vi.waitFor(() => expect(answers).toHaveLength(1));
		const second = generator.generate("p1", "/projects/shop", request({ version: "1.2.0" }), SPECS);
		await vi.waitFor(() => expect(answers).toHaveLength(2));
		answers[0]("## [1.1.0] - stale");
		answers[1](NOTES);
		await Promise.all([first, second]);

		expect(seen.results).toEqual([{ success: true, changelog: NOTES, version: "1.2.0", tasksIncluded: 1 }]);
	});
});

describe("ChangelogGenerator debug logs", () => {
	it("traces the request and the prompt when debug is on", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		const generator = new ChangelogGenerator("python3", "/backend", true, vi.fn(async () => NOTES));

		await generator.generate("p1", "/projects/shop", request(), SPECS);

		expect(warn).toHaveBeenCalledWith("[ChangelogGenerator]", "generate called", expect.objectContaining({ projectId: "p1", sourceMode: "tasks" }));
		expect(warn).toHaveBeenCalledWith("[ChangelogGenerator]", "Prompt built", expect.objectContaining({ promptLength: expect.any(Number) }));
		warn.mockRestore();
	});
});
