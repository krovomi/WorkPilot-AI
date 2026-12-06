/**
 * @vitest-environment node
 *
 * IPC of the costs view (cost-handlers.ts): the spend summary, the context
 * gauge, budgets and the dashboard read from every ledger of the project; a
 * budget is only written for a registered project and a task's limit only in
 * its own spec folders; a change on disk is announced to the windows.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const world = vi.hoisted(() => ({
	appPath: "/unused",
	sent: [] as [string, unknown][],
	projects: [] as { id: string; path: string }[],
	task: undefined as { specId: string } | undefined,
	specDirs: [] as string[],
}));

vi.mock("electron", () => ({
	app: { getAppPath: () => world.appPath },
	ipcMain: { handle: vi.fn() },
	BrowserWindow: {
		getAllWindows: () => [
			{ isDestroyed: () => true, webContents: { send: vi.fn() } },
			{
				isDestroyed: () => false,
				webContents: { send: (channel: string, value: unknown) => world.sent.push([channel, value]) },
			},
		],
	},
}));
vi.mock("../../app-logger", () => ({ logger: { error: vi.fn() } }));
vi.mock("../../project-store", () => ({
	projectStore: {
		getProjects: () => world.projects,
		getTasks: () => [{ status: "done" }, { status: "backlog" }],
	},
}));
vi.mock("../task/shared", () => ({
	findTaskAndProject: () => ({
		task: world.task,
		project: world.task ? world.projects[0] : undefined,
	}),
}));
vi.mock("../task/resume-task", () => ({
	getSpecPaths: () => ({}),
	allSpecDirs: () => world.specDirs,
}));

import { ipcMain } from "electron";
import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerCostHandlers } from "../cost-handlers";

type Handler = (event: unknown, ...args: unknown[]) => Promise<Record<string, unknown>>;

function handler(channel: string): Handler {
	const call = vi.mocked(ipcMain.handle).mock.calls.find(([name]) => name === channel);
	if (!call) throw new Error(`no handler for ${channel}`);
	return call[1] as Handler;
}

const DAY = 24 * 60 * 60 * 1000;
let dir: string;
let project: string;

function usage(daysAgo: number, cost: number, extra: Record<string, unknown> = {}) {
	return {
		provider: "claude",
		model: "opus",
		input_tokens: 100,
		output_tokens: 10,
		cost,
		timestamp: new Date(Date.now() - daysAgo * DAY).toISOString(),
		...extra,
	};
}

function ledger(rows: unknown[]): void {
	mkdirSync(path.join(project, ".workpilot"), { recursive: true });
	writeFileSync(
		path.join(project, ".workpilot", "cost_data.json"),
		JSON.stringify({ usages: rows }),
		"utf-8",
	);
}

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "cost-ipc-"));
	project = path.join(dir, "project");
	mkdirSync(project);
	world.appPath = path.join(dir, "app", "out", "main");
	world.sent = [];
	world.projects = [{ id: "p1", path: project }];
	world.task = undefined;
	world.specDirs = [];
	vi.spyOn(process, "cwd").mockReturnValue(path.join(dir, "cwd", "apps", "frontend"));
	vi.mocked(ipcMain.handle).mockClear();
	registerCostHandlers();
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(dir, { recursive: true, force: true });
});

describe("costs:getSummary", () => {
	it("sums the last 30 days, compares them with the 30 before and lists the configured providers", async () => {
		mkdirSync(path.join(dir, "cwd", "config"), { recursive: true });
		writeFileSync(path.join(dir, "cwd", "config", "configured_providers.json"), "{broken", "utf-8");
		mkdirSync(path.join(dir, "app", "config"), { recursive: true });
		writeFileSync(
			path.join(dir, "app", "config", "configured_providers.json"),
			JSON.stringify({ providers: [{ id: "claude" }, { name: "ollama" }, {}] }),
			"utf-8",
		);
		ledger([usage(1, 2), usage(3, 4, { provider: "openai", model: "gpt" }), usage(40, 3)]);

		const result = await handler(IPC_CHANNELS.COSTS_GET_SUMMARY)({}, project);

		expect(result.success).toBe(true);
		const summary = result.summary as Record<string, unknown>;
		expect(summary.total_cost).toBe(6);
		expect(summary.cost_by_provider).toEqual({ claude: 2, openai: 4, ollama: 0 });
		expect(summary.cost_by_model).toEqual({ "claude/opus": 2, "openai/gpt": 4 });
		expect(summary.total_tokens).toBe(220);
		expect(summary.period_days).toBe(3);
		expect(summary.daily_avg).toBe(2);
		expect(summary.trend_pct).toBe(100);
	});

	it("without any spend nor provider file the period stays 30 days and the trend 0", async () => {
		const result = await handler(IPC_CHANNELS.COSTS_GET_SUMMARY)({}, project);
		const summary = result.summary as Record<string, unknown>;
		expect(summary).toMatchObject({ total_cost: 0, period_days: 30, trend_pct: 0, cost_by_provider: {} });
	});

	it("a provider file without any id does not count", async () => {
		mkdirSync(path.join(dir, "cwd", "config"), { recursive: true });
		writeFileSync(path.join(dir, "cwd", "config", "configured_providers.json"), "{}", "utf-8");
		const result = await handler(IPC_CHANNELS.COSTS_GET_SUMMARY)({}, project);
		expect((result.summary as Record<string, unknown>).cost_by_provider).toEqual({});
	});

	it("answers the error instead of throwing", async () => {
		vi.spyOn(Date, "now").mockImplementation(() => {
			throw new Error("clock");
		});
		const result = await handler(IPC_CHANNELS.COSTS_GET_SUMMARY)({}, project);
		expect(result).toEqual({ success: false, error: "Error: clock" });
	});
});

describe("costs:getContextUsage", () => {
	it("is the provider's latest request, or nothing", async () => {
		ledger([
			usage(2, 1, { input_tokens: 50 }),
			usage(1, 1, { input_tokens: 70 }),
			usage(3, 1, { input_tokens: 90 }),
			usage(0, 1, { provider: "openai", input_tokens: 5 }),
		]);
		const get = handler(IPC_CHANNELS.COSTS_GET_CONTEXT_USAGE);
		const result = await get({}, project, "claude");
		expect(result.contextUsage).toMatchObject({ provider: "claude", model: "opus", contextTokens: 70, outputTokens: 10 });
		expect(await get({}, project, "gemini")).toEqual({ success: true, contextUsage: null });
	});

	it("answers the error instead of throwing", async () => {
		const notAPath = 7 as unknown as string;
		const result = await handler(IPC_CHANNELS.COSTS_GET_CONTEXT_USAGE)({}, notAPath, "claude");
		expect(result.success).toBe(false);
	});
});

describe("budgets and dashboard", () => {
	it("reads the budget and the dashboard of the project", async () => {
		const budget = await handler(IPC_CHANNELS.COSTS_GET_BUDGET)({}, project);
		expect(budget.success).toBe(true);
		const snapshot = await handler(IPC_CHANNELS.DASHBOARD_GET_SNAPSHOT)({}, project);
		expect(snapshot.success).toBe(true);
		world.projects = [];
		expect((await handler(IPC_CHANNELS.DASHBOARD_GET_SNAPSHOT)({}, project)).success).toBe(true);
	});

	it("answers the read errors instead of throwing", async () => {
		const notAPath = 7 as unknown as string;
		expect((await handler(IPC_CHANNELS.COSTS_GET_BUDGET)({}, notAPath)).success).toBe(false);
		expect((await handler(IPC_CHANNELS.DASHBOARD_GET_SNAPSHOT)({}, notAPath)).success).toBe(false);
	});

	it("writes a budget only for a registered project", async () => {
		const set = handler(IPC_CHANNELS.COSTS_SET_BUDGET);
		expect(await set({}, path.join(dir, "elsewhere"), {})).toEqual({ success: false, error: "Unknown project" });
		expect(await set({}, "", {})).toEqual({ success: false, error: "Unknown project" });
		mkdirSync(path.join(project, ".workpilot"), { recursive: true });
		const written = await set({}, project, { limits: { monthly: 10 } });
		expect(written.success).toBe(true);
		rmSync(path.join(project, ".workpilot"), { recursive: true });
		writeFileSync(path.join(project, ".workpilot"), "a file", "utf-8");
		expect((await set({}, project, {})).success).toBe(false);
	});

	it("writes a task's limit in its spec folders only", async () => {
		const set = handler(IPC_CHANNELS.COSTS_SET_TASK_BUDGET);
		expect(await set({}, 1, "t")).toEqual({ success: false, error: "Invalid task" });
		expect(await set({}, "p1", "t", 5)).toEqual({ success: false, error: "Task not found" });
		world.task = { specId: "001" };
		expect(await set({}, "p1", "t", 5)).toEqual({ success: false, error: "Task folder not found" });
		const spec = path.join(dir, "spec");
		mkdirSync(spec);
		world.specDirs = [spec];
		expect(await set({}, "p1", "t", 5)).toEqual({ success: true });
		world.specDirs = null as unknown as string[];
		expect((await set({}, "p1", "t", 5)).success).toBe(false);
	});
});

describe("watching the ledgers", () => {
	it("announces a cost change and a dashboard change to the open windows", async () => {
		mkdirSync(path.join(project, ".workpilot"), { recursive: true });
		await handler(IPC_CHANNELS.COSTS_GET_BUDGET)({}, project);
		await handler(IPC_CHANNELS.COSTS_GET_BUDGET)({}, project); // already watched
		const ledger = path.join(project, ".workpilot", "cost_data.json");
		writeFileSync(ledger, "{}", "utf-8");
		writeFileSync(ledger, '{"usages":[]}', "utf-8");
		// macOS (FSEvents) may not report a write made right after the watch
		// starts: write the ledger again every second until a change is announced.
		// Not on every poll: the handlers wait 400 ms of quiet before announcing.
		let polls = 0;
		await vi.waitFor(
			() => {
				const channels = world.sent.filter(([, value]) => value === project).map(([channel]) => channel);
				if (++polls % 10 === 0) writeFileSync(ledger, `{"usages":[],"poll":${polls}}`, "utf-8");
				expect(channels).toContain(IPC_CHANNELS.COSTS_DATA_UPDATED);
				expect(channels).toContain(IPC_CHANNELS.DASHBOARD_SNAPSHOT_UPDATED);
			},
			{ timeout: 10_000, interval: 100 },
		);
	});

	it("does not watch a project without its folder, and stops a watcher that fails", async () => {
		const fs = await import("node:fs");
		await handler(IPC_CHANNELS.COSTS_GET_BUDGET)({}, path.join(dir, "missing"));
		const other = path.join(dir, "other");
		mkdirSync(path.join(other, ".workpilot"), { recursive: true });
		const listeners: Record<string, () => void> = {};
		const close = vi.fn();
		let onChange: ((event: string, filename: string | null) => void) | undefined;
		const watch = vi.spyOn(fs.default, "watch").mockImplementation(((...args: unknown[]) => {
			onChange = args[2] as typeof onChange;
			return {
				on: (event: string, listener: () => void) => {
					listeners[event] = listener;
				},
				close,
			};
		}) as unknown as typeof fs.default.watch);
		await handler(IPC_CHANNELS.COSTS_GET_BUDGET)({}, other);
		onChange?.("rename", null); // a platform that does not name the file
		onChange?.("change", "cost-budget.json");
		await vi.waitFor(() => expect(world.sent).toContainEqual([IPC_CHANNELS.COSTS_DATA_UPDATED, other]), {
			timeout: 3000,
			interval: 100,
		});
		listeners.error?.();
		expect(close).toHaveBeenCalled();
		await handler(IPC_CHANNELS.COSTS_GET_BUDGET)({}, other); // watched again after the failure
		expect(watch).toHaveBeenCalledTimes(2);

		const third = path.join(dir, "third");
		mkdirSync(path.join(third, ".workpilot"), { recursive: true });
		watch.mockImplementation(() => {
			throw new Error("EMFILE");
		});
		expect((await handler(IPC_CHANNELS.COSTS_GET_BUDGET)({}, third)).success).toBe(true);
	});
});
