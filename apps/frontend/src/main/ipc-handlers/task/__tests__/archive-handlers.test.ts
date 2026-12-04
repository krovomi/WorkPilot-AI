/**
 * Archiving tasks over IPC: the project store archives them, and the view
 * hears whether it worked.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../../shared/constants";

const state = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	archiveTasks: vi.fn(),
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
			state.handlers.set(channel, fn),
	},
}));
vi.mock("../../../project-store", () => ({
	projectStore: { archiveTasks: state.archiveTasks },
}));

import { registerTaskArchiveHandlers } from "../archive-handlers";

function archive(...args: unknown[]) {
	const handler = state.handlers.get(IPC_CHANNELS.TASK_ARCHIVE);
	if (!handler) throw new Error("TASK_ARCHIVE not registered");
	return handler({}, ...args);
}

beforeEach(() => {
	state.handlers.clear();
	state.archiveTasks.mockReset();
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	registerTaskArchiveHandlers();
});

describe("archiving tasks", () => {
	it("passes the tasks and the version to the project store", async () => {
		state.archiveTasks.mockReturnValue(true);
		expect(await archive("p-1", ["t-1", "t-2"], "1.6.2")).toEqual({ success: true, data: true });
		expect(state.archiveTasks).toHaveBeenCalledWith("p-1", ["t-1", "t-2"], "1.6.2");
	});

	it("reports a refusal of the store", async () => {
		state.archiveTasks.mockReturnValue(false);
		expect(await archive("p-1", ["t-1"])).toEqual({
			success: false,
			error: "Failed to archive tasks",
		});
		expect(state.archiveTasks).toHaveBeenCalledWith("p-1", ["t-1"], undefined);
	});
});
