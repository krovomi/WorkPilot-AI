/**
 * Settings › Planner drives this computer's scheduler: it starts with the app
 * unless turned off, the page reads its state, starts and stops it; and a
 * project's automations tell each scheduled rule's next slot and where its
 * latest chain stands on the board.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";
import type { AutomationRule, Project } from "../../../shared/types";

const state = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	settings: {} as Record<string, unknown>,
	tasks: [] as unknown[],
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => unknown) => state.handlers.set(channel, fn),
	},
}));
vi.mock("../../settings-utils", () => ({ readSettingsFile: () => state.settings }));
vi.mock("../../project-store", () => ({
	projectStore: { getProject: () => undefined, getProjects: () => [], getTasks: () => state.tasks },
}));
vi.mock("../../server-projects", () => ({ getServerProject: () => undefined }));
vi.mock("../../server-automations", () => ({}));
vi.mock("../../automations/scheduler", () => ({ AutomationScheduler: class {}, liveDeps: () => ({}) }));

import { parseRule } from "../../automations/rules";
import { readLedger, writeLedger, writeRules } from "../../automations/store";
import { automationsState, registerAutomationsHandlers } from "../automations-handlers";

function fakeScheduler() {
	let running = false;
	return {
		start: vi.fn(() => {
			running = true;
		}),
		stop: vi.fn(() => {
			running = false;
		}),
		run: vi.fn(),
		status: () => ({ running, checkSeconds: 30 }),
	};
}

const call = (channel: string) => state.handlers.get(channel)?.({}) as Promise<unknown>;

beforeEach(() => {
	state.handlers.clear();
	state.settings = {};
	state.tasks = [];
});

describe("the planner's scheduler", () => {
	it("starts with the app, and the page stops and starts it", async () => {
		const scheduler = fakeScheduler();
		registerAutomationsHandlers({} as never, () => null, () => scheduler as never);
		expect(scheduler.start).toHaveBeenCalledTimes(1);
		expect(await call(IPC_CHANNELS.AUTOMATIONS_SCHEDULER_STATUS)).toEqual({
			success: true,
			data: { running: true, checkSeconds: 30 },
		});
		expect(await call(IPC_CHANNELS.AUTOMATIONS_SCHEDULER_STOP)).toMatchObject({ data: { running: false } });
		expect(await call(IPC_CHANNELS.AUTOMATIONS_SCHEDULER_START)).toMatchObject({ data: { running: true } });
	});

	it("waits for the page when « start with the app » is off", async () => {
		state.settings = { schedulerAutoStart: false };
		const scheduler = fakeScheduler();
		registerAutomationsHandlers({} as never, () => null, () => scheduler as never);
		expect(scheduler.start).not.toHaveBeenCalled();
		expect(await call(IPC_CHANNELS.AUTOMATIONS_SCHEDULER_STATUS)).toMatchObject({ data: { running: false } });
	});
});

describe("automationsState", () => {
	let root: string;
	let project: Project;
	beforeEach(() => {
		root = mkdtempSync(path.join(tmpdir(), "automations-state-"));
		project = { id: "p1", name: "p", path: root, autoBuildPath: ".workpilot" } as unknown as Project;
	});
	afterEach(() => rmSync(root, { recursive: true, force: true }));

	it("tells each enabled scheduled rule's next slot, and its chain's cards", () => {
		const rule = (raw: object) => parseRule(raw, undefined, new Date(2026, 9, 1)) as AutomationRule;
		const nightly = rule({
			name: "Nightly",
			trigger: { type: "schedule", cron: "0 22 * * *", title: "Scan", prompt: "Scan", chain: [{ title: "Fix", prompt: "Fix" }] },
		});
		const paused = rule({
			name: "Paused",
			enabled: false,
			trigger: { type: "schedule", time: "09:00", days: [1], title: "A", prompt: "B" },
		});
		const never = rule({ name: "Never", trigger: { type: "schedule", cron: "0 0 31 2 *", title: "A", prompt: "B" } });
		const issues = rule({ name: "Issues", trigger: { type: "issue_labeled", label: "wp" } });
		writeRules(project, [nightly, paused, never, issues]);
		const ledger = readLedger(project);
		ledger.chains[nightly.id] = { at: "2026-10-26T22:00:00.000Z", key: "k", specIds: ["001-scan", "002-fix"], titles: ["Scan"] };
		writeLedger(project, ledger);
		state.tasks = [{ id: "001-scan", specId: "001-scan", status: "done", metadata: {} }];

		const result = automationsState(project, new Date(2026, 9, 26, 10, 0));
		expect(result.nextRuns).toEqual({ [nightly.id]: new Date(2026, 9, 26, 22, 0).toISOString() });
		expect(result.chains).toEqual({
			[nightly.id]: {
				at: "2026-10-26T22:00:00.000Z",
				steps: [
					{ specId: "001-scan", title: "Scan", state: "done" },
					{ specId: "002-fix", title: "002-fix", state: "missing" },
				],
			},
		});
	});
});
