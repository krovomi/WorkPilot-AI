/**
 * Keeps the « Changements » list of a task live while someone looks at it.
 *
 * One session per task, counted: the panel asks to watch when it opens and
 * lets go when it closes. A session reads the changes, then reads again
 * when the worktree moves:
 *  - on a local disk, on file-system events (debounced), plus a slow
 *    heartbeat that catches what events do not show (a commit only moves
 *    `.git`, which is not watched);
 *  - on a share or across WSL, where events get lost, and for a task with
 *    no worktree yet, by polling;
 *  - for a server card, on the reads the server pushes (`subscribe`), with
 *    a slow safety poll while its stream is up and a faster one otherwise.
 * A read is pushed (`updated`) only when the list changed, with the file the
 * agent touched last so the panel can follow it. Reads never overlap: a
 * change during a read schedules exactly one more.
 */
import { EventEmitter } from "node:events";
import path from "node:path";
import type {
	TaskChangeEntry,
	TaskChangesSnapshot,
} from "../../shared/types/task-changes";
import {
	changedPaths,
	changesFingerprint,
	normalizeChangePath,
} from "../../shared/utils/task-changes";

export interface ChangesRead {
	files: TaskChangeEntry[];
	truncated?: boolean;
	baseBranch: string | null;
}

/** What a source that pushes its reads (a server card) tells its session. */
export interface ChangesFeed {
	/** A new read (null: no workspace yet), or, without one, "read now". */
	push(read?: ChangesRead | null): void;
	/** Whether the pushes flow: the session polls slowly while they do. */
	live(on: boolean): void;
}

export interface ChangesSource {
	kind: TaskChangesSnapshot["source"];
	/** Folder whose events trigger a read; null to poll only. */
	watchRoot(): string | null;
	/** One read; null while the task has no worktree yet. */
	read(): Promise<ChangesRead | null>;
	/** Polling period of this source, when it is polled (a server is asked less often). */
	pollMs?: number;
	/** Polling period while the source's pushes flow (its safety read). */
	livePollMs?: number;
	/** Follow the source's pushes; returns the way to stop. */
	subscribe?(feed: ChangesFeed): () => void;
}

export interface WatcherHandle {
	close(): void | Promise<void>;
}

/** Starts watching `root`; `onPath` gets each changed absolute path. */
export type StartWatcher = (
	root: string,
	onPath: (absolutePath: string) => void,
) => WatcherHandle;

export interface TaskChangesServiceOptions {
	startWatcher: StartWatcher;
	needsPolling: (root: string) => boolean;
	now?: () => Date;
	/** Quiet time after an event before reading. */
	debounceMs?: number;
	/** Period of a polled session. */
	pollMs?: number;
	/** Period of the safety read of a watched session. */
	heartbeatMs?: number;
	/** Most sessions at once; the oldest is closed past it. */
	maxSessions?: number;
}

interface Session {
	taskId: string;
	source: ChangesSource;
	refs: number;
	root: string | null;
	watcher: WatcherHandle | null;
	timer: ReturnType<typeof setInterval> | null;
	debounce: ReturnType<typeof setTimeout> | null;
	reading: Promise<void> | null;
	again: boolean;
	candidate: string | null;
	last: TaskChangesSnapshot | null;
	closed: boolean;
	/** The source's pushes flow. */
	live: boolean;
	/** A read the source pushed, applied by the next read in turn. */
	pushed: ChangesRead | null | undefined;
	unsubscribe: (() => void) | null;
}

function fingerprint(snapshot: TaskChangesSnapshot): string {
	return [
		snapshot.exists ? 1 : 0,
		snapshot.error ?? "",
		snapshot.baseBranch ?? "",
		snapshot.truncated ? 1 : 0,
		changesFingerprint(snapshot.files),
	].join("\u0001");
}

export class TaskChangesService extends EventEmitter {
	private readonly sessions = new Map<string, Session>();
	private readonly options: Required<TaskChangesServiceOptions>;

	constructor(options: TaskChangesServiceOptions) {
		super();
		this.options = {
			now: () => new Date(),
			debounceMs: 700,
			pollMs: 2500,
			heartbeatMs: 10_000,
			maxSessions: 8,
			...options,
		};
	}

	/** Start (or join) the task's session; resolves with a fresh read. */
	async watch(
		taskId: string,
		source: ChangesSource,
	): Promise<TaskChangesSnapshot> {
		let session = this.sessions.get(taskId);
		if (session) {
			session.refs++;
		} else {
			session = {
				taskId,
				source,
				refs: 1,
				root: null,
				watcher: null,
				timer: null,
				debounce: null,
				reading: null,
				again: false,
				candidate: null,
				last: null,
				closed: false,
				live: false,
				pushed: undefined,
				unsubscribe: null,
			};
			this.sessions.set(taskId, session);
			this.evictOldest();
			this.arm(session);
			this.subscribe(session);
		}
		await this.refresh(session);
		return session.last ?? this.emptySnapshot(session);
	}

	/** Let go of the task's session; it stops when nobody watches it any more. */
	unwatch(taskId: string): void {
		const session = this.sessions.get(taskId);
		if (!session) return;
		session.refs--;
		if (session.refs <= 0) this.close(session);
	}

