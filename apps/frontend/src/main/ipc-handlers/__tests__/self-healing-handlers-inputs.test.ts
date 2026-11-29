/**
 * @vitest-environment node
 *
 * The Self-Healing handlers check what the renderer sends before the runner
 * starts or the config file is written: ids, modes and settings.
 */
import { EventEmitter } from "node:events";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";

const state = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	spawns: [] as Array<{ args: string[]; options: Record<string, unknown>; stdin: string[] }>,
	stdout: "{}",
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(channel, fn),
	},
}));
vi.mock("../../utils/python-runner-env", () => ({
	pythonRunnerEnv: vi.fn(async () => ({ PATH: "/usr/bin" })),
}));
vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => "python3" }));
vi.mock("node:child_process", async (original) => ({
	...(await original<typeof import("node:child_process")>()),
	spawn: (_command: string, args: string[], options: Record<string, unknown>) => {
		const stdin: string[] = [];
		state.spawns.push({ args, options, stdin });
		const proc = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
			stdin: { end: (data: string) => stdin.push(data) },
			kill: vi.fn(),
		});
		setTimeout(() => {
			proc.stdout.emit("data", Buffer.from(state.stdout));
			proc.emit("close", 0);
		}, 0);
		return proc;
	},
}));

import { INVALID_INPUT, modeConfig } from "../self-healing-inputs";
import { registerSelfHealingHandlers } from "../self-healing-handlers";

function call(channel: string, ...args: unknown[]): Promise<unknown> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return Promise.resolve(handler({}, ...args));
}

const HOSTILE_IDS = ["--project=/etc", "--x", "", "a b", "../x", 7, null, "a".repeat(129)];

describe("Self-Healing handler inputs", () => {
	let project: string;

	beforeEach(() => {
		project = mkdtempSync(path.join(tmpdir(), "self-healing-inputs-"));
		state.handlers.clear();
		state.spawns = [];
		state.stdout = "{}";
		registerSelfHealingHandlers();
	});

	afterEach(() => {
		rmSync(project, { recursive: true, force: true });
	});

	it.each([
		IPC_CHANNELS.SELF_HEALING_TRIGGER_FIX,
		IPC_CHANNELS.SELF_HEALING_DISMISS_INCIDENT,
		IPC_CHANNELS.SELF_HEALING_RETRY_INCIDENT,
	])("%s refuses an id that is not one, and starts nothing", async (channel) => {
		for (const id of HOSTILE_IDS) {
			expect(await call(channel, project, id)).toEqual(INVALID_INPUT);
		}
		expect(state.spawns).toEqual([]);
	});

	it.each([IPC_CHANNELS.SELF_HEALING_TRIGGER_FIX, IPC_CHANNELS.SELF_HEALING_RETRY_INCIDENT])(
		"%s starts the runner on a well-formed incident id",
		async (channel) => {
			expect(await call(channel, project, "0123456789ab")).toEqual({ success: true });
			expect(state.spawns[0].args.slice(-2)).toEqual(["--incident-id", "0123456789ab"]);
		},
	);

	it("lists incidents of a known mode only", async () => {
		expect(await call(IPC_CHANNELS.SELF_HEALING_GET_INCIDENTS, project, "--project")).toEqual(INVALID_INPUT);
		expect(await call(IPC_CHANNELS.SELF_HEALING_GET_INCIDENTS, project, 3)).toEqual(INVALID_INPUT);
		expect(state.spawns).toEqual([]);
		state.stdout = "[]";
		await call(IPC_CHANNELS.SELF_HEALING_GET_INCIDENTS, project, "cicd");
		await call(IPC_CHANNELS.SELF_HEALING_GET_INCIDENTS, project);
		expect(state.spawns.map((s) => s.args.slice(3))).toEqual([["incidents", "--mode", "cicd"], ["incidents"]]);
	});

	it.each([
		IPC_CHANNELS.SELF_HEALING_CICD_CONFIG,
		IPC_CHANNELS.SELF_HEALING_PRODUCTION_CONFIG,
		IPC_CHANNELS.SELF_HEALING_PROACTIVE_CONFIG,
	])("%s saves flat settings and refuses anything else", async (channel) => {
		const refused = [
			null,
			"enabled",
			[true],
			{ nested: { enabled: true } },
			{ constructor: true },
			{ "bad key": true },
			{ list: [1, 2] },
			{ text: "line\nbreak" },
			{ big: "x".repeat(2049) },
			{ ratio: Number.NaN },
			Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`k${i}`, true])),
		];
		for (const config of refused) {
			expect(await call(channel, project, config)).toEqual(INVALID_INPUT);
		}
		const saved = (await call(channel, project, {
			enabled: true,
			riskThreshold: 40,
			watchBranches: ["main"],
			severityThreshold: "high",
			note: null,
		})) as { success: boolean };
		expect(saved.success).toBe(true);
		const file = JSON.parse(readFileSync(path.join(project, ".workpilot", "self-healing", "config.json"), "utf-8"));
		expect(Object.values(file)).toEqual([
			{ enabled: true, riskThreshold: 40, watchBranches: ["main"], severityThreshold: "high", note: null },
		]);
	});

	it("keeps an incident id to 64 characters, and passes a well-formed one to the runner", async () => {
		expect(await call(IPC_CHANNELS.SELF_HEALING_DISMISS_INCIDENT, project, "a".repeat(65))).toEqual(INVALID_INPUT);
		expect(state.spawns).toEqual([]);
		await call(IPC_CHANNELS.SELF_HEALING_DISMISS_INCIDENT, project, "0123456789ab");
		expect(state.spawns.map((s) => s.args.slice(-3))).toEqual([["dismiss", "--incident-id", "0123456789ab"]]);
	});

	it("takes settings without a prototype", () => {
		const bare = Object.assign(Object.create(null), { enabled: true });
		expect(modeConfig(bare)).toEqual({ enabled: true });
	});
});
