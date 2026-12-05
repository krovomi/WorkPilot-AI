/**
 * The Release Coordinator and Release Train IPC handlers.
 *
 * Replaced seams: the Python runner (`spawn` answers with the lines a script
 * gives for its arguments), the window list, the Python path and the runner's
 * environment (their own tests: python-runner-env.test.ts), and the project's
 * merged variables (ci-pipeline-service tests). The project check, the train
 * file's hash and the approval store are the real ones, on real files.
 */

import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type Outcome = { lines?: string[]; code?: number | null; fail?: Error; stderr?: string; hang?: boolean };

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	projects: [] as { id: string; path: string }[],
	userData: "",
	packaged: false,
	sent: [] as unknown[][],
	spawned: [] as { cmd: string; args: string[]; options: Record<string, unknown>; child: unknown }[],
	runner: (_args: string[]): Outcome => ({ code: 0 }),
	env: {} as Record<string, string>,
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return state.packaged;
		},
		getPath: () => state.userData,
		getAppPath: () => "/app/frontend",
	},
	BrowserWindow: {
		getAllWindows: () => [{ webContents: { send: (...args: unknown[]) => state.sent.push(args) } }],
	},
	ipcMain: {
		handle: (channel: string, handler: Handler) => {
			state.handlers.set(channel, handler);
		},
	},
}));

vi.mock("node:child_process", async (importOriginal) => {
	const { EventEmitter: Emitter } = await import("node:events");
	return {
		...(await importOriginal<typeof import("node:child_process")>()),
		spawn: (cmd: string, args: string[], options: Record<string, unknown>) => {
			const child = Object.assign(new Emitter(), {
				stdout: new Emitter(),
				stderr: new Emitter(),
				killed: [] as unknown[],
				kill(signal: unknown) {
					child.killed.push(signal);
					setTimeout(() => child.emit("close", null), 0);
				},
			});
			state.spawned.push({ cmd, args, options, child });
			const outcome = state.runner(args.slice(3));
			setTimeout(() => {
				if (outcome.fail) {
					child.emit("error", outcome.fail);
					return;
				}
				if (outcome.stderr) child.stderr.emit("data", Buffer.from(outcome.stderr));
				for (const chunk of outcome.lines ?? []) child.stdout.emit("data", Buffer.from(chunk));
				if (!outcome.hang) child.emit("close", outcome.code ?? 0);
			}, 0);
			return child;
		},
	};
});

vi.mock("../../project-store", () => ({
	projectStore: { getProjects: () => state.projects },
}));
vi.mock("../../ci-pipeline-service", () => ({ readMergedProjectEnv: () => state.env }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "python3" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));

import { createHash } from "node:crypto";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerReleaseCoordinatorHandlers } from "../release-coordinator-handlers";

const RUN_ID = "rt-20261129-101500-abc123";
let root: string;
let projectDir: string;
let errors: unknown[][];

function call(channel: string, args?: unknown): Promise<unknown> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`No handler for ${channel}`);
	return Promise.resolve(handler({}, args));
}

const result = (value: unknown) => `RELEASE_COORDINATOR_RESULT:${JSON.stringify(value)}\n`;
const event = (value: unknown) => `RELEASE_COORDINATOR_EVENT:${JSON.stringify(value)}\n`;
const sentOn = (channel: string) => state.sent.filter(([c]) => c === channel).map(([, payload]) => payload);
const runnerArgs = () => state.spawned.map((s) => s.args.slice(3));

function trainFile(content = "services: [api]\n"): string {
	writeFileSync(path.join(projectDir, "release-train.yaml"), content);
	return createHash("sha256").update(content).digest("hex");
}