	/** The last read of a watched task, if any. */
	current(taskId: string): TaskChangesSnapshot | null {
		return this.sessions.get(taskId)?.last ?? null;
	}

	watchedTaskIds(): string[] {
		return [...this.sessions.keys()];
	}

	closeAll(): void {
		for (const session of [...this.sessions.values()]) this.close(session);
	}

	private evictOldest(): void {
		while (this.sessions.size > this.options.maxSessions) {
			const oldest = this.sessions.values().next().value;
			if (!oldest) return;
			this.close(oldest);
		}
	}

	private close(session: Session): void {
		session.closed = true;
		this.sessions.delete(session.taskId);
		this.stopWatching(session);
		const unsubscribe = session.unsubscribe;
		session.unsubscribe = null;
		unsubscribe?.();
		if (session.debounce) clearTimeout(session.debounce);
		session.debounce = null;
	}

	private stopWatching(session: Session): void {
		if (session.timer) clearInterval(session.timer);
		session.timer = null;
		if (session.watcher) {
			const watcher = session.watcher;
			session.watcher = null;
			Promise.resolve()
				.then(() => watcher.close())
				.catch(() => {
					// already gone: nothing left to release
				});
		}
	}

	/** Events where they work, polling otherwise. */
	private arm(session: Session): void {
		this.stopWatching(session);
		const root = session.source.watchRoot();
		session.root = root;
		let watched = false;
		if (root && !this.options.needsPolling(root)) {
			try {
				session.watcher = this.options.startWatcher(root, (absolute) =>
					this.onEvent(session, absolute),
				);
				watched = true;
			} catch {
				session.watcher = null;
			}
		}
		const livePoll = session.live ? session.source.livePollMs : undefined;
		const polled = livePoll ?? session.source.pollMs ?? this.options.pollMs;
		const period = watched ? this.options.heartbeatMs : polled;
		session.timer = setInterval(() => {
			void this.refresh(session);
		}, period);
	}

	/** A source that pushes its reads: each push is read in turn. */
	private subscribe(session: Session): void {
		if (!session.source.subscribe) return;
		session.unsubscribe = session.source.subscribe({
			push: (read) => {
				if (session.closed) return;
				if (read !== undefined) session.pushed = read;
				void this.refresh(session);
			},
			live: (on) => {
				if (session.closed || session.live === on) return;
				session.live = on;
				this.arm(session);
			},
		});
	}

	private onEvent(session: Session, absolute: string): void {
		if (session.closed || !session.root) return;
		const relative = normalizeChangePath(path.relative(session.root, absolute));
		if (relative && !relative.startsWith("../")) session.candidate = relative;
		if (session.debounce) clearTimeout(session.debounce);
		session.debounce = setTimeout(() => {
			session.debounce = null;
			void this.refresh(session);
		}, this.options.debounceMs);
	}

	private refresh(session: Session): Promise<void> {
		if (session.closed) return Promise.resolve();
		if (session.reading) {
			session.again = true;
			return session.reading;
		}
		session.reading = (async () => {
			do {
				session.again = false;
				await this.readOnce(session);
			} while (session.again && !session.closed);
		})().finally(() => {
			session.reading = null;
		});
		return session.reading;
	}

	private emptySnapshot(session: Session): TaskChangesSnapshot {
		return {
			taskId: session.taskId,
			exists: false,
			files: [],
			additions: 0,
			deletions: 0,
			baseBranch: null,
			lastChangedPath: null,
			updatedAt: this.options.now().toISOString(),
			source: session.source.kind,
		};
	}

	private async readOnce(session: Session): Promise<void> {
		let next: TaskChangesSnapshot;
		try {
			const pushed = session.pushed;
			session.pushed = undefined;
			const read =
				pushed === undefined ? await session.source.read() : pushed;
			if (read === null) {
				next = this.emptySnapshot(session);
			} else {
				next = {
					...this.emptySnapshot(session),
					exists: true,
					files: read.files,
					additions: read.files.reduce((sum, f) => sum + f.additions, 0),
					deletions: read.files.reduce((sum, f) => sum + f.deletions, 0),
					baseBranch: read.baseBranch,
				};
				if (read.truncated) next.truncated = true;
			}
		} catch (error) {
			next = {
				...this.emptySnapshot(session),
				exists: true,
				error: error instanceof Error ? error.message : String(error),
			};
		}
		if (session.closed) return;

		// The worktree appeared (the task started): watch it from now on.
		if (next.exists && session.root === null && session.source.watchRoot()) {
			this.arm(session);
		}

		const previous = session.last;
		next.lastChangedPath = this.lastChanged(session, previous, next);
		session.candidate = null;
		session.last = next;
		if (!previous || fingerprint(previous) !== fingerprint(next)) {
			this.emit("updated", next);
		}
	}

	private lastChanged(
		session: Session,
		previous: TaskChangesSnapshot | null,
		next: TaskChangesSnapshot,
	): string | null {
		const present = new Set(next.files.map((f) => f.path));
		if (!previous) return null;
		const moved = changedPaths(previous.files, next.files).filter((p) =>
			present.has(p),
		);
		if (session.candidate && moved.includes(session.candidate)) {
			return session.candidate;
		}
		if (moved.length > 0) return moved[0];
		return previous.lastChangedPath && present.has(previous.lastChangedPath)
			? previous.lastChangedPath
			: null;
	}
}
