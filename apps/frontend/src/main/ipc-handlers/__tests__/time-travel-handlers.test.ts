/**
 * Time Travel: each channel is one call to the local backend's replay API;
 * an id from the renderer is one the backend makes, sent as one segment of
 * the URL; a refused call, or a value that is not such an id, is answered as
 * an error.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => ({ handlers: new Map<string, Handler>() }));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../_backend-fetch", () => ({ getBackendUrl: () => "http://127.0.0.1:9000" }));
vi.mock("../../../shared/utils/debug-logger", () => ({ debugLog: () => undefined }));

import { IPC_CHANNELS } from "../../../shared/constants";
import { forkBody, registerTimeTravelHandlers } from "../time-travel-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const base = "http://127.0.0.1:9000/replay";
const json = { "Content-Type": "application/json" };

beforeEach(() => {
	h.handlers.clear();
	fetchMock.mockReset().mockImplementation(async () => new Response('{"ok":true}', { status: 200 }));
	vi.stubGlobal("fetch", fetchMock);
	registerTimeTravelHandlers();
});
afterEach(() => vi.unstubAllGlobals());

const requests = () =>
	fetchMock.mock.calls.map(([url, init]) => [
		url,
		init.method ?? "GET",
		init.body === undefined ? undefined : JSON.parse(init.body as string),
	]);

describe("time travel channels", () => {
	it("call the replay API of the local backend", async () => {
		const calls: [string, unknown[]][] = [
			[C.TIME_TRAVEL_GENERATE_CHECKPOINTS, ["s1"]],
			[C.TIME_TRAVEL_GET_CHECKPOINTS, ["s1"]],
			[C.TIME_TRAVEL_ADD_CHECKPOINT, ["s1", 4, "Before tests", "why"]],
			[C.TIME_TRAVEL_ADD_CHECKPOINT, ["s1", 5]],
			[C.TIME_TRAVEL_DELETE_CHECKPOINT, ["s1", "c1"]],
			[C.TIME_TRAVEL_FORK_SESSION, ["s1", { checkpoint_id: "c1", fork_model: "m", api_key: "k" }]],
			[C.TIME_TRAVEL_GET_FORK_CONTEXT, ["f1"]],
			[C.TIME_TRAVEL_LIST_FORKS, ["s1"]],
			[C.TIME_TRAVEL_LIST_FORKS, []],
			[C.TIME_TRAVEL_DELETE_FORK, ["f1"]],
			[C.TIME_TRAVEL_SCORE_DECISIONS, ["s1"]],
			[C.TIME_TRAVEL_GET_DECISION_SCORES, ["s1"]],
			[C.TIME_TRAVEL_GET_DECISION_HEATMAP, ["s1"]],
		];
		for (const [channel, args] of calls) await expect(call(channel, ...args)).resolves.toEqual({ ok: true });
		expect(requests()).toEqual([
			[`${base}/sessions/s1/checkpoints/generate`, "POST", undefined],
			[`${base}/sessions/s1/checkpoints`, "GET", undefined],
			[`${base}/sessions/s1/checkpoints`, "POST", { step_index: 4, label: "Before tests", description: "why" }],
			[`${base}/sessions/s1/checkpoints`, "POST", { step_index: 5, label: "", description: "" }],
			[`${base}/sessions/s1/checkpoints/c1`, "DELETE", undefined],
			[`${base}/sessions/s1/fork`, "POST", { checkpoint_id: "c1", fork_model: "m" }],
			[`${base}/forks/f1/context`, "GET", undefined],
			[`${base}/forks?session_id=s1`, "GET", undefined],
			[`${base}/forks`, "GET", undefined],
			[`${base}/forks/f1`, "DELETE", undefined],
			[`${base}/sessions/s1/decisions/score`, "POST", undefined],
			[`${base}/sessions/s1/decisions/scores`, "GET", undefined],
			[`${base}/sessions/s1/decisions/heatmap`, "GET", undefined],
		]);
		expect(fetchMock.mock.calls.every(([, init]) => JSON.stringify(init.headers) === JSON.stringify(json))).toBe(true);
	});

	it("send only ids the backend makes", async () => {
		await call(C.TIME_TRAVEL_DELETE_CHECKPOINT, "Sess_1-a", "cp-9");
		expect(requests().map(([url]) => url)).toEqual([`${base}/sessions/Sess_1-a/checkpoints/cp-9`]);
		const refused: [string, unknown[]][] = [
			[C.TIME_TRAVEL_DELETE_CHECKPOINT, ["../../admin", "c"]],
			[C.TIME_TRAVEL_DELETE_CHECKPOINT, ["s", "a/b"]],
			[C.TIME_TRAVEL_LIST_FORKS, ["s1&all=1"]],
			[C.TIME_TRAVEL_DELETE_FORK, [{ id: 1 }]],
			[C.TIME_TRAVEL_SCORE_DECISIONS, [""]],
			[C.TIME_TRAVEL_GET_FORK_CONTEXT, ["x".repeat(129)]],
			[C.TIME_TRAVEL_FORK_SESSION, ["s 1", {}]],
		];
		for (const [channel, args] of refused) {
			await expect(call(channel, ...args)).resolves.toEqual({ success: false, error: "Not an id" });
		}
		expect(fetchMock).toHaveBeenCalledTimes(1);
	});

	it("answer the backend's refusal with its text, or its status when it has none", async () => {
		const channels: [string, unknown[]][] = [
			[C.TIME_TRAVEL_GENERATE_CHECKPOINTS, ["s"]],
			[C.TIME_TRAVEL_GET_CHECKPOINTS, ["s"]],
			[C.TIME_TRAVEL_ADD_CHECKPOINT, ["s", 1]],
			[C.TIME_TRAVEL_DELETE_CHECKPOINT, ["s", "c"]],
			[C.TIME_TRAVEL_FORK_SESSION, ["s", {}]],
			[C.TIME_TRAVEL_GET_FORK_CONTEXT, ["f"]],
			[C.TIME_TRAVEL_LIST_FORKS, []],
			[C.TIME_TRAVEL_DELETE_FORK, ["f"]],
			[C.TIME_TRAVEL_SCORE_DECISIONS, ["s"]],
			[C.TIME_TRAVEL_GET_DECISION_SCORES, ["s"]],
			[C.TIME_TRAVEL_GET_DECISION_HEATMAP, ["s"]],
		];
		for (const [channel, args] of channels) {
			fetchMock.mockResolvedValueOnce(new Response("Session not found", { status: 404 }));
			await expect(call(channel, ...args)).resolves.toEqual({ success: false, error: "Session not found" });
		}
		fetchMock.mockResolvedValueOnce(new Response("", { status: 503 }));
		await expect(call(C.TIME_TRAVEL_GET_FORK_CONTEXT, "f")).resolves.toEqual({ success: false, error: "HTTP 503" });
	});
});

describe("forkBody", () => {
	it("keeps only the fork fields that are text", () => {
		expect(
			forkBody({
				checkpoint_id: "c",
				modified_prompt: "p",
				additional_instructions: 3,
				fork_provider: "openai",
				fork_base_url: "http://x",
				api_key: "k",
			}),
		).toEqual({ checkpoint_id: "c", modified_prompt: "p", fork_provider: "openai", fork_base_url: "http://x" });
		expect(forkBody(null)).toEqual({});
		expect(forkBody("text")).toEqual({});
	});
});