beforeEach(() => {
	root = realpathSync(mkdtempSync(path.join(tmpdir(), "release-coordinator-")));
	projectDir = path.join(root, "project");
	mkdirSync(projectDir);
	state.userData = path.join(root, "userData");
	mkdirSync(state.userData);
	state.projects = [
		{ id: "gone", path: path.join(root, "removed") },
		{ id: "p1", path: projectDir },
	];
	state.packaged = false;
	state.sent = [];
	state.spawned = [];
	state.env = { DEPLOY_TOKEN: "tok-test-0000", OTHER: "x" };
	state.runner = () => ({ lines: [result({ ok: true })] });
	state.handlers.clear();
	errors = [];
	vi.spyOn(console, "error").mockImplementation((...args: unknown[]) => {
		errors.push(args);
	});
	registerReleaseCoordinatorHandlers();
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe("RELEASE_COORDINATOR_RUN", () => {
	it("refuses a folder that is not a project, and says so to the window", async () => {
		await expect(call(IPC_CHANNELS.RELEASE_COORDINATOR_RUN, { projectPath: root })).rejects.toThrow(
			"Not a project of this app",
		);
		await expect(call(IPC_CHANNELS.RELEASE_COORDINATOR_RUN, undefined)).rejects.toThrow();
		expect(sentOn(IPC_CHANNELS.RELEASE_COORDINATOR_ERROR)).toEqual([
			"Not a project of this app",
			"Not a project of this app",
		]);
		expect(state.spawned).toEqual([]);
	});

	it("runs the backend runner without a shell and passes its events and result on", async () => {
		state.runner = () => ({
			stderr: "warming up",
			lines: [event({ step: 1 }).slice(0, 10), `${event({ step: 1 }).slice(10)}\n  \n`, result({ version: "1.2.0" })],
		});
		expect(await call(IPC_CHANNELS.RELEASE_COORDINATOR_RUN, { projectPath: projectDir })).toEqual({
			version: "1.2.0",
		});
		const [run] = state.spawned;
		const backend = path.resolve("/app/frontend", "..", "backend");
		expect(run.cmd).toBe("python3");
		expect(run.args).toEqual([
			path.join(backend, "runners", "release_coordinator_runner.py"),
			"--project-path",
			projectDir,
			"--max-commits",
			"100",
		]);
		expect(run.options).toEqual({ cwd: backend, env: { RUNNER: "1" } });
		expect(sentOn(IPC_CHANNELS.RELEASE_COORDINATOR_EVENT)).toEqual([{ step: 1 }]);
		expect(sentOn(IPC_CHANNELS.RELEASE_COORDINATOR_RESULT)).toEqual([{ version: "1.2.0" }]);
		expect(errors).toContainEqual(["[ReleaseCoordinator] stderr:", "warming up"]);
	});

	it("keeps a commit count between 1 and 5000, and runs the packaged backend", async () => {
		state.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: "/opt/app/resources", configurable: true });
		for (const maxCommits of [50, 0, 5001, 2.5, "x"]) {
			await call(IPC_CHANNELS.RELEASE_COORDINATOR_RUN, { projectPath: projectDir, maxCommits });
		}
		expect(runnerArgs().map((args) => args[1])).toEqual(["50", "100", "100", "100", "100"]);
		expect(state.spawned[0].options.cwd).toBe(path.resolve("/opt/app/resources", "backend"));
	});

	it.each([
		["a JSON message", ['RELEASE_COORDINATOR_ERROR:"no tags"\n'], 1, "no tags"],
		["a raw message", ["RELEASE_COORDINATOR_ERROR:git failed\n"], 1, "git failed"],
		["a JSON value that is not text", ['RELEASE_COORDINATOR_ERROR:{"a":1}\n'], 1, '{"a":1}'],
		["no message", [], 2, "release coordinator runner exited with code 2"],
		["a success without result", [], 0, "release coordinator runner exited with code 0"],
	])("reports a runner that ends with %s", async (_label, lines, code, message) => {
		state.runner = () => ({ lines, code });
		await expect(call(IPC_CHANNELS.RELEASE_COORDINATOR_RUN, { projectPath: projectDir })).rejects.toThrow(
			message,
		);
		expect(sentOn(IPC_CHANNELS.RELEASE_COORDINATOR_ERROR)).toEqual([message]);
	});

	it("logs lines it cannot read, and reports a runner that does not start", async () => {
		state.runner = () => ({
			lines: ["RELEASE_COORDINATOR_EVENT:{bad\n", "RELEASE_COORDINATOR_RESULT:{bad\n", "plain output\n"],
		});
		await expect(call(IPC_CHANNELS.RELEASE_COORDINATOR_RUN, { projectPath: projectDir })).rejects.toThrow(
			"exited with code 0",
		);
		expect(errors.map(([message]) => message)).toEqual([
			"[ReleaseCoordinator] Bad event line:",
			"[ReleaseCoordinator] Bad result line:",
		]);

		state.runner = () => ({ fail: new Error("spawn python3 ENOENT") });
		await expect(call(IPC_CHANNELS.RELEASE_COORDINATOR_RUN, { projectPath: projectDir })).rejects.toThrow(
			"Failed to start release coordinator runner: spawn python3 ENOENT",
		);
	});

	it("stops the plan in progress when a new one starts or on cancel", async () => {
		state.runner = () => ({ hang: true });
		const first = call(IPC_CHANNELS.RELEASE_COORDINATOR_RUN, { projectPath: projectDir });
		await vi.waitFor(() => expect(state.spawned).toHaveLength(1));
		state.runner = () => ({ lines: [result({ second: true })] });
		const second = call(IPC_CHANNELS.RELEASE_COORDINATOR_RUN, { projectPath: projectDir });
		await expect(first).rejects.toThrow("exited with code null");
		expect(await second).toEqual({ second: true });
		const [a, b] = state.spawned.map((s) => s.child as { killed: unknown[] });
		expect(a.killed).toEqual(["SIGTERM"]);

		// The finished plan is no longer the current one: cancel kills nothing
		expect(await call(IPC_CHANNELS.RELEASE_COORDINATOR_CANCEL)).toBe(true);
		expect(b.killed).toEqual([]);

		state.runner = () => ({ hang: true });
		const third = call(IPC_CHANNELS.RELEASE_COORDINATOR_RUN, { projectPath: projectDir });
		await vi.waitFor(() => expect(state.spawned).toHaveLength(3));
		expect(await call(IPC_CHANNELS.RELEASE_COORDINATOR_CANCEL)).toBe(true);
		await expect(third).rejects.toThrow("exited with code null");
		expect((state.spawned[2].child as { killed: unknown[] }).killed).toEqual(["SIGTERM"]);
	});
});

