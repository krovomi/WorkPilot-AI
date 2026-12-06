/**
 * Task handlers module
 *
 * This module organizes all task-related IPC handlers into logical groups:
 * - CRUD operations (create, read, update, delete)
 * - Execution management (start, stop, review, status, recovery)
 * - Worktree operations (status, diff, merge, discard, list)
 * - Logs management (get, watch, unwatch)
 */

import type { BrowserWindow } from "electron";
import type { AgentManager } from "../../agent";
import type { PythonEnvManager } from "../../python-env-manager";
import { registerTaskArchiveHandlers } from "./archive-handlers";
import { registerBestOfNHandlers } from "./best-of-n-handlers";
import { registerWorktreePurgeHandlers } from "../../worktree-purge/handlers";
import { startSplitMergeWatch } from "./split-merge-watch";
import { registerStackHandlers } from "./stack-handlers";
import { registerTaskContextHandlers } from "./context-handlers";
import { registerTaskCRUDHandlers } from "./crud-handlers";
import { registerTaskExecutionHandlers } from "./execution-handlers";
import { registerAppliedLessonsHandlers } from "./applied-lessons-handlers";
import { registerGoalHandlers } from "./goal-handlers";
import { registerTaskLogsHandlers } from "./logs-handlers";
import { registerTaskChangesHandlers } from "./task-changes-handlers";
import { registerMcpAppHandlers } from "./mcp-app-handlers";
import { registerPrFollowupHandlers } from "./pr-followup-handlers";
import { registerInterruptedTaskHandlers } from "./interrupted-prompt";
import { registerReadinessHandlers } from "./readiness-handlers";
import { registerSnapshotHandlers } from "./snapshot-handlers";
import { registerStopAllHandlers } from "./stop-all-handlers";
import { registerWorktreeHandlers } from "./worktree-handlers";

/**
 * Register all task-related IPC handlers
 */
export function registerTaskHandlers(
	agentManager: AgentManager,
	pythonEnvManager: PythonEnvManager,
	getMainWindow: () => BrowserWindow | null,
): void {
	// Register CRUD handlers (create, read, update, delete)
	registerTaskCRUDHandlers(agentManager);

	// Register execution handlers (start, stop, review, status management, recovery)
	registerTaskExecutionHandlers(agentManager, getMainWindow);

	// "Stop all agents": the kill switch
	registerStopAllHandlers(agentManager);

	// The launch dialog of the builds the last exit interrupted
	registerInterruptedTaskHandlers(agentManager);

	// Register context-window handlers (manual compact/clear, live policy edit)
	registerTaskContextHandlers(agentManager);

	// The pre-analysis of a card about to start (machine checks, AI review of a short card)
	registerReadinessHandlers();

	// Register goal handlers (goal mode: the command that says "done")
	registerGoalHandlers();
	registerAppliedLessonsHandlers();

	// Snapshots of a task's worktree, taken before each agent session
	registerSnapshotHandlers(agentManager);

	// Register worktree handlers (status, diff, merge, discard, list)
	registerWorktreeHandlers(pythonEnvManager, getMainWindow);

	// Register logs handlers (get, watch, unwatch)
	registerTaskLogsHandlers(getMainWindow);

	// Live « Changements »: the future PR's files while the agent writes
	registerTaskChangesHandlers(getMainWindow);

	// Register archive handlers (archive, unarchive)
	registerTaskArchiveHandlers();

	// Register PR follow-through handlers (drive the task's PR to merge)
	registerPrFollowupHandlers(getMainWindow);

	// Register MCP App view handlers (list, open, close)
	registerMcpAppHandlers();
	// Register best-of-N handlers (build the task N ways, the person picks one)
	registerBestOfNHandlers(agentManager, getMainWindow);
	// Register stacked-task handlers (start from a blocker's branch, F6)
	registerStackHandlers(agentManager);
	// Follow the PRs of split parts: a merge closes the part, the next ones move.
	startSplitMergeWatch(agentManager, getMainWindow);
	// « Purger », and merged PRs closing their card and freeing its worktree.
	registerWorktreePurgeHandlers(getMainWindow);
}

// Export shared utilities for use by other modules if needed
export { findTaskAndProject } from "./shared";
