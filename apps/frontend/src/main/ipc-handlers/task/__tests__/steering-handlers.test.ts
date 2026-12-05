/**
 * @vitest-environment node
 *
 * Steering over IPC: the renderer is not trusted, so a bad task id, an empty
 * or oversized text and a subtask id that is not one never reach the files;
 * a local message is appended to every spec copy, a server card's goes to
 * the server.
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { ipcMain } from "electron";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
	dirs: [] as string[],
	card: null as null | { project: { id: string }; cardId: string },
	fetch: vi.fn(),
}));

vi.mock("electron", () => ({ ipcMain: { handle: vi.fn() } }));
const log = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn() }));
vi.mock("../../../app-logger", () => ({ appLog: log }));
vi.mock("../../../server-board-actions", () => ({ findServerCard: () => state.card }));
vi.mock("../../../server-connection", () => ({ authedFetch: state.fetch }));
vi.mock("../shared", () => ({
	findTaskAndProject: (id: string) =>
		id === "task-1" ? { task: { id }, project: { id: "p" } } : { task: null, project: null },
}));
vi.mock("../resume-task", () => ({
	getSpecPaths: () => ({}),
	allSpecDirs: () => state.dirs,
}));

import { listSteering, queueLocal, registerSteeringHandlers, sendSteering } from "../steering-handlers";

beforeEach(() => {
	const root = mkdtempSync(path.join(tmpdir(), "steer-"));
	state.dirs = [path.join(root, "a"), path.join(root, "b")];
	for (const dir of state.dirs) mkdirSync(dir, { recursive: true });
	state.card = null;
	state.fetch.mockReset();
});

describe("steering handlers", () => {
	it.each([
		["", "hello", null, "task_not_found"],
		["task-1", "   ", null, "empty_message"],
		["task-1", "x".repeat(9000), null, "message_too_long"],
		["task-1", "ok", "../plan", "invalid_subtask"],
		["task-1", 42, null, "empty_message"],
		["nope", "ok", null, "task_not_found"],
		["task-1", "ok", 7, "invalid_subtask"],
		[7, "ok", null, "task_not_found"],
	])("refuses %j / %j / %j", async (taskId, text, target, code) => {
		expect(await sendSteering(taskId, text, target)).toEqual({ success: false, error: code });
	});

	it("appends the message to every copy, which the list reads back once", async () => {
		writeFileSync(
			path.join(state.dirs[1], "steering.jsonl"),
			`${JSON.stringify({ type: "delivered", id: "old", at: "2026-11-06T10:00:00+00:00", session: 2, subtask_id: "s-1" })}\n${JSON.stringify({ type: "message", id: "old", text: "earlier", created_at: "2026-11-06T09:00:00+00:00", source: "cli", target_subtask_id: null })}\n`,
			"utf-8",
		);
		const result = await sendSteering("task-1", "Keep it​ simple", "subtask-2");
		expect(result.success).toBe(true);
		const lines = readFileSync(path.join(state.dirs[0], "steering.jsonl"), "utf-8").trim().split("\n");
		expect(lines).toHaveLength(1);
		const event = JSON.parse(lines[0]);
		expect(event).toMatchObject({
			type: "message",
			text: "Keep it simple",
			source: "desktop",
			target_subtask_id: "subtask-2",
		});
		const listed = await listSteering("task-1");
		expect(listed.data?.map((m) => [m.text, m.deliveredSession])).toEqual([
			["earlier", 2],
			["Keep it simple", null],
		]);
	});

	it("sends a server card's message to the server, never to a file", async () => {
		state.card = { project: { id: "proj" }, cardId: "001-x" };
		state.fetch.mockResolvedValue({ ok: true, data: { messages: [] } });
		await sendSteering("server:proj:001-x", "hello", null);
		expect(state.fetch).toHaveBeenCalledWith(
			"/api/board/cards/001-x/steering?project_id=proj",
			"POST",
			{ text: "hello", target_subtask_id: null },
		);
	});

	it("lists a server card's messages from the server, and refuses an unknown task", async () => {
		expect(await listSteering("x".repeat(301))).toEqual({ success: false, error: "task_not_found" });
		expect(await listSteering("nope")).toEqual({ success: false, error: "task_not_found" });
		state.card = { project: { id: "proj" }, cardId: "001 x" };
		const message = { id: "m", text: "hi" };
		state.fetch.mockResolvedValueOnce({ ok: true, data: { messages: [message] } });
		expect(await listSteering("server:proj:001 x")).toEqual({ success: true, data: [message] });
		expect(state.fetch).toHaveBeenCalledWith("/api/board/cards/001%20x/steering?project_id=proj", "GET");
		state.fetch.mockResolvedValueOnce({ ok: true, data: {} });
		expect(await listSteering("server:proj:001 x")).toEqual({ success: true, data: [] });
		state.fetch.mockResolvedValueOnce({ ok: false, error: "forbidden" });
		expect(await listSteering("server:proj:001 x")).toEqual({ success: false, error: "forbidden" });
		state.fetch.mockResolvedValueOnce({ ok: true });
		expect(await sendSteering("server:proj:001 x", "hello", "")).toEqual({ success: true, data: [] });
		state.fetch.mockResolvedValueOnce({ ok: false, error: "offline" });
		expect(await sendSteering("server:proj:001 x", "hello", undefined)).toEqual({ success: false, error: "offline" });
	});

	it("reads an empty list when no copy has a message", async () => {
		expect(await listSteering("task-1")).toEqual({ success: true, data: [] });
	});

	it("queues in the copies it can write, and refuses when none can be written", async () => {
		rmSync(state.dirs[1], { recursive: true });
		expect((await sendSteering("task-1", "first", null)).data?.map((m) => m.text)).toEqual(["first"]);
		expect(log.warn).toHaveBeenCalledWith(expect.stringContaining(`[STEERING] Could not write ${state.dirs[1]}:`));
		rmSync(state.dirs[0], { recursive: true });
		expect(await sendSteering("task-1", "second", null)).toEqual({ success: false, error: "queue_unwritable" });
		state.dirs = [];
		expect(await queueLocal("task-1", "third", null)).toEqual({ success: false, error: "task_not_found" });
	});

	it("registers the list and send channels", async () => {
		registerSteeringHandlers();
		const handlers = vi.mocked(ipcMain.handle).mock.calls.map(([, fn]) => fn as (...a: unknown[]) => Promise<unknown>);
		expect(handlers).toHaveLength(2);
		expect(await handlers[0]({}, "nope")).toEqual({ success: false, error: "task_not_found" });
		expect(await handlers[1]({}, "task-1", " ", null)).toEqual({ success: false, error: "empty_message" });
	});
});
