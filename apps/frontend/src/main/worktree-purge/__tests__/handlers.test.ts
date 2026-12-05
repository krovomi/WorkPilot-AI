// @vitest-environment node
/**
 * The « Purger » channels: a local project named by id, a bounded list of
 * spec ids checked again here, and the failures of listing or purging told
 * as such.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";

const world = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => Promise<unknown>>(),
	projects: new Map<string, { id: string; path?: string; remote?: boolean }>(),
	tasks: [{ specId: "001-a" }],
	list: vi.fn(),
	purge: vi.fn(),
	invalidated: [] as string[],
}));

vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, handler: (...args: unknown[]) => Promise<unknown>) => world.handlers.set(channel, handler) },
}));
vi.mock("../merged-watch", () => ({ startMergedWatch: () => undefined }));
vi.mock("../../kanban-auto-archive", () => ({ startAutoArchive: () => undefined }));
vi.mock("../../project-store", () => ({
	projectStore: {
		getProject: (id: string) => world.projects.get(id),
		getTasks: () => world.tasks,
		invalidateTasksCache: (id: string) => world.invalidated.push(id),
	},
}));
vi.mock("../purge", () => ({ listPurgeCandidates: world.list, purgeWorktrees: world.purge }));

import { registerWorktreePurgeHandlers } from "../handlers";

const call = (channel: string, ...args: unknown[]) => (world.handlers.get(channel) as (...a: unknown[]) => Promise<unknown>)({}, ...args);

beforeEach(() => {
	world.handlers.clear();
	world.projects = new Map([
		["local", { id: "local", path: "/p" }],
		["server", { id: "server", path: "/s", remote: true }],
		["pathless", { id: "pathless" }],
	]);
	world.list.mockReset();
	world.purge.mockReset();
	world.invalidated = [];
	registerWorktreePurgeHandlers(() => null);
});

describe("WORKTREE_PURGE_LIST", () => {
	it("lists the candidates of a local project only", async () => {
		world.list.mockResolvedValue([{ specId: "001-a", bytes: 10 }]);
		await expect(call(IPC_CHANNELS.WORKTREE_PURGE_LIST, "local")).resolves.toEqual({ success: true, data: [{ specId: "001-a", bytes: 10 }] });
		expect(world.list).toHaveBeenCalledWith(world.projects.get("local"), world.tasks);

		for (const id of ["server", "pathless", "missing", "", 7]) {
			await expect(call(IPC_CHANNELS.WORKTREE_PURGE_LIST, id)).resolves.toEqual({ success: false, error: "Project not found" });
		}
	});

	it("tells why the list failed", async () => {
		world.list.mockRejectedValue(new Error("git worktree list failed"));
		await expect(call(IPC_CHANNELS.WORKTREE_PURGE_LIST, "local")).resolves.toEqual({ success: false, error: "git worktree list failed" });
		world.list.mockRejectedValue("disk gone");
		await expect(call(IPC_CHANNELS.WORKTREE_PURGE_LIST, "local")).resolves.toEqual({ success: false, error: "disk gone" });
	});
});

describe("WORKTREE_PURGE", () => {
	it("purges the named worktrees and refreshes the board", async () => {
		world.purge.mockResolvedValue([{ specId: "001-a", removed: true }]);
		await expect(call(IPC_CHANNELS.WORKTREE_PURGE, "local", ["001-a"])).resolves.toEqual({
			success: true,
			data: [{ specId: "001-a", removed: true }],
		});
		expect(world.purge).toHaveBeenCalledWith(world.projects.get("local"), world.tasks, ["001-a"]);
		expect(world.invalidated).toEqual(["local"]);
	});

	it("refuses a project it does not hold, and a list that is not a bounded list of names", async () => {
		await expect(call(IPC_CHANNELS.WORKTREE_PURGE, "server", ["001-a"])).resolves.toEqual({ success: false, error: "Project not found" });
		for (const specIds of ["001-a", [""], [3], ["x".repeat(201)], Array.from({ length: 501 }, (_, i) => `${i}`)]) {
			await expect(call(IPC_CHANNELS.WORKTREE_PURGE, "local", specIds)).resolves.toEqual({ success: false, error: "Invalid worktree list" });
		}
		expect(world.purge).not.toHaveBeenCalled();
	});

	it("tells why the purge failed", async () => {
		world.purge.mockRejectedValue(new Error("locked"));
		await expect(call(IPC_CHANNELS.WORKTREE_PURGE, "local", ["001-a"])).resolves.toEqual({ success: false, error: "locked" });
		world.purge.mockRejectedValue(42);
		await expect(call(IPC_CHANNELS.WORKTREE_PURGE, "local", ["001-a"])).resolves.toEqual({ success: false, error: "42" });
		expect(world.invalidated).toEqual([]);
	});
});
