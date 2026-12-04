/**
 * The native file dialogs open over the focused window, else over the first
 * open one, and on their own when the app has no window.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	focused: null as object | null,
	all: [] as object[],
	calls: [] as unknown[][],
}));

vi.mock("electron", () => ({
	app: {},
	ipcMain: {},
	shell: {},
	Menu: {},
	nativeImage: {},
	BrowserWindow: {
		getFocusedWindow: () => h.focused,
		getAllWindows: () => h.all,
	},
	dialog: {
		showOpenDialog: async (...args: unknown[]) => {
			h.calls.push(["open", ...args]);
			return { canceled: false, filePaths: ["/picked"] };
		},
		showSaveDialog: async (...args: unknown[]) => {
			h.calls.push(["save", ...args]);
			return { canceled: true };
		},
	},
}));

import { showOpenDialog, showSaveDialog } from "../electron-utils";

const focused = { id: "focused" };
const first = { id: "first" };

beforeEach(() => {
	h.focused = null;
	h.all = [];
	h.calls = [];
});

describe("the native dialogs", () => {
	it("open over the focused window, else the first one, else alone", async () => {
		const options = { title: "Pick" };
		h.focused = focused;
		h.all = [first];
		expect(await showOpenDialog(options)).toEqual({ canceled: false, filePaths: ["/picked"] });
		h.focused = null;
		await showSaveDialog(options);
		h.all = [];
		expect(await showOpenDialog(options)).toEqual({ canceled: false, filePaths: ["/picked"] });
		expect(await showSaveDialog(options)).toEqual({ canceled: true });
		h.focused = focused;
		await showSaveDialog(options);

		expect(h.calls).toEqual([
			["open", focused, options],
			["save", first, options],
			["open", options],
			["save", options],
			["save", focused, options],
		]);
	});
});
