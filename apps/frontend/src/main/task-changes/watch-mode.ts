/**
 * Whether file-system events can be trusted for a worktree, or the list must
 * be polled. Events get lost on a WSL distribution seen from Windows
 * (`\\wsl$\…`, `\\wsl.localhost\…`), on a network share, and on a Windows
 * drive seen from WSL (`/mnt/c/…`, 9P): no inotify or ReadDirectoryChanges
 * notification reaches the watcher there, and a live view would freeze.
 */
import { isWindows } from "../platform";
import { detectWsl, readAutomountRoot } from "../platform/wsl";

export interface WatchModeProbe {
	windows: boolean;
	wsl: boolean;
	automountRoot: string;
}

export function currentWatchModeProbe(): WatchModeProbe {
	const wsl = detectWsl();
	return {
		windows: isWindows(),
		wsl,
		automountRoot: wsl ? readAutomountRoot() : "/mnt/",
	};
}

/** True when the folder must be polled instead of watched. */
export function needsPolling(folder: string, probe: WatchModeProbe): boolean {
	if (probe.windows) {
		// UNC: a share, or a WSL distribution through \\wsl$ / \\wsl.localhost.
		return /^[\\/]{2}/.test(folder);
	}
	if (probe.wsl) {
		const root = probe.automountRoot.endsWith("/")
			? probe.automountRoot
			: `${probe.automountRoot}/`;
		const escaped = root.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		return new RegExp(`^${escaped}[a-zA-Z](/|$)`).test(folder);
	}
	return false;
}
