/**
 * Automations IPC: list, save, delete and run a project's rules. The renderer
 * names a project by id and sends a rule as data; the main process resolves
 * the project and checks every field of the rule (`automations/rules.ts`).
 * A server project's rules are the server's: each handler sends them there by
 * project id (`server-automations.ts`), and the server checks them again.
 */

import type { BrowserWindow } from "electron";
import { ipcMain } from "electron";
import { IPC_CHANNELS } from "../../shared/constants";
import type {
	AutomationChainProgress,
	AutomationsState,
	IPCResult,
	Project,
	SchedulerStatus,
} from "../../shared/types";
import { schedulerAutoStart } from "../../shared/utils/scheduler-settings";
import type { AgentManager } from "../agent";
import { isRuleId, MAX_RULES, parseRule } from "../automations/rules";
import { chainStepState, findCard } from "../automations/chain-state";
import { AutomationScheduler, liveDeps } from "../automations/scheduler";
import { nextScheduleSlot } from "../automations/sources";
import { forgetRule, readLedger, readRules, writeLedger, writeRules } from "../automations/store";
import { projectStore } from "../project-store";
import {
	deleteServerAutomation,
	getServerAutomations,
	runServerAutomations,
	saveServerAutomation,
} from "../server-automations";
import { getServerProject } from "../server-projects";
import { readSettingsFile } from "../settings-utils";

function projectFor(projectId: unknown): Project | string {
	if (typeof projectId !== "string") return "Unknown project";
	const project = projectStore.getProject(projectId);
	if (!project) return "Unknown project";
	if (!project.autoBuildPath) return "Initialize WorkPilot in this project first";
	return project;
}

export function automationsState(project: Project, now: Date = new Date()): AutomationsState {
	const ledger = readLedger(project);
	const rules = readRules(project);
	const tasks = projectStore.getTasks(project.id);
	const chains: Record<string, AutomationChainProgress> = {};
	for (const [ruleId, chain] of Object.entries(ledger.chains)) {
		chains[ruleId] = {
			at: chain.at,
			steps: chain.specIds.map((specId, index) => ({
				specId,
				title: chain.titles[index] ?? specId,
				state: chainStepState(findCard(tasks, specId)),
			})),
		};
	}
	const nextRuns: Record<string, string> = {};
	for (const rule of rules) {
		if (!rule.enabled || rule.trigger.type !== "schedule") continue;
		const next = nextScheduleSlot(rule.trigger, now);
		if (next) nextRuns[rule.id] = next.toISOString();
	}
	return {
		rules,
		statuses: ledger.statuses,
		activity: [...ledger.activity].reverse(),
		chains,
		nextRuns,
	};
}

export function registerAutomationsHandlers(
	agentManager: AgentManager,
	getMainWindow: () => BrowserWindow | null,
	createScheduler: () => AutomationScheduler = () =>
		new AutomationScheduler(liveDeps(agentManager, getMainWindow), getMainWindow),
): void {
	const active = createScheduler();
	// Settings › Planner: off means nothing runs until the person starts it.
	if (schedulerAutoStart(readSettingsFile()?.schedulerAutoStart)) active.start();

	const status = (): IPCResult<SchedulerStatus> => ({ success: true, data: active.status() });
	ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_SCHEDULER_STATUS, async () => status());
	ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_SCHEDULER_START, async () => {
		active.start();
		return status();
	});
	ipcMain.handle(IPC_CHANNELS.AUTOMATIONS_SCHEDULER_STOP, async () => {
		active.stop();
		return status();
	});

	ipcMain.handle(
		IPC_CHANNELS.AUTOMATIONS_GET,
		async (_, projectId: unknown): Promise<IPCResult<AutomationsState>> => {
			// A server project's rules are the team's, on the server.
			const server = getServerProject(projectId);
			if (server) return getServerAutomations(server);
			const project = projectFor(projectId);
			if (typeof project === "string") return { success: false, error: project };
			return { success: true, data: automationsState(project) };
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.AUTOMATIONS_SAVE,
		async (_, projectId: unknown, raw: unknown): Promise<IPCResult<AutomationsState>> => {
			const server = getServerProject(projectId);
			if (server) return saveServerAutomation(server, raw);
			const project = projectFor(projectId);
			if (typeof project === "string") return { success: false, error: project };
			const rules = readRules(project);
			const id = (raw as { id?: unknown } | null)?.id;
			let existing: (typeof rules)[number] | undefined;
			if (id !== undefined) {
				existing = isRuleId(id) ? rules.find((rule) => rule.id === id) : undefined;
				if (!existing) return { success: false, error: "Unknown rule" };
			} else if (rules.length >= MAX_RULES) {
				return { success: false, error: `A project has at most ${MAX_RULES} rules` };
			}
			const rule = parseRule(raw, existing);
			if (typeof rule === "string") return { success: false, error: rule };
			writeRules(
				project,
				existing ? rules.map((r) => (r.id === rule.id ? rule : r)) : [...rules, rule],
			);
			return { success: true, data: automationsState(project) };
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.AUTOMATIONS_DELETE,
		async (_, projectId: unknown, ruleId: unknown): Promise<IPCResult<AutomationsState>> => {
			const server = getServerProject(projectId);
			if (server) return deleteServerAutomation(server, ruleId);
			const project = projectFor(projectId);
			if (typeof project === "string") return { success: false, error: project };
			const rules = readRules(project);
			if (!isRuleId(ruleId) || !rules.some((rule) => rule.id === ruleId)) {
				return { success: false, error: "Unknown rule" };
			}
			writeRules(
				project,
				rules.filter((rule) => rule.id !== ruleId),
			);
			const ledger = readLedger(project);
			forgetRule(ledger, ruleId);
			writeLedger(project, ledger);
			return { success: true, data: automationsState(project) };
		},
	);

	ipcMain.handle(
		IPC_CHANNELS.AUTOMATIONS_RUN,
		async (_, projectId: unknown): Promise<IPCResult<AutomationsState>> => {
			// The server's pass, joined with its own; nothing runs on this computer.
			const server = getServerProject(projectId);
			if (server) return runServerAutomations(server);
			const project = projectFor(projectId);
			if (typeof project === "string") return { success: false, error: project };
			await active.run(project);
			return { success: true, data: automationsState(project) };
		},
	);
}
