/**
 * @vitest-environment node
 *
 * The session that keeps a task's « Changements » live: counted watches,
 * events debounced into one read, polling where events get lost, a push
 * only when the list moved, the file the agent touched last, and a task
 * whose worktree appears while someone looks.
 */
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type {
	TaskChangeEntry,
	TaskChangesSnapshot,
} from "../../../shared/types/task-changes";
import {
	type ChangesFeed,
	type ChangesRead,
	type ChangesSource,
	TaskChangesService,
} from "../task-changes-service";
import { isUnwatchedPath } from "../chokidar-watcher";

const ROOT = path.resolve("/work/repo");
const entry = (p: string, additions = 1): TaskChangeEntry => ({
	path: p,
	status: "modified",
	additions,
	deletions: 0,
	uncommitted: true,
});

function makeWorld(options: { polling?: boolean; root?: string | null } = {}) {
	const world = {
		root: options.root === undefined ? ROOT : options.root,
		read: { files: [entry("a.cs")], baseBranch: "main" } as ChangesRead | null,
		reads: 0,
		failNext: null as string | null,
		onPath: null as ((p: string) => void) | null,
		watchers: 0,
		closed: 0,
	};
	const source: ChangesSource = {
		kind: "worktree",
		watchRoot: () => world.root,
		read: async () => {
			world.reads++;
			if (world.failNext) {
				const message = world.failNext;
				world.failNext = null;
				throw new Error(message);
			}
			return world.read;
		},
	};
	const service = new TaskChangesService({
		startWatcher: (_root, onPath) => {
			world.watchers++;
			world.onPath = onPath;
			return { close: () => void world.closed++ };
		},
		needsPolling: () => options.polling ?? false,
		now: () => new Date(Date.UTC(2026, 11, 6, 10, 0, world.reads)),
		debounceMs: 100,
		pollMs: 1000,
		heartbeatMs: 5000,
		maxSessions: 2,
	});
	const pushed: TaskChangesSnapshot[] = [];
	service.on("updated", (s: TaskChangesSnapshot) => pushed.push(s));
	return { world, source, service, pushed };
}

beforeEach(() => {
	vi.useFakeTimers();
});
afterEach(() => {
	vi.useRealTimers();
});

