/**
 * Debug channels: the debug info gathers the system, the last errors, the
 * logs folder and the report; opening the folder and copying the report
 * answer success or the error.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	openPath: vi.fn(async (_p: string) => ""),
	writeText: vi.fn(),
	report: vi.fn(() => "report"),
	errors: vi.fn((_n: number) => ["e1"]),
}));
vi.mock("electron", () => ({
	clipboard: { writeText: h.writeText },
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
	shell: { openPath: h.openPath },
}));
vi.mock("../../app-logger", () => ({
	generateDebugReport: h.report,
	getLogsPath: () => "/logs",
	getRecentErrors: h.errors,
	getSystemInfo: () => ({ os: "linux" }),
	logger: { info: vi.fn(), error: vi.fn() },
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerDebugHandlers } from "../debug-handlers";

const C = IPC_CHANNELS;
const call = (channel: string) => h.handlers.get(channel)?.({});

beforeEach(() => {
	h.handlers.clear();
	registerDebugHandlers();
});

describe("debug channels", () => {
	it("answer the debug info with the last twenty errors", async () => {
		await expect(call(C.DEBUG_GET_INFO)).resolves.toEqual({
			systemInfo: { os: "linux" },
			recentErrors: ["e1"],
			logsPath: "/logs",
			debugReport: "report",
		});
		expect(h.errors).toHaveBeenCalledWith(20);
	});

	it("open the logs folder and copy the report, or answer their error", async () => {
		await expect(call(C.DEBUG_OPEN_LOGS_FOLDER)).resolves.toEqual({ success: true });
		expect(h.openPath).toHaveBeenCalledWith("/logs");
		await expect(call(C.DEBUG_COPY_DEBUG_INFO)).resolves.toEqual({ success: true });
		expect(h.writeText).toHaveBeenCalledWith("report");
		h.openPath.mockRejectedValueOnce(new Error("no file manager"));
		await expect(call(C.DEBUG_OPEN_LOGS_FOLDER)).resolves.toEqual({ success: false, error: "no file manager" });
		h.openPath.mockRejectedValueOnce("odd");
		await expect(call(C.DEBUG_OPEN_LOGS_FOLDER)).resolves.toEqual({ success: false, error: "Unknown error" });
		h.writeText.mockImplementationOnce(() => {
			throw new Error("no clipboard");
		});
		await expect(call(C.DEBUG_COPY_DEBUG_INFO)).resolves.toEqual({ success: false, error: "no clipboard" });
		h.report.mockImplementationOnce(() => {
			throw 0;
		});
		await expect(call(C.DEBUG_COPY_DEBUG_INFO)).resolves.toEqual({ success: false, error: "Unknown error" });
	});
});
