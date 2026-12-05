/**
 * The scheduled automation rules of every project, for Settings › Planner.
 *
 * Each project keeps its own rules (`.workpilot/automations/`, or the server's
 * for a team project): this hook reads them all through the Automations IPC,
 * keeps the `schedule` ones, and saves or removes one in its own project, where
 * the main process (and the server) checks it again.
 */
import { useCallback, useEffect, useMemo, useState } from "react";
import type {
	AutomationRule,
	AutomationsState,
	IPCResult,
	Project,
	ScheduleTrigger,
} from "../../../../shared/types";
import { useAutomationsStore } from "../../../stores/automations-store";
import { useProjectStore } from "../../../stores/project-store";

/** Re-read so a chain's progress shows without a pass that created a card. */
export const SCHEDULES_REFRESH_MS = 30_000;

export interface ScheduleRow {
	project: Project;
	rule: AutomationRule & { trigger: ScheduleTrigger };
	state: AutomationsState;
}

export interface ProjectFailure {
	project: Project;
	error: string;
}

export function isScheduleRule(
	rule: AutomationRule,
): rule is AutomationRule & { trigger: ScheduleTrigger } {
	return rule.trigger.type === "schedule";
}

export function useSchedules() {
	const projects = useProjectStore((s) => s.projects);
	const passes = useAutomationsStore((s) => s.passes);
	const [states, setStates] = useState<Record<string, AutomationsState>>({});
	const [failures, setFailures] = useState<Record<string, string>>({});
	const [loaded, setLoaded] = useState(false);

	const keep = useCallback(
		(projectId: string, result: IPCResult<AutomationsState>): string | null => {
			if (result.success && result.data) {
				const data = result.data;
				setStates((current) => ({ ...current, [projectId]: data }));
				setFailures(({ [projectId]: _gone, ...rest }) => rest);
				return null;
			}
			const error = result.error ?? "";
			setFailures((current) => ({ ...current, [projectId]: error }));
			return error;
		},
		[],
	);

	const refresh = useCallback(async () => {
		await Promise.all(
			projects.map(async (project) =>
				keep(project.id, await window.electronAPI.automations.get(project.id)),
			),
		);
		setLoaded(true);
	}, [projects, keep]);

	// On open, after every pass the main process announces, and on a timer.
	useEffect(() => {
		void passes;
		void refresh();
	}, [passes, refresh]);
	useEffect(() => {
		const timer = setInterval(() => void refresh(), SCHEDULES_REFRESH_MS);
		return () => clearInterval(timer);
	}, [refresh]);

	const rows = useMemo(() => {
		const list: ScheduleRow[] = [];
		for (const project of projects) {
			const state = states[project.id];
			if (!state) continue;
			for (const rule of state.rules) {
				if (isScheduleRule(rule)) list.push({ project, rule, state });
			}
		}
		return list;
	}, [projects, states]);

	const failed = useMemo<ProjectFailure[]>(
		() =>
			projects
				.filter((project) => failures[project.id] !== undefined)
				.map((project) => ({ project, error: failures[project.id] })),
		[projects, failures],
	);

	/** Saves a rule in its project; resolves to the error, or null once saved. */
	const save = useCallback(
		async (projectId: string, input: Record<string, unknown>) =>
			keep(projectId, await window.electronAPI.automations.save(projectId, input)),
		[keep],
	);

	const remove = useCallback(
		async (projectId: string, ruleId: string) =>
			keep(projectId, await window.electronAPI.automations.remove(projectId, ruleId)),
		[keep],
	);

	return { projects, rows, failed, loaded, refresh, save, remove };
}