describe("TaskChangesService", () => {
	it("answers a first read and pushes it", async () => {
		const { service, source, pushed } = makeWorld();
		const snapshot = await service.watch("t1", source);
		expect(snapshot).toMatchObject({
			taskId: "t1",
			exists: true,
			additions: 1,
			deletions: 0,
			baseBranch: "main",
			lastChangedPath: null,
			source: "worktree",
		});
		expect(pushed).toHaveLength(1);
		expect(service.current("t1")).toBe(snapshot);
	});

	it("debounces a burst of events into one read and follows the file written", async () => {
		const { world, service, source, pushed } = makeWorld();
		await service.watch("t1", source);
		world.read = { files: [entry("a.cs"), entry("tests/B.cs", 4)], baseBranch: "main" };
		world.onPath?.(path.join(ROOT, "tests", "B.cs"));
		world.onPath?.(path.join(ROOT, "tests", "B.cs"));
		world.onPath?.(path.join(ROOT, "..", "outside.cs"));
		world.onPath?.(path.join(ROOT, "tests", "B.cs"));
		expect(world.reads).toBe(1);
		await vi.advanceTimersByTimeAsync(150);
		expect(world.reads).toBe(2);
		expect(pushed.at(-1)?.lastChangedPath).toBe("tests/B.cs");
		expect(pushed.at(-1)?.additions).toBe(5);
	});

	it("pushes nothing when a read finds the same list, and keeps the last file followed", async () => {
		const { world, service, source, pushed } = makeWorld();
		await service.watch("t1", source);
		world.read = { files: [entry("a.cs", 2)], baseBranch: "main" };
		await vi.advanceTimersByTimeAsync(5000);
		expect(pushed.at(-1)?.lastChangedPath).toBe("a.cs");
		const count = pushed.length;
		await vi.advanceTimersByTimeAsync(5000);
		expect(world.reads).toBe(3);
		expect(pushed).toHaveLength(count);
		expect(service.current("t1")?.lastChangedPath).toBe("a.cs");
	});

	it("names the first moved file when the event's file did not move", async () => {
		const { world, service, source, pushed } = makeWorld();
		await service.watch("t1", source);
		world.read = { files: [entry("a.cs"), entry("z.cs")], baseBranch: "main" };
		world.onPath?.(path.join(ROOT, "README.md"));
		await vi.advanceTimersByTimeAsync(150);
		expect(pushed.at(-1)?.lastChangedPath).toBe("z.cs");
	});

	it("polls where events get lost", async () => {
		const { world, service, source } = makeWorld({ polling: true });
		await service.watch("t1", source);
		expect(world.watchers).toBe(0);
		await vi.advanceTimersByTimeAsync(3000);
		expect(world.reads).toBe(4);
	});

	it("falls back to polling when the watcher cannot start", async () => {
		const { world, source } = makeWorld();
		const service = new TaskChangesService({
			startWatcher: () => {
				throw new Error("EMFILE");
			},
			needsPolling: () => false,
			pollMs: 1000,
		});
		await service.watch("t1", source);
		await vi.advanceTimersByTimeAsync(2000);
		expect(world.reads).toBe(3);
		service.closeAll();
	});

	it("waits for the worktree, then watches it once it appears", async () => {
		const { world, service, source, pushed } = makeWorld({ root: null });
		world.read = null;
		const first = await service.watch("t1", source);
		expect(first.exists).toBe(false);
		expect(world.watchers).toBe(0);
		world.root = ROOT;
		world.read = { files: [entry("a.cs")], baseBranch: "main" };
		await vi.advanceTimersByTimeAsync(1000);
		expect(world.watchers).toBe(1);
		expect(pushed.at(-1)?.exists).toBe(true);
	});

	it("reports a failed read as an error, then recovers", async () => {
		const { world, service, source, pushed } = makeWorld();
		world.failNext = "fatal: bad revision";
		const snapshot = await service.watch("t1", source);
		expect(snapshot).toMatchObject({ exists: true, error: "fatal: bad revision", files: [] });
		await vi.advanceTimersByTimeAsync(5000);
		expect(pushed.at(-1)?.error).toBeUndefined();
		expect(pushed.at(-1)?.files).toHaveLength(1);
	});

	it("never overlaps two reads, and reads once more after a change during one", async () => {
		const { world, source } = makeWorld();
		let release: (() => void) | null = null;
		let inFlight = 0;
		let maxInFlight = 0;
		const slow: ChangesSource = {
			...source,
			read: async () => {
				inFlight++;
				maxInFlight = Math.max(maxInFlight, inFlight);
				world.reads++;
				if (world.reads === 2) await new Promise<void>((r) => { release = r; });
				inFlight--;
				return world.read;
			},
		};
		const service = new TaskChangesService({
			startWatcher: (_root, onPath) => {
				world.onPath = onPath;
				return { close: () => undefined };
			},
			needsPolling: () => false,
			debounceMs: 10,
			heartbeatMs: 60_000,
		});
		await service.watch("t1", slow);
		world.onPath?.(path.join(ROOT, "a.cs"));
		await vi.advanceTimersByTimeAsync(20);
		world.onPath?.(path.join(ROOT, "a.cs"));
		await vi.advanceTimersByTimeAsync(20);
		world.onPath?.(path.join(ROOT, "a.cs"));
		await vi.advanceTimersByTimeAsync(20);
		expect(world.reads).toBe(2);
		(release as (() => void) | null)?.();
		await vi.advanceTimersByTimeAsync(20);
		expect(world.reads).toBe(3);
		expect(maxInFlight).toBe(1);
		service.closeAll();
	});

	it("counts watchers and stops with the last one", async () => {
		const { world, service, source } = makeWorld();
		await service.watch("t1", source);
		await service.watch("t1", source);
		expect(world.watchers).toBe(1);
		service.unwatch("t1");
		expect(service.watchedTaskIds()).toEqual(["t1"]);
		service.unwatch("t1");
		service.unwatch("t1");
		expect(service.watchedTaskIds()).toEqual([]);
		await vi.advanceTimersByTimeAsync(0);
		expect(world.closed).toBe(1);
		const reads = world.reads;
		await vi.advanceTimersByTimeAsync(20_000);
		expect(world.reads).toBe(reads);
	});

	it("closes the oldest session past the limit", async () => {
		const { service, source } = makeWorld();
		await service.watch("t1", source);
		await service.watch("t2", source);
		await service.watch("t3", source);
		expect(service.watchedTaskIds()).toEqual(["t2", "t3"]);
		service.closeAll();
		expect(service.watchedTaskIds()).toEqual([]);
	});

	it("ignores events after close", async () => {
		const { world, service, source } = makeWorld();
		await service.watch("t1", source);
		const onPath = world.onPath;
		service.unwatch("t1");
		onPath?.(path.join(ROOT, "a.cs"));
		await vi.advanceTimersByTimeAsync(500);
		expect(world.reads).toBe(1);
	});
});

