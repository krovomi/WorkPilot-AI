/**
 * @vitest-environment node
 *
 * The blast radius view names a project folder and target files: the main
 * process runs the analysis only on a folder of an open project, with
 * targets kept inside it, and gives the runner no credential (rule S6).
 */

import { EventEmitter } from "node:events";
import {
	mkdirSync,
	mkdtempSync,
	realpathSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, request: unknown) => Promise<unknown>;

const state = vi.hoisted(() => ({
	project: "",
	handlers: new Map<string, (event: unknown, request: unknown) => Promise<unknown>>(),
	spawns: [] as { args: string[]; env: Record<string, string> }[],
	cwds: [] as string[],
	packaged: false,
	// What the next runner prints, exits with, or fails to start with.
	run: { stdout: "", stderr: "", code: 0 as number | null, error: undefined as Error | undefined },
}));

const DEFAULT_RUN = { stdout: `${JSON.stringify({ targets: [] })}\n`, stderr: "", code: 0, error: undefined };

vi.mock("electron", () => ({
	app: {
		get isPackaged() {
			return state.packaged;
		},
		getAppPath: () => "/app/frontend",
	},
	ipcMain: {
		handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler),
	},
}));

vi.mock("../../project-store", () => ({
	projectStore: { getProjects: () => [{ id: "p1", path: state.project }] },
}));

vi.mock("../../utils/ensure-python", () => ({
	requirePythonPath: async () => "/usr/bin/python3",
}));

vi.mock("../../utils/python-runner-env", () => ({
	pythonStaticRunnerEnv: (backendPath: string) => ({ PYTHONPATH: backendPath }),
}));

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	spawn: (_exe: string, args: string[], options: { cwd: string; env: Record<string, string> }) => {
		state.spawns.push({ args, env: options.env });
		state.cwds.push(options.cwd);
		const run = state.run;
		const child = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
		});
		setImmediate(() => {
			if (run.error) {
				child.emit("error", run.error);
				return;
			}
			if (run.stdout) child.stdout.emit("data", Buffer.from(run.stdout));
			if (run.stderr) child.stderr.emit("data", Buffer.from(run.stderr));
			child.emit("close", run.code);
		});
		return child;
	},
}));

const { IPC_CHANNELS } = await import("../../../shared/constants/ipc");
const { registerBlastRadiusHandlers, confineTargets, MAX_TARGETS } = await import(
	"../blast-radius-handlers"
);

let base: string;
let outside: string;

function analyze(request: unknown): Promise<unknown> {
	const handler = state.handlers.get(IPC_CHANNELS.BLAST_RADIUS_ANALYZE);
	if (!handler) throw new Error("handler not registered");
	return handler({}, request);
}

function lastRun(): { root: string; targets: string } {
	const run = state.spawns.at(-1);
	if (!run) throw new Error("runner not launched");
	return {
		root: run.args[run.args.indexOf("--project-root") + 1],
		targets: run.args[run.args.indexOf("--targets") + 1],
	};
}

beforeAll(() => {
	base = realpathSync(mkdtempSync(path.join(tmpdir(), "blast-radius-args-")));
	state.project = path.join(base, "repo");
	outside = path.join(base, "outside");
	mkdirSync(path.join(state.project, "src"), { recursive: true });
	mkdirSync(path.join(base, "repo2"));
	mkdirSync(outside);
	writeFileSync(path.join(state.project, "src", "app.ts"), "export const a = 1;\n");
	writeFileSync(path.join(outside, "secret.ts"), "export const s = 1;\n");
	symlinkSync(outside, path.join(state.project, "out-link"));
	registerBlastRadiusHandlers();
});

afterAll(() => {
	rmSync(base, { recursive: true, force: true });
});

beforeEach(() => {
	state.spawns.length = 0;
	state.cwds.length = 0;
	state.packaged = false;
	state.run = { ...DEFAULT_RUN };
});

describe("blast radius project root", () => {
	it("runs on a registered project with relative targets", async () => {
		await expect(
			analyze({ projectRoot: state.project, targets: ["src/app.ts"] }),
		).resolves.toEqual({ targets: [] });
		expect(lastRun()).toEqual({ root: state.project, targets: path.join("src", "app.ts") });
		expect(state.spawns[0].env).toEqual({ PYTHONPATH: path.resolve("/app/frontend", "..", "backend") });
	});

	it("accepts a folder inside the project", async () => {
		await analyze({ projectRoot: path.join(state.project, "src"), targets: ["app.ts"] });
		expect(lastRun()).toEqual({ root: path.join(state.project, "src"), targets: "app.ts" });
	});

	it.each([
		["a folder outside every project", () => outside],
		["a sibling sharing the prefix", () => path.join(base, "repo2")],
		["a link out of the project", () => path.join(state.project, "out-link")],
		["a relative path", () => "repo"],
		["a file", () => path.join(state.project, "src", "app.ts")],
		["a number", () => 42],
	])("refuses %s", async (_label, root) => {
		await expect(analyze({ projectRoot: root(), targets: ["a.ts"] })).rejects.toThrow(
			"The project root is not in an open project.",
		);
		expect(state.spawns).toHaveLength(0);
	});

	it.each([
		["no request", undefined],
		["a string request", "x"],
	])("refuses %s", async (_label, request) => {
		await expect(analyze(request)).rejects.toThrow("not in an open project");
		expect(state.spawns).toHaveLength(0);
	});
});

