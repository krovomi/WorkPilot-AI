/**
 * Swarm Mode — the setting that lets a task's build run its subtasks in
 * parallel waves (`apps/backend/agents/swarm/build_phase.py`).
 */

/**
 * The person's swarm setting (Settings, Swarm Mode), saved with the app's
 * settings. When it is on, a task's build runs the subtasks its plan lets
 * run side by side in parallel, each in its own worktree, and merges them
 * wave after wave (`apps/backend/agents/swarm/build_phase.py`).
 */
export interface SwarmSettings {
	enabled: boolean;
	maxParallelAgents: number;
	failFast: boolean;
	maxRetriesPerSubtask: number;
}

export const DEFAULT_SWARM_SETTINGS: SwarmSettings = {
	enabled: false,
	maxParallelAgents: 4,
	failFast: false,
	maxRetriesPerSubtask: 2,
};
