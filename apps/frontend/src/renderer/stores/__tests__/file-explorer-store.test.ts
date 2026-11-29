/**
 * File explorer: the panel opened and closed, folders toggled, a directory
 * read once and then served from the cache, a failed read shown without a
 * stale tree, and the cache cleared when the explorer changes root.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useFileExplorerStore } from "../file-explorer-store";

let listDirectory: ReturnType<typeof vi.fn>;
const store = () => useFileExplorerStore.getState();
const node = (path: string, isDirectory = false) => ({ name: path, path, isDirectory });

beforeEach(() => {
	listDirectory = vi.fn();
	vi.stubGlobal("window", { electronAPI: { listDirectory } });
	useFileExplorerStore.setState({
		isOpen: false,
		expandedFolders: new Set(),
		files: new Map(),
		isLoading: new Map(),
		error: null,
	});
});

afterEach(() => vi.unstubAllGlobals());

describe("the panel", () => {
	it("opens, toggles and closes", () => {
		store().open();
		expect(store().isOpen).toBe(true);
		store().toggle();
		expect(store().isOpen).toBe(false);
		store().toggle();
		store().close();
		expect(store().isOpen).toBe(false);
	});

	it("expands a folder and collapses it again", () => {
		store().toggleFolder("/repo/src");
		expect(store().isExpanded("/repo/src")).toBe(true);
		store().toggleFolder("/repo/src");
		expect(store().isExpanded("/repo/src")).toBe(false);
	});
});

describe("reading a directory", () => {
	it("reads it once, shows it loading meanwhile, then serves the cache", async () => {
		listDirectory.mockResolvedValue({ success: true, data: [node("/repo/a.ts")] });
		const pending = store().loadDirectory("/repo");
		expect(store().isLoadingDir("/repo")).toBe(true);
		await expect(pending).resolves.toEqual([node("/repo/a.ts")]);
		expect(store().isLoadingDir("/repo")).toBe(false);
		await expect(store().loadDirectory("/repo")).resolves.toEqual([node("/repo/a.ts")]);
		expect(listDirectory).toHaveBeenCalledTimes(1);
		expect(store().isLoadingDir("/elsewhere")).toBe(false);
	});

	it("shows why a directory could not be read, and caches nothing", async () => {
		listDirectory.mockResolvedValueOnce({ success: false, error: "EACCES" });
		await expect(store().loadDirectory("/repo")).resolves.toEqual([]);
		expect(store()).toMatchObject({ error: "EACCES" });
		expect(store().isLoadingDir("/repo")).toBe(false);

		listDirectory.mockResolvedValueOnce({ success: true });
		await store().loadDirectory("/repo");
		expect(store().error).toBe("Failed to load directory");

		listDirectory.mockRejectedValueOnce("gone");
		await store().loadDirectory("/repo");
		expect(store().error).toBe("Unknown error");
		expect(store().files.size).toBe(0);
	});

	it("forgets the tree and the open folders when the cache is cleared", async () => {
		listDirectory.mockResolvedValue({ success: true, data: [node("/repo/src", true)] });
		await store().loadDirectory("/repo");
		store().toggleFolder("/repo/src");
		store().clearCache();
		expect(store().files.size).toBe(0);
		expect(store().isExpanded("/repo/src")).toBe(false);
	});
});
