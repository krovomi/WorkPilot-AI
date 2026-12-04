/**
 * @vitest-environment node
 *
 * The Self-Healing handlers past their input checks (those:
 * self-healing-handlers-inputs.test.ts): the dashboard with and without the
 * Python runner, the mode settings on disk, the built-in fragility scan over
 * a real git repository, and the runner's answers to a fix, a retry or a
 * dismissal.
 *
 * Replaced seams: the Python runner (`spawn` with an argument list answers as
 * the test's script says; a shell command, which only the built-in scanner
 * runs, is the real one), the Python path and the runner's environment (their
 * own tests: python-runner-env.test.ts).
 */

import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";

type Outcome = { stdout?: string; stderr?: string; code?: number; fail?: Error };

const state = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	runs: [] as { cmd: string; args: string[]; options: Record<string, unknown> }[],
	runner: (_args: string[]): Outcome => ({ code: 1 }),
	python: "python3",
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(channel, fn),
	},
}));
vi.mock("../../utils/python-runner-env", () => ({ pythonRunnerEnv: async () => ({ RUNNER: "1" }) }));
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => state.python }));
vi.mock("node:child_process", async (original) => {
	const real = await original<typeof import("node:child_process")>();
	const { EventEmitter } = await import("node:events");
	return {
		...real,
		spawn: (cmd: string, args: unknown, options: Record<string, unknown>) => {
			if (!Array.isArray(args)) return real.spawn(cmd, args as never);
			state.runs.push({ cmd, args, options });
			const outcome = state.runner(args.slice(3));
			const proc = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
			});
			setTimeout(() => {
				if (outcome.fail) return void proc.emit("error", outcome.fail);
				if (outcome.stdout) proc.stdout.emit("data", Buffer.from(outcome.stdout));
				if (outcome.stderr) proc.stderr.emit("data", Buffer.from(outcome.stderr));
				proc.emit("close", outcome.code ?? 0);
			}, 0);
			return proc;
		},
	};
});

import { registerSelfHealingHandlers } from "../self-healing-handlers";

let project: string;

function call(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return Promise.resolve(handler({}, ...args)) as Promise<Record<string, unknown>>;
}

const dataDir = () => path.join(project, ".workpilot", "self-healing");
const writeData = (name: string, value: unknown) => {
	mkdirSync(dataDir(), { recursive: true });
	writeFileSync(path.join(dataDir(), name), JSON.stringify(value));
};
const readData = (name: string) => JSON.parse(readFileSync(path.join(dataDir(), name), "utf-8"));
const runnerArgs = () => state.runs.map((r) => r.args.slice(3));

function git(...args: string[]): void {
	execFileSync("git", args, { cwd: project, stdio: "pipe" });
}

beforeEach(() => {
	project = realpathSync(mkdtempSync(path.join(tmpdir(), "self-healing-")));
	state.handlers.clear();
	state.runs = [];
	state.runner = () => ({ code: 1, stderr: "no python" });
	state.python = "python3";
	registerSelfHealingHandlers();
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(project, { recursive: true, force: true });
});

describe("SELF_HEALING_GET_DASHBOARD", () => {
	it("answers the runner's dashboard with the mode settings saved on disk", async () => {
		writeData("config.json", { cicd: { enabled: true }, proactive: { riskThreshold: 60 } });
		state.runner = () => ({ stdout: JSON.stringify({ incidents: [{ id: "a" }] }) });
		expect(await call(IPC_CHANNELS.SELF_HEALING_GET_DASHBOARD, project)).toEqual({
			success: true,
			data: {
				incidents: [{ id: "a" }],
				cicdConfig: { enabled: true },
				productionConfig: null,
				proactiveConfig: { riskThreshold: 60 },
			},
		});
		const [run] = state.runs;
		expect(run.cmd).toBe("python3");
		expect(run.args[0]).toMatch(/runners[\\/]self_healing_runner\.py$/);
		expect(run.args.slice(1)).toEqual(["--project", project, "dashboard", "--json"]);
		expect(run.options).toMatchObject({ stdio: ["ignore", "pipe", "pipe"], env: { RUNNER: "1" } });
	});

	it("builds the dashboard from the saved incidents when the runner cannot answer", async () => {
		writeData("incidents.json", [
			{ id: "1", status: "resolved" },
			{ id: "2", status: "failed" },
			{ id: "3", status: "fixing" },
			{ id: "4", status: "resolved" },
		]);
		writeData("operations.json", [{ id: "op1" }, { id: "op2", completed_at: "2026-11-29" }]);
		writeData("fragility_reports.json", { not: "a list" });
		const { data } = await call(IPC_CHANNELS.SELF_HEALING_GET_DASHBOARD, project);
		expect(data).toMatchObject({
			activeOperations: [{ id: "op1" }],
			fragilityReports: [],
			stats: { totalIncidents: 4, resolvedIncidents: 2, activeIncidents: 1, autoFixRate: 50 },
			proactiveSummary: { scanned: false, files_at_risk: 0 },
			cicdConfig: null,
		});

		state.runner = () => ({ stdout: "not json" });
		rmSync(dataDir(), { recursive: true });
		writeData("fragility_reports.json", [{ file_path: "a.ts" }]);
		expect((await call(IPC_CHANNELS.SELF_HEALING_GET_DASHBOARD, project)).data).toMatchObject({
			incidents: [],
			stats: { totalIncidents: 0, autoFixRate: 0 },
			proactiveSummary: { scanned: true, files_at_risk: 1 },
		});
	});

	it("runs the packaged backend when there is one, and python3 when no Python is set", async () => {
		const resources = path.join(project, "resources");
		mkdirSync(path.join(resources, "backend"), { recursive: true });
		const previous = process.resourcesPath;
		Object.defineProperty(process, "resourcesPath", { value: resources, configurable: true });
		state.python = "";
		try {
			await call(IPC_CHANNELS.SELF_HEALING_GET_DASHBOARD, project);
		} finally {
			Object.defineProperty(process, "resourcesPath", { value: previous, configurable: true });
		}
		expect(state.runs[0].cmd).toBe("python3");
		expect(state.runs[0].options.cwd).toBe(path.join(resources, "backend"));
		expect(state.runs[0].args[0]).toBe(path.join(resources, "backend", "runners", "self_healing_runner.py"));
	});
});

