// @vitest-environment node
/**
 * One run of the slash command runner: the command it starts in the card's
 * worktree, the result line it keeps out of a chatty output, and each way it
 * ends. The process is a fake child.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	backend: "/src/backend" as string | null,
	spawned: [] as Array<{ exe: string; args: string[]; options: { cwd: string; env: unknown; stdio: unknown } }>,
	child: null as unknown,
}));

vi.mock("../../generated-review/review-run", () => ({ openReviewRun: vi.fn() }));
vi.mock("../../project-store", () => ({ projectStore: {} }));
vi.mock("../../python-detector", () => ({ parsePythonCommand: (p: string) => [p, []] }));
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => "python3" }));
vi.mock("../../updater/path-resolver", () => ({ getEffectiveSourcePath: () => world.backend }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async (backend: string) => ({ RUNNER: backend }) }));
vi.mock("node:child_process", async () => {
	const { EventEmitter } = await vi.importActual<typeof import("node:events")>("node:events");
	return {
		spawn: (exe: string, args: string[], options: { cwd: string; env: unknown; stdio: unknown }) => {
			world.spawned.push({ exe, args, options });
			const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter(), kill: vi.fn() });
			world.child = child;
			return child;
		},
	};
});

import { runSlashCommandRunner } from "../quick-command-run";

type Child = {
	stdout: NodeJS.EventEmitter;
	stderr: NodeJS.EventEmitter;
	kill: ReturnType<typeof vi.fn>;
	emit(e: string, ...a: unknown[]): boolean;
};
const child = () => world.child as Child;
const out = (text: string) => child().stdout.emit("data", Buffer.from(text, "utf-8"));

/** The runner's time limit (quick-command-run.ts). */
const TIMEOUT_MS = 60 * 60 * 1000;
const CALL = { projectPath: "/p", workdir: "/p/.workpilot/worktrees/tasks/009", command: "review", args: "src" };

beforeEach(() => {
	world.backend = "/src/backend";
	world.spawned = [];
	world.child = null;
});

async function started(): Promise<void> {
	await vi.waitFor(() => expect(world.spawned).toHaveLength(1));
}

describe("runSlashCommandRunner", () => {
	it("runs the command in the card's worktree with the page runner environment", async () => {
		const run = runSlashCommandRunner(CALL);
		await started();
		expect(world.spawned[0]).toEqual({
			exe: "python3",
			args: [
				path.join("/src/backend", "runners", "slash_command_runner.py"),
				"--project-dir",
				"/p",
				"--workdir",
				CALL.workdir,
				"--command",
				"review",
				"--args",
				"src",
			],
			options: { cwd: "/src/backend", env: { RUNNER: "/src/backend" }, stdio: ["ignore", "pipe", "pipe"] },
		});
		out("thinking…\n__SLASH_COMMAND__:{\"success\":true,\"result\":\"old\"}\nmore chatter\n");
		out('__SLASH_COMM');
		out('AND__:{"success":true,"result":"done"}');
		child().emit("close", 0);
		await expect(run).resolves.toEqual({ ok: true, text: "done" });
	});

	it("forgets a partial line that is not the result", async () => {
		const run = runSlashCommandRunner(CALL);
		await started();
		out('__SLASH_COMMAND__:{"success":false,"error":"no such command"}\r\nprogress 10%');
		out(" 20%");
		child().emit("close", 1);
		await expect(run).resolves.toEqual({ ok: false, text: "no such command" });
	});

	it("answers that there is no backend without starting anything", async () => {
		world.backend = null;
		await expect(runSlashCommandRunner(CALL)).resolves.toEqual({ ok: false, text: "WorkPilot AI backend not found" });
		expect(world.spawned).toEqual([]);
	});

	it("gives the end of a long stderr when the runner answers nothing", async () => {
		const run = runSlashCommandRunner(CALL);
		await started();
		child().stderr.emit("data", Buffer.from(`${"x".repeat(5000)}\n`));
		child().stderr.emit("data", Buffer.from("Error: provider not configured\n"));
		child().emit("close", 1);
		await expect(run).resolves.toEqual({ ok: false, text: "Error: provider not configured" });
	});

	it("answers once when the process cannot start", async () => {
		const run = runSlashCommandRunner(CALL);
		await started();
		child().emit("error", new Error("spawn python3 ENOENT"));
		child().emit("close", -2);
		await expect(run).resolves.toEqual({ ok: false, text: "spawn python3 ENOENT" });
	});

	it("stops a command that runs for an hour", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const run = runSlashCommandRunner(CALL);
			await started();
			await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
			expect(child().kill).toHaveBeenCalledOnce();
			child().emit("close", null);
			await expect(run).resolves.toEqual({ ok: false, text: "The command did not finish within an hour and was stopped" });
		} finally {
			vi.useRealTimers();
		}
	});
});
