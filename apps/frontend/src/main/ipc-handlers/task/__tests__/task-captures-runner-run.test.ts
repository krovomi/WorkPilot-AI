/**
 * @vitest-environment node
 *
 * Running the PR captures runner (task-captures-runner.ts): nothing starts
 * on a refused request, without Python or without the backend; once started,
 * its last JSON line is the answer, a refusal or no answer is said as such,
 * and a runner that hangs is stopped.
 */

import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	envError: null as string | null,
	source: "/backend" as string | null,
	spawnThrows: false,
	children: [] as unknown[],
	spawned: [] as { command: string; args: string[] }[],
}));

vi.mock("electron", () => ({ app: { getPath: vi.fn(() => "/tmp"), isPackaged: false } }));
vi.mock("node:child_process", () => ({
	spawn: (command: string, args: string[]) => {
		if (world.spawnThrows) throw new Error("EACCES");
		world.spawned.push({ command, args });
		return world.children.shift();
	},
}));
vi.mock("../../../app-language", () => ({ getAppLanguage: () => "fr" }));
vi.mock("../../../cli-tool-manager", () => ({ getToolPath: () => "gh" }));
vi.mock("../../../platform", () => ({ killProcessGracefully: vi.fn() }));
vi.mock("../../../python-detector", () => ({ parsePythonCommand: () => ["python3", ["-u"]] }));
vi.mock("../../../python-env-manager", () => ({
	getConfiguredPythonPath: () => "python3",
	pythonEnvManager: { getPythonEnv: () => ({ PYTHONPATH: "/backend" }) },
}));
vi.mock("../../../rate-limit-detector", () => ({ getBestAvailableProfileEnv: () => ({ env: {} }) }));
vi.mock("../../../updater/path-resolver", () => ({ getEffectiveSourcePath: () => world.source }));
vi.mock("../../../utils/git-isolation", () => ({ getIsolatedGitEnv: () => ({}) }));
vi.mock("../worktree-pr-helpers", () => ({
	initializePythonEnvForPR: async () => world.envError,
	loadProjectEnvForSubprocess: () => ({}),
}));

import { killProcessGracefully } from "../../../platform";
import type { PythonEnvManager } from "../../../python-env-manager";
import { CAPTURES_RUNNER_TIMEOUT_MS, runCapturesRunner } from "../task-captures-runner";

class FakeChild extends EventEmitter {
	stdout = new EventEmitter();
}

const manager = {} as PythonEnvManager;
const project = { path: "/home/me/project" };
const args = { projectPath: "/home/me/project", specId: "012-orders", action: "sync" } as const;

function child(): FakeChild {
	const made = new FakeChild();
	world.children.push(made);
	return made;
}

async function started(): Promise<void> {
	await vi.waitFor(() => expect(world.children).toHaveLength(0));
}

beforeEach(() => {
	world.envError = null;
	world.source = "/backend";
	world.spawnThrows = false;
	world.children = [];
	world.spawned = [];
});

afterEach(() => {
	vi.useRealTimers();
});

describe("before the runner starts", () => {
	it("refuses a bad request, a Python not ready and a missing backend", async () => {
		expect(await runCapturesRunner(manager, project, { ...args, specId: "../x" })).toMatchObject({ ok: false });
		world.envError = "no venv";
		expect(await runCapturesRunner(manager, project, args)).toEqual({ ok: false, error: "python-not-ready" });
		world.envError = null;
		world.source = null;
		expect(await runCapturesRunner(manager, project, args)).toEqual({ ok: false, error: "backend-not-found" });
		expect(world.spawned).toEqual([]);
	});

	it("says when the process cannot be started", async () => {
		world.spawnThrows = true;
		expect(await runCapturesRunner(manager, project, args)).toEqual({ ok: false, error: "spawn-failed" });
	});
});

describe("the runner's answer", () => {
	it("is its last JSON line", async () => {
		const runner = child();
		const answer = runCapturesRunner(manager, project, args);
		await started();
		runner.stdout.emit("data", Buffer.from('progress\n{"result":{"published":2}}\n'));
		runner.emit("close", 0);
		runner.emit("close", 0); // answered once
		expect(await answer).toEqual({ ok: true, result: { published: 2 } });
		expect(world.spawned[0].args.slice(0, 3)).toEqual(["-u", expect.stringContaining("pr_captures_runner.py"), "sync"]);
	});

	it("a refusal, no answer and a process error are said as such", async () => {
		const refused = child();
		const first = runCapturesRunner(manager, project, args);
		await started();
		refused.stdout.emit("data", Buffer.from('{"error":"no-pr"}\n'));
		refused.emit("close", 1);
		expect(await first).toEqual({ ok: false, error: "runner-refused" });

		const silent = child();
		const second = runCapturesRunner(manager, project, args);
		await started();
		silent.emit("close", 1);
		expect(await second).toEqual({ ok: false, error: "no-answer" });

		const broken = child();
		const third = runCapturesRunner(manager, project, args);
		await started();
		broken.emit("error", new Error("ENOENT"));
		expect(await third).toEqual({ ok: false, error: "spawn-failed" });
	});

	it("a runner that hangs is stopped", async () => {
		vi.useFakeTimers();
		const runner = child();
		const answer = runCapturesRunner(manager, project, args);
		for (let i = 0; i < 20 && world.children.length; i++) await Promise.resolve();
		await vi.advanceTimersByTimeAsync(CAPTURES_RUNNER_TIMEOUT_MS);
		expect(await answer).toEqual({ ok: false, error: "timeout" });
		expect(killProcessGracefully).toHaveBeenCalledWith(runner, expect.anything());
	});
});