describe("SELF_HEALING_GET_INCIDENTS", () => {
	it("asks the runner for the incidents of every mode or of one", async () => {
		state.runner = (args) => ({ stdout: JSON.stringify(args) });
		expect(await call(IPC_CHANNELS.SELF_HEALING_GET_INCIDENTS, project)).toEqual({
			success: true,
			data: ["incidents"],
		});
		expect((await call(IPC_CHANNELS.SELF_HEALING_GET_INCIDENTS, project, "cicd")).data).toEqual([
			"incidents",
			"--mode",
			"cicd",
		]);
		state.runner = () => ({ code: 2 });
		expect(await call(IPC_CHANNELS.SELF_HEALING_GET_INCIDENTS, project)).toEqual({ success: true, data: [] });
	});
});

describe("mode settings", () => {
	it.each([
		[IPC_CHANNELS.SELF_HEALING_CICD_CONFIG, "cicd"],
		[IPC_CHANNELS.SELF_HEALING_PRODUCTION_CONFIG, "production"],
		[IPC_CHANNELS.SELF_HEALING_PROACTIVE_CONFIG, "proactive"],
	])("merges %s into what the project saved", async (channel, mode) => {
		writeData("config.json", { [mode]: { enabled: false, branch: "main" }, other: { kept: true } });
		expect(await call(channel, project, { enabled: true })).toEqual({
			success: true,
			mode,
			config: { enabled: true, branch: "main" },
		});
		expect(readData("config.json")).toEqual({ [mode]: { enabled: true, branch: "main" }, other: { kept: true } });
	});

	it.each([
		IPC_CHANNELS.SELF_HEALING_CICD_CONFIG,
		IPC_CHANNELS.SELF_HEALING_PRODUCTION_CONFIG,
		IPC_CHANNELS.SELF_HEALING_PROACTIVE_CONFIG,
	])("reports %s it cannot save", async (channel) => {
		writeFileSync(path.join(project, ".workpilot"), "a file where the folder goes");
		const result = await call(channel, project, { enabled: true });
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/ENOTDIR|EEXIST/);
	});
});

