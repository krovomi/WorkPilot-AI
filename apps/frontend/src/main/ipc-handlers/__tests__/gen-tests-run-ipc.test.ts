/**
 * @vitest-environment node
 *
 * The generational tests channels (gen-tests-run-handlers.ts): detect and
 * run start the backend runner with a checked request, one run at a time; a
 * cancel or the timeout stops it (its whole tree on Windows); a report file
 * is only what the person picked in the native dialog.
 */

import { EventEmitter } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	packaged: false,
	windows: false,
	children: [] as unknown[],
	spawned: [] as { exe: string; args: string[]; cwd: string }[],
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return world.packaged;
		},
		getAppPath: () => "/app/frontend",
	},
	ipcMain: { handle: vi.fn() },
}));
vi.mock("node:child_process", () => ({
	spawn: vi.fn((exe: string, args: string[], options: { cwd: string }) => {
		world.spawned.push({ exe, args, cwd: options.cwd });
		return world.children.shift();
	}),
	execFile: vi.fn((_file: string, _args: string[], callback: () => void) => callback()),
}));
vi.mock("../../platform", () => ({ isWindows: () => world.windows }));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: vi.fn(async () => "python3") }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: vi.fn(async () => ({})) }));
vi.mock("../../electron-utils", () => ({ showOpenDialog: vi.fn() }));

import { execFile } from "node:child_process";
import { ipcMain } from "electron";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { showOpenDialog } from "../../electron-utils";
import { registerGenTestsRunHandlers } from "../gen-tests-run-handlers";

class FakeChild extends EventEmitter {
	stdout = new EventEmitter();
	stderr = new EventEmitter();
	pid: number | undefined = 42;
	kill = vi.fn();

	finish(text: string, code: number | null): void {
		this.stdout.emit("data", Buffer.from(text));
		this.emit("close", code);
	}
}

type Handler = (event: unknown, ...args: unknown[]) => Promise<Record<string, unknown>>;

function handler(channel: string): Handler {
	const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel);
	if (!call) throw new Error(`no handler for ${channel}`);
	return call[1] as Handler;
}

function child(): FakeChild {
	const made = new FakeChild();
	world.children.push(made);
	return made;
}

async function started(): Promise<void> {
	await vi.waitFor(() => expect(world.children).toHaveLength(0));
	await Promise.resolve();
}

beforeEach(() => {
	world.packaged = false;
	world.windows = false;
	world.children = [];
	world.spawned = [];
	vi.mocked(ipcMain.handle).mockClear();
	vi.mocked(execFile).mockClear();
	registerGenTestsRunHandlers();
});

afterEach(() => {
	vi.useRealTimers();
});

describe("genTests:detect", () => {
	it("needs a project path", async () => {
		expect(await handler(IPC_CHANNELS.GEN_TESTS_DETECT)({}, null)).toEqual({
			success: false,
			error: "projectPath is required",
		});
		expect(world.spawned).toEqual([]);
	});

	it("runs the backend runner in detect mode and reads its result", async () => {
		const runner = child();
		const answer = handler(IPC_CHANNELS.GEN_TESTS_DETECT)({}, { projectPath: "/p" });
		await started();
		runner.stderr.emit("data", Buffer.from("a warning"));
		runner.finish('noise\nGEN_RESULT:{"commands":[]}\n', 0);
		expect(await answer).toEqual({ success: true, commands: [] });
		const backend = path.resolve("/app/frontend", "..", "backend");
		expect(world.spawned[0]).toEqual({
			exe: "python3",
			args: [path.resolve(backend, "runners", "generational_tests_runner.py"), "--project-path", "/p", "--mode", "detect"],
			cwd: backend,
		});
	});

	it("uses the packaged backend and says when the runner cannot start", async () => {
		world.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: "/resources", configurable: true });
		const runner = child();
		const answer = handler(IPC_CHANNELS.GEN_TESTS_DETECT)({}, { projectPath: "/p" });
		await started();
		runner.emit("error", new Error("ENOENT"));
		expect(await answer).toEqual({ success: false, error: "start_failed: ENOENT" });
		expect(world.spawned[0].cwd).toBe(path.resolve("/resources", "backend"));
	});
});

