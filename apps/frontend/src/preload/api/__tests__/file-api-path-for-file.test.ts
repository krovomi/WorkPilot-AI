/**
 * Electron 32 removed `File.path`, so the renderer has no way of its own to
 * learn where a picked or dropped file lives. The preload asks
 * `webUtils.getPathForFile`, and answers "" instead of throwing when Electron
 * cannot (a file built in memory, something that is not a `File`).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const getPathForFile = vi.hoisted(() => vi.fn());
vi.mock("electron", () => ({ ipcRenderer: { invoke: vi.fn() }, webUtils: { getPathForFile } }));

import { createFileAPI } from "../file-api";

describe("createFileAPI().getPathForFile", () => {
	beforeEach(() => {
		getPathForFile.mockReset();
	});

	it("gives the path Electron knows for the file", () => {
		const file = new File(["x"], "orders.ts");
		getPathForFile.mockReturnValue("/home/me/shop/src/orders.ts");
		expect(createFileAPI().getPathForFile(file)).toBe("/home/me/shop/src/orders.ts");
		expect(getPathForFile).toHaveBeenCalledWith(file);
	});

	it("gives an empty path when Electron has none", () => {
		getPathForFile.mockReturnValue("");
		expect(createFileAPI().getPathForFile(new File(["x"], "memory.ts"))).toBe("");
	});

	it("gives an empty path instead of throwing on something that is not a file", () => {
		getPathForFile.mockImplementation(() => {
			throw new TypeError("Expected a File");
		});
		expect(createFileAPI().getPathForFile({} as File)).toBe("");
	});
});
