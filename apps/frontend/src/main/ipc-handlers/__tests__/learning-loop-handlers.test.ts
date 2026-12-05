/**
 * Learning loop: patterns and review lessons are read and changed through the
 * local backend, a lesson only with a string id and a rule of bounded length;
 * the analysis runs in the service, whose events reach the main window.
 */
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWindow } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	listeners: new Map<string, Handler>(),
	backendFetch: vi.fn(),
	service: null as unknown as EventEmitter & { analyze: ReturnType<typeof vi.fn>; cancel: ReturnType<typeof vi.fn> },
}));
vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn),
		on: (channel: string, fn: Handler) => h.listeners.set(channel, fn),
	},
}));
vi.mock("../_backend-fetch", () => ({ backendFetch: h.backendFetch }));
vi.mock("../../learning-loop-service", async () => {
	const { EventEmitter } = await import("node:events");
	h.service = Object.assign(new EventEmitter(), { analyze: vi.fn(), cancel: vi.fn() });
	return { learningLoopService: h.service };
});

import { IPC_CHANNELS } from "../../../shared/constants";
import { registerLearningLoopHandlers } from "../learning-loop-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
const fails = { success: false, error: "backend down" };
let win: ReturnType<typeof fakeWindow>;

beforeEach(() => {
	h.handlers.clear();
	h.listeners.clear();
	h.backendFetch.mockReset().mockResolvedValue(fails);
	h.service.removeAllListeners();
	win = fakeWindow();
	registerLearningLoopHandlers(() => win as never);
});

describe("learning patterns", () => {
	it("are read from the project's memory, an empty list when the backend has none", async () => {
		h.backendFetch.mockResolvedValueOnce({ success: true, patterns: [{ id: "p1" }], summary: { total: 1 } });
		await expect(call(C.LEARNING_LOOP_GET_PATTERNS, "/work/app")).resolves.toEqual({
			success: true,
			data: [{ id: "p1" }],
		});
		h.backendFetch.mockResolvedValueOnce({ success: true });
		await expect(call(C.LEARNING_LOOP_GET_PATTERNS, "/work/app")).resolves.toEqual({ success: true, data: [] });
		h.backendFetch.mockResolvedValueOnce({ success: true, summary: { total: 1 } });
		await expect(call(C.LEARNING_LOOP_GET_SUMMARY, "/work/app")).resolves.toEqual({
			success: true,
			data: { total: 1 },
		});
		expect(h.backendFetch).toHaveBeenCalledWith(
			"/api/brain/learning-patterns?project_dir=%2Fwork%2Fapp",
			{ method: "GET" },
			15_000,
		);
	});

	it("are deleted and toggled by id", async () => {
		h.backendFetch.mockResolvedValueOnce({ success: true });
		await expect(call(C.LEARNING_LOOP_DELETE_PATTERN, "/work/app", "p1")).resolves.toEqual({ success: true });
		h.backendFetch.mockResolvedValueOnce({ success: true, enabled: false });
		await expect(call(C.LEARNING_LOOP_TOGGLE_PATTERN, "/work/app", "p1")).resolves.toEqual({
			success: true,
			data: false,
		});
		expect(h.backendFetch.mock.calls).toEqual([
			[
				"/api/brain/learning-patterns/delete",
				{ method: "POST", body: JSON.stringify({ project_dir: "/work/app", pattern_id: "p1" }) },
			],
			[
				"/api/brain/learning-patterns/toggle",
				{ method: "POST", body: JSON.stringify({ project_dir: "/work/app", pattern_id: "p1" }) },
			],
		]);
	});
});