describe("the release train", () => {
	const view = (sha256: string, variables: unknown = ["DEPLOY_TOKEN", "MISSING", "bad name"]) => ({
		sha256,
		variables,
	});
	const approve = (sha256: unknown) =>
		call(IPC_CHANNELS.RELEASE_TRAIN_APPROVE, { projectPath: projectDir, sha256 });

	it("has no train in a project without a train file", async () => {
		expect(await call(IPC_CHANNELS.RELEASE_TRAIN_STATE, { projectPath: projectDir })).toEqual({
			present: false,
			approved: false,
		});
		expect(state.spawned).toEqual([]);
	});

	it("is approved only for the hash of the file as it is now", async () => {
		const hash = trainFile();
		state.runner = () => ({ lines: [result(view(hash))] });
		const stateOf = () => call(IPC_CHANNELS.RELEASE_TRAIN_STATE, { projectPath: projectDir });
		expect(await stateOf()).toEqual({ present: true, approved: false, view: view(hash) });

		expect(await approve("0".repeat(64))).toBe(false);
		expect(await approve(42)).toBe(false);
		expect(await approve(hash)).toBe(true);
		expect(JSON.parse(readFileSync(path.join(state.userData, "release-train-approvals.json"), "utf-8"))).toEqual({
			[projectDir]: hash,
		});
		expect(await stateOf()).toEqual({ present: true, approved: true, view: view(hash) });

		// The runner read another version of the file than the one approved
		state.runner = () => ({ lines: [result(view("f".repeat(64)))] });
		expect((await stateOf()) as { approved: boolean }).toMatchObject({ approved: false });

		state.runner = () => ({ lines: ['RELEASE_COORDINATOR_ERROR:"bad yaml"\n'], code: 1 });
		expect(await stateOf()).toEqual({ present: true, approved: false, error: "bad yaml" });
	});

	it("starts a run of the approved file with only the variables it names", async () => {
		const hash = trainFile();
		await approve(hash);
		state.runner = (args) =>
			args[0] === "--train"
				? { lines: [result(view(hash))] }
				: {
						lines: [
							event({ type: "train", data: { kind: "step", service: "api" } }),
							event({ type: "train" }),
							event({ type: "log", data: { kind: "ignored" } }),
							result({ runId: RUN_ID }),
						],
					};
		expect(
			await call(IPC_CHANNELS.RELEASE_TRAIN_START, {
				projectPath: projectDir,
				environment: "staging",
				services: ["api", "web"],
				express: true,
			}),
		).toEqual({ runId: RUN_ID });
		expect(runnerArgs()).toEqual([
			["--train"],
			["--start", "staging", "--approved-hash", hash, "--services", "api,web", "--express"],
		]);
		expect(state.spawned[1].options.env).toEqual({ RUNNER: "1", DEPLOY_TOKEN: "tok-test-0000" });
		expect(sentOn(IPC_CHANNELS.RELEASE_TRAIN_EVENT)).toEqual([
			{ kind: "step", service: "api", projectPath: projectDir },
			{ projectPath: projectDir },
		]);

		state.spawned = [];
		await call(IPC_CHANNELS.RELEASE_TRAIN_START, { projectPath: projectDir, environment: "prod", express: "yes" });
		expect(runnerArgs()[1]).toEqual(["--start", "prod", "--approved-hash", hash]);
	});

	it("gives a run no variable when the train names none, and finds a project registered under another spelling", async () => {
		const hash = trainFile();
		await approve(hash);
		state.runner = (args) => ({ lines: [result(args[0] === "--train" ? view(hash, "DEPLOY_TOKEN") : {})] });
		await call(IPC_CHANNELS.RELEASE_TRAIN_START, { projectPath: projectDir, environment: "prod" });
		expect(state.spawned[1].options.env).toEqual({ RUNNER: "1" });

		// Registered under another spelling of the path: matched once resolved
		state.projects = [{ id: "p1", path: `${projectDir}${path.sep}.` }];
		state.runner = (args) => ({ lines: [result(args[0] === "--train" ? view(hash) : {})] });
		state.spawned = [];
		await call(IPC_CHANNELS.RELEASE_TRAIN_START, { projectPath: projectDir, environment: "prod" });
		expect(state.spawned[1].options.env).toEqual({ RUNNER: "1", DEPLOY_TOKEN: "tok-test-0000" });
	});

	it("refuses a request it cannot check, a file it has not approved, or no file", async () => {
		const start = (args: Record<string, unknown>) =>
			call(IPC_CHANNELS.RELEASE_TRAIN_START, { projectPath: projectDir, ...args });
		await expect(start({ environment: "Prod!" })).rejects.toThrow("Invalid release train request");
		await expect(start({ environment: "prod", services: ["a b"] })).rejects.toThrow(
			"Invalid release train request",
		);
		await expect(start({ environment: "prod" })).rejects.toThrow("the project has no release-train.yaml");
		const hash = trainFile();
		await approve(hash);
		trainFile("services: [api, worker]\n");
		await expect(start({ environment: "prod" })).rejects.toThrow(
			"not_approved: the train file changed since you approved it",
		);
		expect(state.spawned).toEqual([]);
	});

	it("moves a run on with a checked action and target", async () => {
		const hash = trainFile();
		await approve(hash);
		state.runner = (args) => ({ lines: [result(args[0] === "--train" ? view(hash) : { moved: args[2] })] });
		const advance = (args: Record<string, unknown>) =>
			call(IPC_CHANNELS.RELEASE_TRAIN_ADVANCE, { projectPath: projectDir, runId: RUN_ID, ...args });

		expect(await advance({ action: "retry", target: "flag:new-ui" })).toEqual({ moved: "--action" });
		expect(await advance({ action: "continue" })).toEqual({ moved: "--action" });
		expect(runnerArgs().filter((args) => args[0] === "--advance")).toEqual([
			["--advance", RUN_ID, "--action", "retry", "--approved-hash", hash, "--target", "flag:new-ui"],
			["--advance", RUN_ID, "--action", "continue", "--approved-hash", hash],
		]);

		for (const bad of [
			{ action: "deploy" },
			{ action: "continue", runId: "../x" },
			{ action: "continue", target: "flag:" },
			{ action: "continue", target: 3 },
		]) {
			await expect(advance(bad)).rejects.toThrow("Invalid release train request");
		}
	});

	it("reads a run, the metrics and the notes", async () => {
		state.runner = (args) => ({ lines: [result({ args })] });
		expect(await call(IPC_CHANNELS.RELEASE_TRAIN_RUN, { projectPath: projectDir, runId: RUN_ID })).toEqual({
			args: ["--run", RUN_ID],
		});
		await expect(call(IPC_CHANNELS.RELEASE_TRAIN_RUN, { projectPath: projectDir, runId: "x" })).rejects.toThrow(
			"Invalid release train request",
		);
		expect(await call(IPC_CHANNELS.RELEASE_TRAIN_METRICS, { projectPath: projectDir })).toEqual({
			args: ["--metrics"],
		});
		expect(await call(IPC_CHANNELS.RELEASE_TRAIN_NOTES, { projectPath: projectDir })).toEqual({
			args: ["--notes"],
		});
		expect(await call(IPC_CHANNELS.RELEASE_TRAIN_NOTES, { projectPath: projectDir, ai: true })).toEqual({
			args: ["--notes", "--ai"],
		});
		await expect(call(IPC_CHANNELS.RELEASE_TRAIN_METRICS, { projectPath: "relative" })).rejects.toThrow(
			"Not a project of this app",
		);
	});
});
