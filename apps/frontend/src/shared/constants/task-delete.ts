/**
 * Why TASK_DELETE refused a task. The main process returns these as `error`;
 * the renderer turns them into the app's language (`describeDeleteError`).
 * Anything else it returns (a server's answer) is shown as it is.
 */
export const TASK_DELETE_ERRORS = {
	notFound: "Task or project not found",
	stillRunning: "The task did not stop, so it was not deleted.",
	/** Followed by the files and the system's reason. */
	filesPrefix: "Failed to delete some task files: ",
} as const;
