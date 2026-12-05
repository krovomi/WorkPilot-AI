// @vitest-environment node
/**
 * The i18n translator process (its arguments, its result line, its error
 * line or exit code, its 20 minute limit), the English summary of the card,
 * the review card opened by default, and a failure whose card cannot be taken
 * away either. The process and the review card are stand-ins.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	spawned: [] as Array<{ exe: string; args: string[]; options: { cwd: string; env: unknown } }>,
	child: null as unknown,
	openReviewRun: vi.fn(),
}));

vi.mock("electron", () => ({ app: { isPackaged: false, getAppPath: () => path.join(path.sep, "app", "frontend") } }));
vi.mock("../../app-language", () => ({ getAppLanguage: () => "en" }));
vi.mock("../../generated-review/review-run", () => ({ openReviewRun: world.openReviewRun }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "python3" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));
vi.mock("node:child_process", async () => {
	const { EventEmitter } = await vi.importActual<typeof import("node:events")>("node:events");
	return {
		spawn: (exe: string, args: string[], options: { cwd: string; env: unknown }) => {
			world.spawned.push({ exe, args, options });
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				kill: vi.fn(),
			});
			world.child = child;
			return child;
		},
	};
});

import { runTranslator, translateOnReviewCard } from "../translate-run";

type Child = {
	stdout: NodeJS.EventEmitter;
	stderr: NodeJS.EventEmitter;
	kill: ReturnType<typeof vi.fn>;
	emit(e: string, ...a: unknown[]): boolean;
};
const child = () => world.child as Child;
const out = (text: string) => child().stdout.emit("data", Buffer.from(text));
const spawnedCount = (n: number) => vi.waitFor(() => expect(world.spawned).toHaveLength(n));

/** The translator's time limit (translate-run.ts). */
const RUN_TIMEOUT_MS = 20 * 60_000;

const request = { projectPath: "/p", referenceLocale: "en", locales: ["fr", "de"] };

beforeEach(() => {
	world.spawned = [];
	world.child = null;
	world.openReviewRun.mockReset();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("runTranslator", () => {
	it("runs the i18n runner in the card's folder and reads what it added", async () => {
		const result = runTranslator("/worktrees/004", request);
		await spawnedCount(1);
		const backend = path.resolve(path.sep, "app", "backend");
		expect(world.spawned[0]).toEqual({
			exe: "python3",
			args: [
				path.join(backend, "runners", "i18n_runner.py"),
				"--project-path",
				"/worktrees/004",
				"--reference-locale",
				"en",
				"--translate",
				"--locales",
				"fr,de",
			],
			options: { cwd: backend, env: { RUNNER: "1" } },
		});
		out("working\nI18N_TRANS");
		out('LATE:{"added":1}\n');
		child().stderr.emit("data", Buffer.from("slow model"));
		child().emit("close", 0);
		await expect(result).resolves.toEqual({ added: 1 });
		expect(console.error).toHaveBeenCalledWith("[i18nAgent translate]", "slow model");
	});

	it("fails with the runner's error, its exit code, a broken result, or a process that cannot start", async () => {
		const withError = runTranslator("/w", { ...request, locales: [] });
		await spawnedCount(1);
		expect(world.spawned[0].args).not.toContain("--locales");
		out('I18N_ERROR:"No \\"en\\" locale"\n');
		child().emit("close", 1);
		await expect(withError).rejects.toThrow('No "en" locale');

		const silent = runTranslator("/w", request);
		await spawnedCount(2);
		child().emit("close", 0);
		await expect(silent).rejects.toThrow("i18n translator exited with code 0");

		const broken = runTranslator("/w", request);
		await spawnedCount(3);
		out("I18N_TRANSLATE:{cut\n");
		child().emit("close", 0);
		await expect(broken).rejects.toBeInstanceOf(SyntaxError);

		const unstartable = runTranslator("/w", request);
		await spawnedCount(4);
		child().emit("error", new Error("spawn python3 ENOENT"));
		await expect(unstartable).rejects.toThrow("spawn python3 ENOENT");
	});

	it("stops a run that takes more than twenty minutes", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const run = runTranslator("/w", request);
			// Not vi.waitFor: under fake timers it moves the clock.
			for (let i = 0; i < 20 && world.spawned.length === 0; i++) await vi.advanceTimersByTimeAsync(0);
			await vi.advanceTimersByTimeAsync(RUN_TIMEOUT_MS - 1);
			expect(child().kill).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(child().kill).toHaveBeenCalledWith("SIGTERM");
			child().emit("close", null);
			await expect(run).rejects.toThrow("i18n translator exited with code null");
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("translateOnReviewCard", () => {
	it("opens an i18n review card by default and words its summary in English", async () => {
		const finish = vi.fn().mockResolvedValue({ committed: false });
		world.openReviewRun.mockResolvedValue({ root: "/w", finish, abandon: vi.fn() });
		const translator = vi.fn().mockResolvedValue({ written: [{ file: "de.json", locale: "de", count: 1 }] });

		const outcome = await translateOnReviewCard({ ...request, locales: [] }, undefined, translator);

		expect(world.openReviewRun).toHaveBeenCalledWith("/p", "i18n", "missing keys");
		expect(finish).toHaveBeenCalledWith({
			message: "feat(i18n): 1 missing translation (de)",
			summary:
				"1 missing translation added from the i18n page (de). Each kept its placeholders; read them before merging.",
		});
		expect(outcome.review).toBeNull();
		expect(outcome).toMatchObject({ added: 1, rejected: 0, skipped: 0, answered: false, notWritable: [] });
	});

	it("keeps the runner's failure when the card cannot be taken away either", async () => {
		const abandon = vi.fn().mockRejectedValue(new Error("worktree locked"));
		const failure = new Error("model unavailable");
		await expect(
			translateOnReviewCard(request, async () => ({ root: "/w", abandon }) as never, vi.fn().mockRejectedValue(failure)),
		).rejects.toBe(failure);
		expect(abandon).toHaveBeenCalled();
	});
});
