import type { ChildProcess } from "node:child_process";

/**
 * Ask a child process to stop, whatever state it is in.
 *
 * `ChildProcess.kill()` throws when the process never started (Windows answers
 * EINVAL for a spawn that failed): a cancel must not fail for a run that is
 * already over.
 */
export function stopChild(child: ChildProcess): void {
	try {
		child.kill();
	} catch {
		// Nothing left to stop.
	}
}
