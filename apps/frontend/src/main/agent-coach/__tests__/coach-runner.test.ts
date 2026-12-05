// @vitest-environment node
/**
 * The coach profile runner process: the backend's runner with the action and
 * the task as arguments, the request on stdin, its result line read from the
 * output, its error line or exit code when it fails, and a run stopped after
 * three minutes. The process is a stand-in.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	packaged: false,
	spawned: [] as Array<{ exe: string; args: string[]; options: { cwd: string; env: unknown } }>,
	stdin: [] as string[],
	child: null as unknown,
	dialogs: { showOpenDialog: vi.fn(), showSaveDialog: vi.fn() },
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return world.packaged;
		},
		getAppPath: () => path.join(path.sep, "app", "frontend"),
	},
}));
vi.mock("../../electron-utils", () => world.dialogs);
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
				stdin: { end: (text: string) => world.stdin.push(text) },
				kill: vi.fn(),
			});
			world.child = child;
			return child;
		},
	};
});

import { buildProfile, checkTask, getProfile, importProfile, readProjectPath, readSpec, runCoach } from "../coach-profile";

type Child = {
	stdout: NodeJS.EventEmitter;
	stderr: NodeJS.EventEmitter;
	kill: ReturnType<typeof vi.fn>;
	emit(e: string, ...a: unknown[]): boolean;
};
const child = () => world.child as Child;
const out = (text: string) => child().stdout.emit("data", Buffer.from(text));
const started = () => vi.waitFor(() => expect(world.spawned.length).toBeGreaterThan(0));

/** The runner's time limit (coach-profile.ts). */
const TIMEOUT_MS = 3 * 60_000;

beforeEach(() => {
	world.packaged = false;
	world.spawned = [];
	world.stdin = [];
	world.child = null;
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("runCoach", () => {
	it("runs the backend's runner with the action and the task, and reads its result line", async () => {
		const result = checkTask("/projects/shop", "005-fix");
		await started();
		const backend = path.resolve(path.sep, "app", "backend");
		expect(world.spawned[0]).toEqual({
			exe: "python3",
			args: [
				path.join(backend, "runners", "coach_profile_runner.py"),
				"--project-path",
				"/projects/shop",
				"--action",
				"check",
				"--spec",
				"005-fix",
			],
			options: { cwd: backend, env: { RUNNER: "1" } },
		});
		expect(world.stdin).toEqual([""]);
		out("progress\nCOACH_CHE");
		out('CK:{"findings":[]}\n');
		child().stderr.emit("data", Buffer.from("warning"));
		child().emit("close", 0);
		await expect(result).resolves.toEqual({ findings: [] });
		expect(console.error).toHaveBeenCalledWith("[CoachProfile]", "warning");
	});

	it("reads and builds the profile from the packaged backend", async () => {
		world.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: path.join(path.sep, "res"), configurable: true });
		const read = getProfile("/p");
		await started();
		expect(world.spawned[0].options.cwd).toBe(path.resolve(path.sep, "res", "backend"));
		expect(world.spawned[0].args.slice(-2)).toEqual(["--action", "get"]);
		out('COACH_PROFILE:{"enabled":true}\n');
		child().emit("close", 0);
		await expect(read).resolves.toEqual({ enabled: true });

		world.spawned = [];
		const built = buildProfile("/p");
		await started();
		expect(world.spawned[0].args.slice(-2)).toEqual(["--action", "build"]);
		out('COACH_PROFILE:{"enabled":false}\n');
		child().emit("close", 0);
		await expect(built).resolves.toEqual({ enabled: false });
	});

	it("fails with the runner's error, its exit code, a broken result, or a process that cannot start", async () => {
		const withError = runCoach("/p", "get", "COACH_PROFILE:");
		await started();
		out("COACH_ERROR:No profile yet\n");
		child().emit("close", 1);
		await expect(withError).rejects.toThrow("No profile yet");

		const silent = runCoach("/p", "get", "COACH_PROFILE:");
		await vi.waitFor(() => expect(world.spawned).toHaveLength(2));
		child().emit("close", 0);
		await expect(silent).rejects.toThrow("coach profile runner exited with code 0");

		const broken = runCoach("/p", "get", "COACH_PROFILE:");
		await vi.waitFor(() => expect(world.spawned).toHaveLength(3));
		out("COACH_PROFILE:{cut\n");
		child().emit("close", 0);
		await expect(broken).rejects.toBeInstanceOf(SyntaxError);

		const unstartable = runCoach("/p", "get", "COACH_PROFILE:");
		await vi.waitFor(() => expect(world.spawned).toHaveLength(4));
		child().emit("error", new Error("spawn python3 ENOENT"));
		await expect(unstartable).rejects.toThrow("spawn python3 ENOENT");
	});

	it("stops a run that takes more than three minutes", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		try {
			const run = runCoach("/p", "build", "COACH_PROFILE:");
			// Not vi.waitFor: under fake timers it moves the clock.
			for (let i = 0; i < 20 && world.spawned.length === 0; i++) await vi.advanceTimersByTimeAsync(0);
			expect(world.spawned).toHaveLength(1);
			await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
			expect(child().kill).not.toHaveBeenCalled();
			await vi.advanceTimersByTimeAsync(1);
			expect(child().kill).toHaveBeenCalledWith("SIGTERM");
			child().emit("close", null);
			await expect(run).rejects.toThrow("coach profile runner exited with code null");
		} finally {
			vi.useRealTimers();
		}
	});
});

describe("what the renderer may send, and a cancelled import", () => {
	it("refuses a request that is not an object", () => {
		expect(readProjectPath("/p")).toBeNull();
		expect(readSpec(null)).toBeNull();
	});

	it("reads nothing when the person cancels the import", async () => {
		const run = vi.fn();
		world.dialogs.showOpenDialog.mockResolvedValue({ canceled: true, filePaths: [] });
		await expect(importProfile("/p", run)).resolves.toBeNull();
		world.dialogs.showOpenDialog.mockResolvedValue({ canceled: false });
		await expect(importProfile("/p", run)).resolves.toBeNull();
		expect(run).not.toHaveBeenCalled();
	});
});