describe("a source that pushes its reads (a server card)", () => {
	function pushing() {
		const made = makeWorld({ root: null });
		let feed: ChangesFeed | null = null;
		let stopped = 0;
		const source: ChangesSource = {
			...made.source,
			kind: "server",
			pollMs: 1000,
			livePollMs: 20_000,
			subscribe: (f) => {
				feed = f;
				return () => {
					stopped++;
				};
			},
		};
		return { ...made, source, feed: () => feed as unknown as ChangesFeed, stopped: () => stopped };
	}

	it("applies a pushed read without asking the source", async () => {
		const { world, service, source, pushed, feed } = pushing();
		await service.watch("srv", source);
		expect(world.reads).toBe(1);
		feed().push({ files: [entry("a.cs"), entry("b.cs")], baseBranch: "main" });
		await vi.advanceTimersByTimeAsync(0);
		expect(world.reads).toBe(1);
		expect(pushed.at(-1)?.files.map((f) => f.path)).toEqual(["a.cs", "b.cs"]);
		expect(pushed.at(-1)?.lastChangedPath).toBe("b.cs");
		feed().push(null);
		await vi.advanceTimersByTimeAsync(0);
		expect(pushed.at(-1)?.exists).toBe(false);
		feed().push();
		await vi.advanceTimersByTimeAsync(0);
		expect(world.reads).toBe(2);
	});

	it("polls slowly while the pushes flow, faster when they stop", async () => {
		const { world, service, source, feed } = pushing();
		await service.watch("srv", source);
		await vi.advanceTimersByTimeAsync(1000);
		expect(world.reads).toBe(2);
		feed().live(true);
		feed().live(true);
		await vi.advanceTimersByTimeAsync(5000);
		expect(world.reads).toBe(2);
		await vi.advanceTimersByTimeAsync(15_000);
		expect(world.reads).toBe(3);
		feed().live(false);
		await vi.advanceTimersByTimeAsync(1000);
		expect(world.reads).toBe(4);
	});

	it("stops following with the last watcher, and ignores a late push", async () => {
		const { world, service, source, feed, stopped } = pushing();
		await service.watch("srv", source);
		const late = feed();
		service.unwatch("srv");
		expect(stopped()).toBe(1);
		late.push({ files: [], baseBranch: null });
		late.live(true);
		await vi.advanceTimersByTimeAsync(30_000);
		expect(world.reads).toBe(1);
	});
});

describe("isUnwatchedPath", () => {
	it("skips dependency, build and tool folders at any depth, nothing else", () => {
		const root = "/work/repo";
		expect(isUnwatchedPath(root, "/work/repo/node_modules/x/index.js")).toBe(true);
		expect(isUnwatchedPath(root, "/work/repo/src/Api/bin/Debug/a.dll")).toBe(true);
		expect(isUnwatchedPath(root, "/work/repo/.git")).toBe(true);
		expect(isUnwatchedPath(root, "C:\\r\\target\\x", )).toBe(false);
		expect(isUnwatchedPath("C:\\r", "C:\\r\\target\\x")).toBe(true);
		expect(isUnwatchedPath(root, "/work/repo/src/binder.ts")).toBe(false);
		expect(isUnwatchedPath(root, "/work/repo")).toBe(false);
		expect(isUnwatchedPath(root, "/elsewhere/node_modules")).toBe(false);
	});
});
