/**
 * Git History Surgeon: each channel takes a project of the app and checked
 * values; a plan or a branch list reaches the runner through a temporary
 * file, removed afterwards; the runner's result, error line or exit code is
 * the answer; a new scan or Cancel stops the long run in progress.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { type FakeProcess, fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const electron = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	sent: [] as unknown[][],
	app: { isPackaged: false, getAppPath: () => "/app/frontend" },
}));
vi.mock("electron", () => ({
	app: electron.app,
	BrowserWindow: {
		getAllWindows: () => [
			{ webContents: { send: (...args: unknown[]) => electron.sent.push(args) } },
		],
	},
	ipcMain: {
		handle: (channel: string, fn: Handler) => electron.handlers.set(channel, fn),
	},
}));
const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
vi.mock("../../security/renderer-path", () => ({
	resolveKnownProject: (p: unknown) => (p === "/work/repo" ? "/work/repo" : null),
}));
vi.mock("../../utils/ensure-python", () => ({
	requirePythonPath: async () => "/venv/bin/python",
}));
vi.mock("../../utils/python-runner-env", () => ({
	pythonRunnerEnv: async () => ({ RUNNER: "1" }),
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerGitSurgeonHandlers } from "../git-surgeon-handlers";

const SHA = "a".repeat(40);
const SHA2 = "b".repeat(40);
const PLAN = {
	base: SHA,
	head: SHA2,
	branch: "cleaned",
	plan: [{ kind: "keep", sources: [SHA2], message: "Add login", paths: [] }],
};
const runs: FakeProcess[] = [];
const inputs: string[] = [];

function next(run: FakeRun) {
	spawn.mockImplementationOnce((_cmd: string, args: string[]) => {
		const fileArg = args.findIndex((a) => a === "--apply" || a === "--delete-branches");
		if (fileArg >= 0) {
			const file = args[fileArg + 1];
			inputs.push(file, readFileSync(file, "utf-8"));
		}
		const proc = fakeProcess(run);
		runs.push(proc);
		return proc;
	});
}
const result = (value: unknown) => `GIT_SURGEON_RESULT:${JSON.stringify(value)}\n`;
function call(channel: string, args?: unknown) {
	const handler = electron.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return handler({}, args) as Promise<unknown>;
}
const runnerArgs = (i = 0) => (spawn.mock.calls[i][1] as string[]).slice(1);

beforeEach(() => {
	electron.handlers.clear();
	electron.sent.length = 0;
	electron.app.isPackaged = false;
	spawn.mockReset();
	runs.length = 0;
	inputs.length = 0;
	registerGitSurgeonHandlers();
});

describe("history scan", () => {
	it("runs the runner of the source tree on the project and broadcasts its events and result", async () => {
		next({
			stdout: [
				'GIT_SURGEON_EVENT:{"step":1}\nGIT_SURGEON_EVENT:{bad\n',
				`\nother line\n${result({ commits: 3 }).slice(0, 10)}`,
				`${result({ commits: 3 }).slice(10)}`,
			],
		});
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_RUN, { projectPath: "/work/repo", maxCommits: 50 }),
		).resolves.toEqual({ commits: 3 });
		error.mockRestore();
		const backend = path.resolve("/app/frontend", "..", "backend");
		expect(spawn).toHaveBeenCalledWith(
			"/venv/bin/python",
			[
				path.resolve(backend, "runners", "git_surgeon_runner.py"),
				"--project-path",
				"/work/repo",
				"--max-commits",
				"50",
			],
			{ cwd: backend, env: { RUNNER: "1" } },
		);
		expect(electron.sent).toEqual([
			[IPC_CHANNELS.GIT_SURGEON_EVENT, { step: 1 }],
			[IPC_CHANNELS.GIT_SURGEON_RESULT, { commits: 3 }],
		]);
	});

	it("keeps a sane commit count and uses the packaged backend once installed", async () => {
		electron.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		for (const maxCommits of [0, 5001, 2.5, "50", undefined]) {
			next({ stdout: result({}) });
			await call(IPC_CHANNELS.GIT_SURGEON_RUN, { projectPath: "/work/repo", maxCommits });
		}
		expect(spawn.mock.calls.map((c) => (c[1] as string[]).at(-1))).toEqual([
			"500",
			"500",
			"500",
			"500",
			"500",
		]);
		expect(spawn.mock.calls[0][2].cwd).toBe(path.resolve("/opt/WorkPilot/resources", "backend"));
	});

	it("broadcasts the runner's error line, a plain one, or its exit code", async () => {
		next({ stdout: 'GIT_SURGEON_ERROR:"Not a git repository"\n', code: 1 });
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_RUN, { projectPath: "/work/repo" }),
		).rejects.toThrow("Not a git repository");
		next({ stdout: "GIT_SURGEON_ERROR:{\"code\":7}\n", code: 1 });
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_RUN, { projectPath: "/work/repo" }),
		).rejects.toThrow('{"code":7}');
		next({ stdout: "GIT_SURGEON_ERROR:raw text\n", code: 1 });
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_RUN, { projectPath: "/work/repo" }),
		).rejects.toThrow("raw text");
		next({ stdout: "GIT_SURGEON_RESULT:{bad\n", stderr: "warning", code: 0 });
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_RUN, { projectPath: "/work/repo" }),
		).rejects.toThrow("git surgeon runner exited with code 0");
		error.mockRestore();
		next({ error: new Error("ENOENT") });
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_RUN, { projectPath: "/work/repo" }),
		).rejects.toThrow("Failed to start git surgeon runner: ENOENT");
		expect(electron.sent.map((s) => s[0])).toEqual(
			Array(5).fill(IPC_CHANNELS.GIT_SURGEON_ERROR),
		);
	});

	it("refuses a folder that is not a project of the app", async () => {
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_RUN, { projectPath: "/etc" }),
		).rejects.toThrow("Not a project of this app");
		expect(electron.sent).toEqual([
			[IPC_CHANNELS.GIT_SURGEON_ERROR, "Not a project of this app"],
		]);
		expect(spawn).not.toHaveBeenCalled();
	});

	it("broadcasts a thrown value that is not an Error as text", async () => {
		spawn.mockImplementationOnce(() => {
			throw "no runner";
		});
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_RUN, { projectPath: "/work/repo" }),
		).rejects.toBe("no runner");
		expect(electron.sent).toEqual([[IPC_CHANNELS.GIT_SURGEON_ERROR, "no runner"]]);
	});
});

describe("plan", () => {
	it("passes a checked base and the AI switch", async () => {
		next({ stdout: result({ plan: [] }) });
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_PLAN, { projectPath: "/work/repo", base: "main~3", ai: true }),
		).resolves.toEqual({ plan: [] });
		expect(runnerArgs()).toEqual(["--project-path", "/work/repo", "--plan", "--base", "main~3", "--ai"]);
		next({ stdout: result({ plan: [] }) });
		await call(IPC_CHANNELS.GIT_SURGEON_PLAN, { projectPath: "/work/repo", base: "", ai: "yes" });
		expect(runnerArgs(1)).toEqual(["--project-path", "/work/repo", "--plan"]);
	});

	it("refuses a base that is not a revision", async () => {
		for (const base of ["--upload-pack=x", "a..b", 3]) {
			await expect(
				call(IPC_CHANNELS.GIT_SURGEON_PLAN, { projectPath: "/work/repo", base }),
			).rejects.toThrow("Not a commit or branch name");
		}
		await expect(call(IPC_CHANNELS.GIT_SURGEON_PLAN, undefined)).rejects.toThrow(
			"Not a project of this app",
		);
		expect(spawn).not.toHaveBeenCalled();
	});
});

describe("apply and delete branches", () => {
	it("hands the checked plan to the runner in a file it removes afterwards", async () => {
		next({ stdout: result({ branch: "cleaned" }) });
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_APPLY, { projectPath: "/work/repo", plan: PLAN }),
		).resolves.toEqual({ branch: "cleaned" });
		const [file, content] = inputs;
		expect(JSON.parse(content)).toEqual(PLAN);
		expect(runnerArgs()).toEqual(["--project-path", "/work/repo", "--apply", file]);
		expect(existsSync(path.dirname(file))).toBe(false);
	});

	it("removes the file when the runner fails too", async () => {
		next({ code: 1 });
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_APPLY, { projectPath: "/work/repo", plan: PLAN }),
		).rejects.toThrow("exited with code 1");
		expect(existsSync(path.dirname(inputs[0]))).toBe(false);
	});

	it("refuses a plan of another shape", async () => {
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_APPLY, { projectPath: "/work/repo", plan: { ...PLAN, base: "HEAD" } }),
		).rejects.toThrow("The plan is not of the known shape");
		expect(spawn).not.toHaveBeenCalled();
	});

	it("deletes only a list of branch names", async () => {
		next({ stdout: result({ deleted: ["old"] }) });
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_DELETE_BRANCHES, { projectPath: "/work/repo", names: ["old"] }),
		).resolves.toEqual({ deleted: ["old"] });
		expect(JSON.parse(inputs[1])).toEqual(["old"]);
		expect(runnerArgs().slice(2)).toEqual(["--delete-branches", inputs[0]]);
		for (const names of [[], ["-D"], "old", undefined]) {
			await expect(
				call(IPC_CHANNELS.GIT_SURGEON_DELETE_BRANCHES, { projectPath: "/work/repo", names }),
			).rejects.toThrow("Not a list of branch names");
		}
	});
});

describe("branches, history and cancel", () => {
	it("lists the branches and the history", async () => {
		next({ stdout: result({ branches: [] }) });
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_BRANCHES, { projectPath: "/work/repo" }),
		).resolves.toEqual({ branches: [] });
		next({ stdout: result({ entries: [] }) });
		await expect(
			call(IPC_CHANNELS.GIT_SURGEON_HISTORY, { projectPath: "/work/repo" }),
		).resolves.toEqual({ entries: [] });
		expect(runnerArgs(0).at(-1)).toBe("--branches");
		expect(runnerArgs(1).at(-1)).toBe("--history");
	});

	it("stops the long run in progress on cancel or on a new scan, not a short one", async () => {
		next({ hang: true });
		const scan = call(IPC_CHANNELS.GIT_SURGEON_RUN, { projectPath: "/work/repo" });
		await vi.waitFor(() => expect(runs).toHaveLength(1));
		await new Promise((r) => setTimeout(r, 0));
		expect(call(IPC_CHANNELS.GIT_SURGEON_CANCEL)).toBe(true);
		expect(runs[0].signals).toEqual(["SIGTERM"]);
		runs[0].finish(null);
		await expect(scan).rejects.toThrow("exited with code null");

		next({ hang: true });
		const plan = call(IPC_CHANNELS.GIT_SURGEON_PLAN, { projectPath: "/work/repo" });
		await vi.waitFor(() => expect(runs).toHaveLength(2));
		await new Promise((r) => setTimeout(r, 0));
		next({ stdout: result({ branches: [] }) });
		await call(IPC_CHANNELS.GIT_SURGEON_BRANCHES, { projectPath: "/work/repo" });
		expect(runs[1].signals).toEqual([]);
		next({ stdout: result({}) });
		await call(IPC_CHANNELS.GIT_SURGEON_RUN, { projectPath: "/work/repo" });
		expect(runs[1].signals).toEqual(["SIGTERM"]);
		runs[1].finish(0);
		await expect(plan).rejects.toThrow("exited with code 0");
		expect(call(IPC_CHANNELS.GIT_SURGEON_CANCEL)).toBe(true);
	});
});
