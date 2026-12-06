/**
 * Mock implementation for task operations
 */

import type { TaskRecoveryOptions } from "../../../shared/types";
import { mockTasks } from "./mock-data";

export const taskMock = {
	getTasks: async (projectId: string) => ({
		success: true,
		data: mockTasks.filter((t) => t.projectId === projectId),
	}),

	createTask: async (
		projectId: string,
		title: string,
		description: string,
	) => ({
		success: true,
		data: {
			id: `task-${Date.now()}`,
			projectId,
			specId: `00${mockTasks.length + 1}-new-task`,
			title,
			description,
			status: "backlog" as const,
			subtasks: [],
			logs: [],
			createdAt: new Date(),
			updatedAt: new Date(),
		},
	}),

	deleteTask: async () => ({ success: true }),

	listTaskSnapshots: async () => ({ success: true as const, data: [] }),
	restoreTaskSnapshot: async () => ({
		success: false as const,
		error: "Snapshots are not available in browser mode",
	}),
	getTaskGoal: async () => ({ success: true as const, data: { goal: null } }),
	getAppliedLessons: async () => ({ success: true as const, data: { lessons: [], disabled: [] } }),
	setLessonDisabled: async () => ({ success: true as const, data: { lessons: [], disabled: [] } }),
	setTaskGoal: async () => ({ success: true as const, data: { goal: null } }),

	updateTask: async (
		_taskId: string,
		updates: { title?: string; description?: string },
	) => ({
		success: true,
		data: {
			id: _taskId,
			projectId: "mock-project-1",
			specId: "001-updated",
			title: updates.title || "Updated Task",
			description: updates.description || "Updated description",
			status: "backlog" as const,
			subtasks: [],
			logs: [],
			createdAt: new Date(),
			updatedAt: new Date(),
		},
	}),

	startTask: () => {
		console.warn("[Browser Mock] startTask called");
	},

	stopTask: () => {
		console.warn("[Browser Mock] stopTask called");
	},

	stopAllAgents: async () => ({
		success: true,
		data: { pausedTasks: [], stoppedProcesses: 0, failedTasks: [] },
	}),

	stopAgentsAfterStep: async () => ({
		success: true,
		data: { stoppingTasks: [], failedTasks: [] },
	}),

	submitReview: async () => ({ success: true }),

	// Task archive operations
	archiveTasks: async () => ({ success: true, data: true }),

	// Task status operations
	updateTaskStatus: async (
		_taskId: string,
		_status: string,
		_options?: { forceCleanup?: boolean },
	) => ({ success: true }),

	recoverStuckTask: async (taskId: string, options?: TaskRecoveryOptions) => ({
		success: true,
		data: {
			taskId,
			recovered: true,
			newStatus: options?.targetStatus || "backlog",
			message: "[Browser Mock] Task recovered successfully",
		},
	}),

	checkTaskRunning: async () => ({ success: true, data: false }),

	resumePausedTask: async () => ({ success: true }),

	// Image operations
	loadImageThumbnail: async (
		_projectPath: string,
		_specId: string,
		_imagePath: string,
	) => ({
		success: false,
		error: "Image loading not available in browser mode",
	}),

	// Task logs operations
	getTaskLogs: async () => ({
		success: true,
		data: null,
	}),

	watchTaskLogs: async () => ({ success: true }),

	watchTaskChanges: async (taskId: string) => ({
		success: true,
		data: {
			taskId,
			exists: false,
			files: [],
			additions: 0,
			deletions: 0,
			baseBranch: null,
			lastChangedPath: null,
			updatedAt: new Date(0).toISOString(),
			source: "worktree" as const,
		},
	}),
	unwatchTaskChanges: async () => ({ success: true }),
	onTaskChangesUpdated: () => () => {
		/* noop */
	},
	unwatchTaskLogs: async () => ({ success: true }),

	// Event Listeners (no-op in browser)
	onTaskProgress: () => () => {
		/* noop */
	},
	onTaskError: () => () => {
		/* noop */
	},
	onTaskLog: () => () => {
		/* noop */
	},
	onTaskStatusChange: () => () => {
		/* noop */
	},
	onTaskUpdated: () => () => {
		/* noop */
	},
	onTaskSplit: () => () => {
		/* noop */
	},
	onTaskExecutionProgress: () => () => {
		/* noop */
	},
	onTaskLogsChanged: () => () => {
		/* noop */
	},
	onMergeProgress: () => () => {
		/* noop */
	},
	runVisualProof: async () => ({
		success: true as const,
		data: {
			id: "mock",
			status: "skipped" as const,
			taskId: "mock",
			specId: "mock",
			prUrl: "",
			screenshots: [],
			startedAt: new Date().toISOString(),
			completedAt: new Date().toISOString(),
		},
	}),
	getVisualProofStatus: async () => ({
		success: true as const,
		data: { running: false },
	}),
	onVisualProofRunning: () => () => {
		/* noop */
	},
	startPrFollowup: async () => ({
		success: true as const,
		data: { running: false },
	}),
	stopPrFollowup: async () => ({
		success: true as const,
		data: { running: false },
	}),
	getPrFollowupStatus: async () => ({
		success: true as const,
		data: { running: false },
	}),
	onPrFollowupEvent: () => () => {
		/* noop */
	},
	listMcpAppViews: async () => ({ success: true as const, data: [] }),
	openMcpAppView: async () => ({
		success: false as const,
		error: "MCP App views are not available in the browser preview",
	}),
	closeMcpAppView: async () => ({ success: true as const }),
	onMcpAppView: () => () => {
		/* noop */
	},
	startBestOfN: async () => ({
		success: false as const,
		error: "Best-of-N is not available in the browser preview",
	}),
	getBestOfNStatus: async () => ({
		success: true as const,
		data: { state: null, running: [] },
	}),
	rankBestOfN: async () => ({
		success: true as const,
		data: { state: null, running: [] },
	}),
	adoptBestOfN: async () => ({
		success: true as const,
		data: { state: null, running: [] },
	}),
	discardBestOfN: async () => ({
		success: true as const,
		data: { state: null, running: [] },
	}),
	arbitrateBestOfN: async () => ({
		success: false as const,
		error: "Best-of-N is not available in the browser preview",
	}),
	challengeBestOfN: async () => ({
		success: false as const,
		error: "Best-of-N is not available in the browser preview",
	}),
	getBestOfNArbiterMetrics: async () => ({ success: true as const, data: [] }),
	onBestOfNEvent: () => () => {
		/* noop */
	},
	// Execution waves (#358): the planner reads worktrees, only in Electron.
	planExecutionWaves: async () => ({
		success: false as const,
		error: "Execution waves are not available in the browser preview",
	}),
	loadExecutionWaveRun: async () => ({ success: true as const, data: { run: null, ignored: false } }),
	saveExecutionWaveRun: async () => ({ success: true as const }),
	clearExecutionWaveRun: async () => ({ success: true as const }),
	loadExecutionWaveHistory: async () => ({
		success: true as const,
		data: { records: [], ignored: false },
	}),
};