describe("review lessons", () => {
	it("are listed, adopted with the rule the person kept, and dismissed", async () => {
		h.backendFetch.mockResolvedValueOnce({ success: true, lessons: [{ id: "l1" }] });
		await expect(call(C.LEARNING_LOOP_GET_LESSONS, "/work/app")).resolves.toEqual({
			success: true,
			data: [{ id: "l1" }],
		});
		h.backendFetch.mockResolvedValueOnce({ success: true });
		await expect(call(C.LEARNING_LOOP_GET_LESSONS, "/work/app")).resolves.toEqual({ success: true, data: [] });
		h.backendFetch.mockResolvedValueOnce({ success: true, lesson: { id: "l1", adopted: true } });
		await expect(call(C.LEARNING_LOOP_ADOPT_LESSON, "/work/app", "l1", "Always add a test")).resolves.toEqual({
			success: true,
			data: { id: "l1", adopted: true },
		});
		h.backendFetch.mockResolvedValueOnce({ success: true });
		await expect(call(C.LEARNING_LOOP_DISMISS_LESSON, "/work/app", "l1")).resolves.toEqual({ success: true });
		expect(h.backendFetch.mock.calls.slice(2)).toEqual([
			[
				"/api/brain/review-lessons/adopt",
				{
					method: "POST",
					body: JSON.stringify({ project_dir: "/work/app", lesson_id: "l1", rule: "Always add a test" }),
				},
			],
			[
				"/api/brain/review-lessons/dismiss",
				{ method: "POST", body: JSON.stringify({ project_dir: "/work/app", lesson_id: "l1" }) },
			],
		]);
	});

	it("refuse an id that is not text or a rule too long, without asking the backend", async () => {
		const invalid = { success: false, error: "Invalid lesson" };
		await expect(call(C.LEARNING_LOOP_ADOPT_LESSON, "/p", 1, "rule")).resolves.toEqual(invalid);
		await expect(call(C.LEARNING_LOOP_ADOPT_LESSON, "/p", "l1", null)).resolves.toEqual(invalid);
		await expect(call(C.LEARNING_LOOP_ADOPT_LESSON, "/p", "l1", "x".repeat(2_001))).resolves.toEqual(invalid);
		await expect(call(C.LEARNING_LOOP_DISMISS_LESSON, "/p", { id: "l1" })).resolves.toEqual(invalid);
		expect(h.backendFetch).not.toHaveBeenCalled();
	});
});

describe("backend failures", () => {
	it("are answered with the backend's error on every channel", async () => {
		const requests: unknown[][] = [
			[C.LEARNING_LOOP_GET_PATTERNS, "/p"],
			[C.LEARNING_LOOP_GET_SUMMARY, "/p"],
			[C.LEARNING_LOOP_DELETE_PATTERN, "/p", "p1"],
			[C.LEARNING_LOOP_TOGGLE_PATTERN, "/p", "p1"],
			[C.LEARNING_LOOP_GET_LESSONS, "/p"],
			[C.LEARNING_LOOP_ADOPT_LESSON, "/p", "l1", "rule"],
			[C.LEARNING_LOOP_DISMISS_LESSON, "/p", "l1"],
		];
		for (const [channel, ...args] of requests) {
			await expect(call(channel as string, ...args)).resolves.toEqual(fails);
		}
	});
});

describe("analysis", () => {
	it("runs in the service, stops on request, and its events reach the main window", async () => {
		h.listeners.get(C.LEARNING_LOOP_RUN_ANALYSIS)?.({}, "/work/app", "001-login");
		expect(h.service.analyze).toHaveBeenCalledWith({ projectDir: "/work/app", specId: "001-login" });
		h.service.cancel.mockReturnValue(true);
		expect(call(C.LEARNING_LOOP_STOP_ANALYSIS)).toEqual({ success: true, cancelled: true });
		h.service.emit("status", "Reading reviews");
		h.service.emit("stream-chunk", "chunk");
		h.service.emit("error", "failed");
		h.service.emit("complete", { patterns: 2 });
		expect(win.sent).toEqual([
			[C.LEARNING_LOOP_STATUS, "Reading reviews"],
			[C.LEARNING_LOOP_STREAM_CHUNK, "chunk"],
			[C.LEARNING_LOOP_ERROR, "failed"],
			[C.LEARNING_LOOP_COMPLETE, { patterns: 2 }],
		]);
	});
});