describe("SELF_HEALING_PROACTIVE_SCAN", () => {
	beforeEach(() => {
		vi.stubEnv("GIT_CONFIG_GLOBAL", path.join(project, "gitconfig"));
		vi.stubEnv("GIT_CONFIG_NOSYSTEM", "1");
		vi.stubEnv("GIT_AUTHOR_NAME", "Test");
		vi.stubEnv("GIT_AUTHOR_EMAIL", "test@example.test");
		vi.stubEnv("GIT_COMMITTER_NAME", "Test");
		vi.stubEnv("GIT_COMMITTER_EMAIL", "test@example.test");
	});

	it("leaves the scan to the runner when it answers", async () => {
		state.runner = () => ({ stdout: "{}" });
		expect(await call(IPC_CHANNELS.SELF_HEALING_PROACTIVE_SCAN, project)).toEqual({ success: true });
		expect(runnerArgs()).toEqual([["proactive"]]);
	});

	it("scans the tracked source files itself otherwise, riskiest first, above the project's threshold", async () => {
		const branches = (n: number) => Array.from({ length: n }, (_, i) => `if (a${i}) { b(); } else { c(); }`).join("\n");
		mkdirSync(path.join(project, "src", "__tests__"), { recursive: true });
		writeFileSync(path.join(project, "src", "risky.ts"), branches(30));
		writeFileSync(path.join(project, "src", "medium.py"), branches(12));
		writeFileSync(path.join(project, "src", "calm.go"), "package main\n");
		writeFileSync(path.join(project, "src", "risky.test.ts"), branches(40));
		writeFileSync(path.join(project, "src", "__tests__", "x.ts"), branches(40));
		writeFileSync(path.join(project, "README.md"), branches(40));
		writeFileSync(path.join(project, "src", "gone.ts"), branches(40));
		git("init", "-q");
		git("add", ".");
		git("commit", "-q", "-m", "first");
		writeFileSync(path.join(project, "src", "risky.ts"), `${branches(30)}\n// again`);
		git("commit", "-q", "-am", "second");
		rmSync(path.join(project, "src", "gone.ts"));
		writeData("config.json", { proactive: { riskThreshold: 20 } });

		expect(await call(IPC_CHANNELS.SELF_HEALING_PROACTIVE_SCAN, project)).toEqual({ success: true });
		const reports = readData("fragility_reports.json") as { file_path: string; git_churn_count: number }[];
		expect(reports.map((r) => [r.file_path, r.git_churn_count])).toEqual([
			["src/risky.ts", 2],
			["src/medium.py", 1],
		]);
		expect(reports[0]).toMatchObject({ cyclomatic_complexity: 61, test_coverage_percent: 0, suggested_tests: [] });

		// The default threshold (40) keeps only the riskiest
		writeData("config.json", {});
		await call(IPC_CHANNELS.SELF_HEALING_PROACTIVE_SCAN, project);
		expect(readData("fragility_reports.json").map((r: { file_path: string }) => r.file_path)).toEqual([
			"src/risky.ts",
		]);
	});

	it("finds nothing to scan outside a git repository", async () => {
		expect(await call(IPC_CHANNELS.SELF_HEALING_PROACTIVE_SCAN, project)).toEqual({ success: true });
		expect(readData("fragility_reports.json")).toEqual([]);
	});

	it("reports a scan it cannot save", async () => {
		writeFileSync(path.join(project, ".workpilot"), "a file where the folder goes");
		const result = await call(IPC_CHANNELS.SELF_HEALING_PROACTIVE_SCAN, project);
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/ENOTDIR|EEXIST/);
	});
});

describe("fixing, retrying and dismissing an incident", () => {
	it("runs the fix and the retry, and reports a runner that fails or does not start", async () => {
		state.runner = () => ({ stdout: "done" });
		expect(await call(IPC_CHANNELS.SELF_HEALING_TRIGGER_FIX, project, "abc123")).toEqual({ success: true });
		expect(await call(IPC_CHANNELS.SELF_HEALING_RETRY_INCIDENT, project, "abc123")).toEqual({ success: true });
		expect(runnerArgs()).toEqual([
			["fix", "--incident-id", "abc123"],
			["retry", "--incident-id", "abc123"],
		]);
		expect(state.runs[0].options).toMatchObject({ timeout: 300000 });

		state.runner = () => ({ code: 3, stdout: "partial", stderr: "agent crashed" });
		for (const channel of [IPC_CHANNELS.SELF_HEALING_TRIGGER_FIX, IPC_CHANNELS.SELF_HEALING_RETRY_INCIDENT]) {
			expect(await call(channel, project, "abc123")).toEqual({
				success: false,
				error: "Error: Self-healing runner exited with code 3: agent crashed",
			});
		}
		state.runner = () => ({ fail: new Error("spawn python3 ENOENT") });
		for (const channel of [IPC_CHANNELS.SELF_HEALING_TRIGGER_FIX, IPC_CHANNELS.SELF_HEALING_RETRY_INCIDENT]) {
			expect(await call(channel, project, "abc123")).toEqual({
				success: false,
				error: "Error: spawn python3 ENOENT",
			});
		}
	});

	it("answers what the runner says of a dismissal", async () => {
		state.runner = () => ({ stdout: '{"success":true,"dismissed":"abc123"}' });
		expect(await call(IPC_CHANNELS.SELF_HEALING_DISMISS_INCIDENT, project, "abc123")).toEqual({
			success: true,
			dismissed: "abc123",
		});
		state.runner = () => ({ stdout: "not json" });
		expect((await call(IPC_CHANNELS.SELF_HEALING_DISMISS_INCIDENT, project, "abc123")).success).toBe(false);
		state.runner = () => ({ code: 1, stderr: "unknown incident" });
		expect(await call(IPC_CHANNELS.SELF_HEALING_DISMISS_INCIDENT, project, "abc123")).toEqual({
			success: false,
			error: "Error: Self-healing runner exited with code 1: unknown incident",
		});
		state.runner = () => ({ fail: new Error("spawn python3 ENOENT") });
		expect(await call(IPC_CHANNELS.SELF_HEALING_DISMISS_INCIDENT, project, "abc123")).toEqual({
			success: false,
			error: "Error: spawn python3 ENOENT",
		});
	});
});
