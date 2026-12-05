/**
 * @vitest-environment node
 *
 * The CI/CD runs log and the runner's answers: a log that is broken or not a
 * list reads as empty and never stops a trigger, a run the log lost by the
 * end is not written back, a plain-text answer is kept as a message, and the
 * settings show which tokens are set without their values.
 */

import { EventEmitter } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	projects: [] as Array<{ id: string; path: string; autoBuildPath: string }>,
	spawned: [] as Array<{ cmd: string; args: string[] }>,
	answer: { code: 0, stdout: "{}" },
	packaged: false,
	onSpawn: undefined as (() => void) | undefined,
}));

vi.mock("electron", async () => {
	const { sharedFakeSafeStorage } = await import("../../../__tests__/helpers/fake-safe-storage");
	return {
		app: {
			getPath: () => tmpdir(),
			getAppPath: () => path.join("/repo", "apps", "frontend"),
			get isPackaged() {
				return state.packaged;
			},
		},
		safeStorage: sharedFakeSafeStorage().safeStorage,
		ipcMain: { handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler) },
	};
});

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	spawn: (cmd: string, args: string[]) => {
		state.spawned.push({ cmd, args });
		state.onSpawn?.();
		const proc = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
		});
		setTimeout(() => {
			proc.stdout.emit("data", Buffer.from(state.answer.stdout));
			proc.emit("close", state.answer.code);
		}, 0);
		return proc;
	},
}));

vi.mock("../../project-store", () => ({ projectStore: { getProjects: () => state.projects } }));
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => "python3" }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { autoTriggerForTask, registerCICDTriggersHandlers } from "../cicd-triggers-handlers";

registerCICDTriggersHandlers();

let projectDir: string;
const runsLog = () => path.join(projectDir, ".workpilot", "cicd_runs.json");

function invoke(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return Promise.resolve(handler({}, ...args)) as Promise<Record<string, unknown>>;
}

function configure(lines: string[]) {
	mkdirSync(path.join(projectDir, ".workpilot"), { recursive: true });
	writeFileSync(path.join(projectDir, ".workpilot", ".env"), `${lines.join("\n")}\n`, "utf-8");
}

beforeEach(() => {
	projectDir = mkdtempSync(path.join(tmpdir(), "cicd-runs-"));
	state.projects = [{ id: "p1", path: projectDir, autoBuildPath: "" }];
	state.spawned = [];
	state.answer = { code: 0, stdout: "{}" };
	state.packaged = false;
	state.onSpawn = undefined;
});

afterEach(() => rmSync(projectDir, { recursive: true, force: true }));

describe("runs log", () => {
	it("reads a broken log, or one that is not a list, as no run", async () => {
		mkdirSync(path.dirname(runsLog()), { recursive: true });
		for (const content of ["{ broken", JSON.stringify({ runs: [] })]) {
			writeFileSync(runsLog(), content);
			expect(await invoke(IPC_CHANNELS.CICD_TRIGGERS_LIST_RUNS, projectDir)).toEqual({
				success: true,
				data: [],
			});
		}
	});

	it("records a trigger over a log that is not a list", async () => {
		mkdirSync(path.dirname(runsLog()), { recursive: true });
		writeFileSync(runsLog(), JSON.stringify({ runs: [] }));
		state.answer.stdout = JSON.stringify({ status: "triggered" });
		expect(await invoke(IPC_CHANNELS.CICD_TRIGGERS_TRIGGER, projectDir, { provider: "github" })).toEqual({
			success: true,
			data: { status: "triggered" },
		});
		const runs = JSON.parse(readFileSync(runsLog(), "utf-8"));
		expect(runs).toHaveLength(1);
		expect(runs[0]).toMatchObject({ provider: "github", status: "triggered", source: "manual" });
	});

	it("does not write back a run the log lost while the runner ran", async () => {
		state.onSpawn = () => rmSync(runsLog());
		expect(await invoke(IPC_CHANNELS.CICD_TRIGGERS_TRIGGER, projectDir, { provider: "gitlab" })).toEqual({
			success: true,
			data: {},
		});
		expect(existsSync(runsLog())).toBe(false);
	});

	it("reports an automatic run as failed when its run cannot be recorded", async () => {
		configure(["CICD_PROVIDER=github", "CICD_AUTO_TRIGGER=true"]);
		// A folder where the log would be written.
		mkdirSync(runsLog());
		const run = await autoTriggerForTask(
			state.projects[0] as unknown as Parameters<typeof autoTriggerForTask>[0],
			"pr",
			{ prUrl: "https://github.com/acme/shop/pull/7", taskId: "t-1", specId: "001-a" },
		);
		expect(run).toMatchObject({ provider: "github", event: "pr", status: "failed" });
		expect(run?.error).toMatch(/EISDIR|EPERM|EACCES/);
		expect(state.spawned).toEqual([]);
	});
});

describe("runner answers", () => {
	it("keeps a plain-text answer as a message, from the runner a packaged app ships", async () => {
		state.packaged = true;
		const original = process.resourcesPath;
		Object.defineProperty(process, "resourcesPath", { value: "/opt/app/resources", configurable: true });
		try {
			state.answer.stdout = "Pipeline 42 is running\n";
			expect(await invoke(IPC_CHANNELS.CICD_TRIGGERS_GET_RUN_STATUS, projectDir, "42")).toEqual({
				success: true,
				data: { message: "Pipeline 42 is running" },
			});
		} finally {
			Object.defineProperty(process, "resourcesPath", { value: original, configurable: true });
		}
		expect(state.spawned[0].args[0]).toBe(
			path.join(path.resolve("/opt/app/resources", "backend"), "runners", "cicd_triggers_runner.py"),
		);
	});
});

describe("settings", () => {
	it("reads the settings of a project not initialized yet, every set token masked", async () => {
		configure([
			"CICD_PROVIDER=azure",
			"CICD_GITLAB_TOKEN=glpat-test-0000", // pragma: allowlist secret
			"CICD_AZURE_TOKEN=azure-test-0000", // pragma: allowlist secret
			"CICD_JENKINS_URL=https://ci.example.test",
			"CICD_JENKINS_TOKEN=jenkins-test-0000", // pragma: allowlist secret
			"CICD_MONITOR_PROMETHEUS_TOKEN=prom-test-0000", // pragma: allowlist secret
		]);
		const answer = (await invoke(IPC_CHANNELS.CICD_TRIGGERS_GET_CONFIG, projectDir)) as {
			success: boolean;
			data: Record<string, unknown>;
		};
		expect(answer.success).toBe(true);
		expect(answer.data).toMatchObject({
			provider: "azure",
			github_token: "",
			gitlab_token: "***",
			azure_token: "***",
			jenkins_token: "***",
			jenkins_url: "https://ci.example.test",
			monitor_prometheus_token: "***",
		});
		expect(JSON.stringify(answer)).not.toContain("test-0000");
	});
});