describe("genTests:run and cancel", () => {
	const request = { projectPath: "/p", mode: "capture", label: "v1", commandId: "auto" };

	it("refuses a request it cannot check", async () => {
		expect(await handler(IPC_CHANNELS.GEN_TESTS_RUN)({}, { ...request, label: "../x" })).toEqual({
			success: false,
			error: "invalid label",
		});
	});

	it("refuses a missing request, and one whose fields cannot even be read", async () => {
		const run = handler(IPC_CHANNELS.GEN_TESTS_RUN);
		expect(await run({}, undefined)).toEqual({ success: false, error: "projectPath is required" });
		const hostile = {
			get projectPath(): string {
				throw "not an Error";
			},
		};
		expect(await run({}, hostile)).toEqual({ success: false, error: "not an Error" });
	});

	it("two runs asked at once: the first to end does not free the other's place", async () => {
		const first = child();
		const second = child();
		const run = handler(IPC_CHANNELS.GEN_TESTS_RUN);
		const one = run({}, request);
		const two = run({}, request);
		await started();
		first.finish('GEN_ERROR:{"not":"a string"}', 0);
		expect(await one).toEqual({ success: false, error: "runner_failed: exit code 0" });
		expect(await run({}, request)).toEqual({ success: false, error: "busy" });
		second.finish("GEN_RESULT:null", 0);
		expect((await two).success).toBe(false);
	});

	it("runs one suite at a time and is free again once it ends", async () => {
		const first = child();
		const run = handler(IPC_CHANNELS.GEN_TESTS_RUN);
		const answer = run({}, request);
		await started();
		expect(await run({}, request)).toEqual({ success: false, error: "busy" });
		first.finish("GEN_RESULT:{}", 0);
		expect(await answer).toEqual({ success: true });
		const second = child();
		const again = run({}, request);
		await started();
		second.finish("", 1);
		expect(await again).toEqual({ success: false, error: "runner_failed: exit code 1" });
	});

	it("a cancel stops the running suite, and does nothing when none runs", async () => {
		const cancel = handler(IPC_CHANNELS.GEN_TESTS_CANCEL);
		expect(cancel({})).toBe(true);
		const runner = child();
		const answer = handler(IPC_CHANNELS.GEN_TESTS_RUN)({}, request);
		await started();
		expect(cancel({})).toBe(true);
		expect(runner.kill).toHaveBeenCalledWith("SIGTERM");
		runner.finish("", null);
		expect((await answer).success).toBe(false);
	});

	it("on Windows the whole tree is stopped, by its pid", async () => {
		world.windows = true;
		const runner = child();
		const answer = handler(IPC_CHANNELS.GEN_TESTS_RUN)({}, request);
		await started();
		handler(IPC_CHANNELS.GEN_TESTS_CANCEL)({});
		expect(vi.mocked(execFile).mock.calls[0].slice(0, 2)).toEqual(["taskkill", ["/pid", "42", "/T", "/F"]]);
		runner.pid = undefined;
		handler(IPC_CHANNELS.GEN_TESTS_CANCEL)({});
		expect(runner.kill).toHaveBeenCalledWith("SIGTERM");
		runner.finish("", null);
		await answer;
	});

	it("a runner that outlives its time is stopped", async () => {
		vi.useFakeTimers();
		const runner = child();
		const answer = handler(IPC_CHANNELS.GEN_TESTS_DETECT)({}, { projectPath: "/p" });
		for (let i = 0; i < 10 && world.children.length; i++) await Promise.resolve();
		await vi.advanceTimersByTimeAsync(31_000);
		expect(runner.kill).toHaveBeenCalledWith("SIGTERM");
		runner.finish("", null);
		await answer;
	});
});

describe("genTests:importFile", () => {
	let dir: string;

	beforeEach(() => {
		dir = mkdtempSync(path.join(tmpdir(), "gen-import-"));
	});

	afterEach(() => {
		rmSync(dir, { recursive: true, force: true });
	});

	it("reads the report the person picked", async () => {
		const file = path.join(dir, "report.xml");
		writeFileSync(file, "<testsuite/>", "utf-8");
		vi.mocked(showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [file] });
		expect(await handler(IPC_CHANNELS.GEN_TESTS_IMPORT_FILE)({})).toEqual({
			success: true,
			name: "report.xml",
			content: "<testsuite/>",
		});
	});

	it("says cancelled, too large or unreadable", async () => {
		const pick = handler(IPC_CHANNELS.GEN_TESTS_IMPORT_FILE);
		vi.mocked(showOpenDialog).mockResolvedValue({ canceled: true, filePaths: [] });
		expect(await pick({})).toEqual({ success: false, error: "cancelled" });
		vi.mocked(showOpenDialog).mockResolvedValue({ canceled: false } as never);
		expect(await pick({})).toEqual({ success: false, error: "cancelled" });
		vi.mocked(showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [dir] });
		expect(await pick({})).toEqual({ success: false, error: "report.too_large" });
		vi.mocked(showOpenDialog).mockResolvedValue({ canceled: false, filePaths: [path.join(dir, "gone.xml")] });
		expect(await pick({})).toEqual({ success: false, error: "report.unreadable" });
	});
});