describe("blast radius targets", () => {
	it.each([
		["not a list", "src/app.ts"],
		["a list with a non-string", ["src/app.ts", 3]],
		["too long a list", Array.from({ length: MAX_TARGETS + 1 }, (_, i) => `f${i}.ts`)],
	])("refuses %s", async (_label, targets) => {
		await expect(analyze({ projectRoot: state.project, targets })).rejects.toThrow(
			`Give at most ${MAX_TARGETS} target paths.`,
		);
		expect(state.spawns).toHaveLength(0);
	});

	it("keeps only the targets inside the root", async () => {
		await analyze({
			projectRoot: state.project,
			targets: [
				path.join(state.project, "src", "app.ts"),
				"src/app.ts",
				"src/new-file.ts",
				"../outside/secret.ts",
				path.join(outside, "secret.ts"),
				"out-link/secret.ts",
				"src/a.ts,../outside/secret.ts",
				"   ",
			],
		});
		expect(lastRun()).toEqual({
			root: state.project,
			targets: ["src/app.ts", "src/new-file.ts"].map(path.normalize).join(","),
		});
	});

	it("runs with no target left when none stays inside", async () => {
		expect(confineTargets(state.project, state.project, [path.join(outside, "secret.ts")])).toEqual(
			[],
		);
		await analyze({ projectRoot: state.project, targets: ["../outside/secret.ts"] });
		expect(lastRun().targets).toBe("");
	});
});

describe("blast radius runner", () => {
	const request = () => ({ projectRoot: state.project, targets: ["src/app.ts"] });

	it("answers the report on the runner's last line", async () => {
		state.run = { ...DEFAULT_RUN, stdout: `progress\n${JSON.stringify({ score: 3 })}\n` };
		await expect(analyze(request())).resolves.toEqual({ score: 3 });
		expect(state.cwds).toEqual([path.resolve("/app/frontend", "..", "backend")]);
	});

	it("runs the backend shipped with a packaged app", async () => {
		state.packaged = true;
		vi.stubGlobal("process", Object.assign(Object.create(process), { resourcesPath: "/opt/app/resources" }));
		try {
			await analyze(request());
		} finally {
			vi.unstubAllGlobals();
		}
		expect(state.cwds).toEqual([path.resolve("/opt/app/resources", "backend")]);
	});

	it("says when the runner printed nothing, with its error output or without", async () => {
		state.run = { ...DEFAULT_RUN, stdout: "\n", stderr: "Traceback", code: 1 };
		await expect(analyze(request())).rejects.toThrow(
			"blast-radius runner produced no output. Exit code: 1. Stderr: Traceback",
		);
		state.run = { ...DEFAULT_RUN, stdout: "", code: 1 };
		await expect(analyze(request())).rejects.toThrow("Stderr: (empty)");
	});

	it("passes on the error the runner reports, text or object", async () => {
		state.run = { ...DEFAULT_RUN, stdout: JSON.stringify({ error: "no git repository" }) };
		await expect(analyze(request())).rejects.toThrow("no git repository");
		state.run = { ...DEFAULT_RUN, stdout: JSON.stringify({ error: { code: 4 } }) };
		await expect(analyze(request())).rejects.toThrow('{"code":4}');
	});

	it("refuses a report from a runner that failed", async () => {
		state.run = { ...DEFAULT_RUN, stdout: JSON.stringify({ score: 1 }), stderr: "boom", code: 2 };
		await expect(analyze(request())).rejects.toThrow("runner exit 2: boom");
	});

	it("says when the last line is not JSON", async () => {
		state.run = { ...DEFAULT_RUN, stdout: "{ half" };
		await expect(analyze(request())).rejects.toThrow(
			/Failed to parse blast-radius runner output: .*\. Last line: \{ half/,
		);
	});

	it("fails when the runner cannot start", async () => {
		state.run = { ...DEFAULT_RUN, error: new Error("spawn python ENOENT") };
		await expect(analyze(request())).rejects.toThrow("spawn python ENOENT");
	});
});
