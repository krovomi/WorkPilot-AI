// @vitest-environment node
/**
 * One run of the carbon profiler runner: the command it starts, the lines it
 * reads back from its output (progress, result, error) and how it ends. The
 * process is a fake child.
 */
import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	packaged: false,
	spawned: [] as Array<{ exe: string; args: string[]; options: { cwd: string; env: unknown } }>,
	child: null as unknown,
}));

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return world.packaged;
		},
		getAppPath: () => path.join(path.sep, "app", "frontend"),
	},
}));
vi.mock("../../utils/ensure-python", () => ({ requirePythonPath: async () => "python3" }));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));
vi.mock("node:child_process", async () => {
	const { EventEmitter } = await vi.importActual<typeof import("node:events")>("node:events");
	return {
		spawn: (exe: string, args: string[], options: { cwd: string; env: unknown }) => {
			world.spawned.push({ exe, args, options });
			const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stderr: new EventEmitter() });
			world.child = child;
			return child;
		},
	};
});

import { FORMATS, MONTH, runCarbon } from "../runner";

type Child = { stdout: NodeJS.EventEmitter; stderr: NodeJS.EventEmitter; emit(e: string, ...a: unknown[]): boolean };
const child = () => world.child as Child;
const out = (text: string) => child().stdout.emit("data", Buffer.from(text));

beforeEach(() => {
	world.packaged = false;
	world.spawned = [];
	world.child = null;
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("runCarbon", () => {
	it("runs the profiler on the project and reads its progress and result, even split across chunks", async () => {
		const events: unknown[] = [];
		const { result } = await runCarbon("/p", ["--month", "2026-11"], (e) => events.push(e));
		const backend = path.resolve(path.sep, "app", "backend");
		expect(world.spawned[0]).toEqual({
			exe: "python3",
			args: [path.resolve(backend, "runners", "carbon_profiler_runner.py"), "--project-path", "/p", "--month", "2026-11"],
			options: { cwd: backend, env: { RUNNER: "1" } },
		});

		out('CARBON_EVENT:{"step":1}\nCARBON_EVENT:{broken\n\nnoise\nCARBON_RES');
		out('ULT:{"kg":2}\n');
		child().stderr.emit("data", Buffer.from("warming up"));
		child().emit("close", 0);

		await expect(result).resolves.toEqual({ kg: 2 });
		expect(events).toEqual([{ step: 1 }]);
		expect(console.error).toHaveBeenCalledWith("[CarbonProfiler] stderr:", "warming up");
	});

	it("runs the packaged backend, and reads progress without a listener", async () => {
		world.packaged = true;
		Object.defineProperty(process, "resourcesPath", { value: path.join(path.sep, "res"), configurable: true });
		const { result } = await runCarbon("/p", []);
		expect(world.spawned[0].options.cwd).toBe(path.resolve(path.sep, "res", "backend"));
		out('CARBON_EVENT:{"step":1}\nCARBON_RESULT:{"kg":0}\n');
		child().emit("close", 0);
		await expect(result).resolves.toEqual({ kg: 0 });
	});

	it("fails with the runner's own error, or its exit code, or a bad result line", async () => {
		let run = await runCarbon("/p", []);
		out("CARBON_ERROR:No data for that month\n");
		child().emit("close", 1);
		await expect(run.result).rejects.toThrow("No data for that month");

		run = await runCarbon("/p", []);
		out("CARBON_RESULT:{oops\n");
		child().emit("close", 0);
		await expect(run.result).rejects.toThrow("carbon profiler runner exited with code 0");
		expect(console.error).toHaveBeenCalledWith("[CarbonProfiler] Bad result line:", expect.any(SyntaxError));
	});

	it("fails when the runner cannot start", async () => {
		const { result } = await runCarbon("/p", []);
		child().emit("error", new Error("ENOENT"));
		await expect(result).rejects.toThrow("Failed to start the carbon profiler runner: ENOENT");
	});
});

describe("the checked values", () => {
	it("takes a month as YYYY-MM and offers three formats", () => {
		expect(MONTH.test("2026-12")).toBe(true);
		expect(MONTH.test("2026-13")).toBe(false);
		expect(FORMATS).toEqual(["json", "csv", "md"]);
	});
});
