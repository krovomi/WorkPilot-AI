/**
 * `localFilePath` replaces the `File.path` that Electron 32 removed: the path
 * comes from the preload, and a missing one is `null`, never the bare name.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { localFilePath } from "../local-file-path";

const original = globalThis.electronAPI;

function bridge(getPathForFile?: (file: File) => string) {
	(globalThis as { electronAPI?: unknown }).electronAPI = getPathForFile ? { getPathForFile } : {};
}

afterEach(() => {
	(globalThis as { electronAPI?: unknown }).electronAPI = original;
});

describe("localFilePath", () => {
	it("gives the path the preload found", () => {
		const getPathForFile = vi.fn(() => "C:\\shop\\Orders.cs");
		bridge(getPathForFile);
		const file = new File(["x"], "Orders.cs");
		expect(localFilePath(file)).toBe("C:\\shop\\Orders.cs");
		expect(getPathForFile).toHaveBeenCalledWith(file);
	});

	it("is null, not the file name, when the file has no path on disk", () => {
		bridge(() => "");
		expect(localFilePath(new File(["x"], "plain.ts"))).toBeNull();
	});

	it("is null without the bridge (browser preview)", () => {
		bridge();
		expect(localFilePath(new File(["x"], "a.ts"))).toBeNull();
		(globalThis as { electronAPI?: unknown }).electronAPI = undefined;
		expect(localFilePath(new File(["x"], "a.ts"))).toBeNull();
	});
});
