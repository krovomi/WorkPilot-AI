/**
 * Small feature channels: the voice assistant interprets a checked request
 * with the voice page's model (a local project's folder for routing, never a
 * server project's mirror); the task sandbox routes the build's status
 * events and lists the statuses; the memory channels read a local project's
 * brain or ask the server.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fakeWindow } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown> | unknown;
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	request: { transcript: "open the board" } as unknown,
	answer: "intent" as string | null,
	intent: { action: "navigate" } as unknown,
	page: { provider: "", model: "" },
	serverProject: undefined as unknown,
	localProject: { path: "/work/app" } as { path: string } | undefined,
	runOneShotLLM: vi.fn(async (_o: unknown): Promise<string | null> => "intent"),
	syncShortcut: vi.fn(),
	sandboxStatus: { taskId: "t1", isolated: false } as unknown,
	sandboxes: { set: vi.fn(), list: vi.fn(() => ["s"]) },
	featureProject: undefined as unknown,
	serverMemories: vi.fn(async (..._args: unknown[]): Promise<unknown> => ({ success: true, data: {} })),
	loadBrain: vi.fn(async (..._args: unknown[]) => ["memory"]),
	searchBrain: vi.fn(async (..._args: unknown[]) => ["hit"]),
}));
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../oneshot-llm", () => ({ runOneShotLLM: h.runOneShotLLM }));
vi.mock("../../project-store", () => ({ projectStore: { getProject: () => h.localProject } }));
vi.mock("../../server-projects", () => ({ getServerProject: () => h.serverProject }));
vi.mock("../../services/page-llm-config", () => ({ getPageFeatureSettings: () => h.page }));
vi.mock("../../voice-assistant/global-shortcut", () => ({
	getVoiceGlobalShortcutState: () => ({ registered: true }),
	syncVoiceGlobalShortcut: h.syncShortcut,
}));
vi.mock("../../voice-assistant/interpret", () => ({
	buildInterpretPrompt: (request: unknown) => `prompt for ${JSON.stringify(request)}`,
	parseInterpretAnswer: () => h.intent,
	parseInterpretRequest: () => h.request,
	VOICE_SYSTEM_PROMPT: "system",
}));
vi.mock("../../microvm/sbx", () => ({ microvmStatus: () => ({ available: false }) }));
vi.mock("../../task-sandbox", () => ({
	parseSandboxStatus: () => h.sandboxStatus,
	taskSandboxes: h.sandboxes,
}));
vi.mock("../server-feature-files", () => ({ featureProject: () => h.featureProject }));
vi.mock("../context/server-context", () => ({ fetchServerMemories: h.serverMemories }));
vi.mock("../context/brain-memory", () => ({ loadBrainMemories: h.loadBrain, searchBrainMemories: h.searchBrain }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerMemoryDataHandlers } from "../context/memory-data-handlers";
import { handleSandboxTaskEvent, registerTaskSandboxHandlers } from "../task-sandbox-handlers";
import { registerVoiceAssistantHandlers } from "../voice-assistant-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);

beforeEach(() => {
	h.handlers.clear();
	h.runOneShotLLM.mockClear();
	h.serverMemories.mockClear();
	h.request = { transcript: "open the board" };
	h.intent = { action: "navigate" };
	h.page = { provider: "", model: "" };
	h.serverProject = undefined;
	h.localProject = { path: "/work/app" };
	h.runOneShotLLM.mockResolvedValue("intent");
});

describe("voice assistant", () => {
	beforeEach(() => registerVoiceAssistantHandlers(() => null));
	const interpret = (projectId?: unknown) => call(C.VOICE_ASSISTANT_INTERPRET, "open the board", [], "en", projectId);

	it("interprets with the voice page's model, routed by a local project's folder", async () => {
		expect(h.syncShortcut).toHaveBeenCalled();
		await expect(interpret("p1")).resolves.toEqual({ success: true, intent: { action: "navigate" } });
		h.page = { provider: "ollama", model: "llama3" };
		h.serverProject = { id: "s1" };
		await interpret("s1");
		await interpret(42);
		expect(h.runOneShotLLM.mock.calls.map(([o]) => o)).toEqual([
			{
				prompt: 'prompt for {"transcript":"open the board"}',
				systemPrompt: "system",
				provider: undefined,
				model: undefined,
				projectDir: "/work/app",
				timeoutMs: 45_000,
				debugLabel: "VoiceAssistant",
			},
			expect.objectContaining({ provider: "ollama", model: "llama3", projectDir: undefined }),
			expect.objectContaining({ projectDir: undefined }),
		]);
		h.serverProject = undefined;
		h.localProject = undefined;
		await interpret("gone");
		expect(h.runOneShotLLM).toHaveBeenLastCalledWith(expect.objectContaining({ projectDir: undefined }));
		await expect(call(C.VOICE_ASSISTANT_SHORTCUT_STATUS)).toEqual({ registered: true });
	});

	it("says whether the request, the model or its answer failed", async () => {
		h.request = null;
		await expect(interpret()).resolves.toEqual({ success: false, error: "request" });
		h.request = { transcript: "x" };
		h.runOneShotLLM.mockResolvedValueOnce(null);
		await expect(interpret()).resolves.toEqual({ success: false, error: "unavailable" });
		h.intent = null;
		await expect(interpret()).resolves.toEqual({ success: false, error: "unparsable" });
	});
});

describe("task sandbox", () => {
	it("stores and shows a sandbox status event, ignores the others, and lists the statuses", async () => {
		const win = fakeWindow();
		expect(handleSandboxTaskEvent("t1", { type: "PLANNING_STARTED" }, "p1", () => win as never)).toBe(false);
		expect(handleSandboxTaskEvent("t1", { type: "SANDBOX_STATUS", sandbox: {} }, "p1", () => win as never)).toBe(true);
		expect(h.sandboxes.set).toHaveBeenCalledWith(h.sandboxStatus);
		expect(win.sent).toEqual([[C.TASK_SANDBOX_STATUS, h.sandboxStatus]]);
		h.sandboxStatus = null;
		expect(handleSandboxTaskEvent("t1", { type: "SANDBOX_STATUS", sandbox: 1 }, "p1", () => win as never)).toBe(true);
		expect(win.sent).toHaveLength(1);
		registerTaskSandboxHandlers();
		expect(call(C.TASK_SANDBOX_LIST)).toEqual(["s"]);
		expect(call(C.TASK_SANDBOX_MICROVM_STATUS)).toEqual({ available: false });
	});
});

describe("memory channels", () => {
	beforeEach(() => registerMemoryDataHandlers(() => null));

	it("read a local project's brain, twenty at most for a search", async () => {
		h.featureProject = { id: "p1", path: "/work/app" };
		await expect(call(C.CONTEXT_GET_MEMORIES, "p1")).resolves.toEqual({ success: true, data: ["memory"] });
		await call(C.CONTEXT_GET_MEMORIES, "p1", 5);
		expect(h.loadBrain.mock.calls).toEqual([
			["/work/app", 20],
			["/work/app", 5],
		]);
		await expect(call(C.CONTEXT_SEARCH_MEMORIES, "p1", "auth")).resolves.toEqual({ success: true, data: ["hit"] });
		expect(h.searchBrain).toHaveBeenCalledWith("/work/app", "auth", 20);
	});

	it("ask the server for a server project's memories, or answer its error", async () => {
		const project = { id: "s1", path: "/mirror", remote: { url: "https://wp.example" } };
		h.featureProject = project;
		h.serverMemories.mockResolvedValueOnce({ success: true, data: { memories: ["m"] } });
		await expect(call(C.CONTEXT_GET_MEMORIES, "s1", 3)).resolves.toEqual({ success: true, data: ["m"] });
		h.serverMemories.mockResolvedValueOnce({ success: true, data: { results: ["r"] } });
		await expect(call(C.CONTEXT_SEARCH_MEMORIES, "s1", "q")).resolves.toEqual({ success: true, data: ["r"] });
		expect(h.serverMemories.mock.calls).toEqual([
			[project, { limit: 3 }],
			[project, { query: "q", limit: 20 }],
		]);
		h.serverMemories.mockResolvedValueOnce({ success: false, error: "403" });
		await expect(call(C.CONTEXT_GET_MEMORIES, "s1")).resolves.toEqual({ success: false, error: "403" });
		h.serverMemories.mockResolvedValueOnce({ success: true });
		await expect(call(C.CONTEXT_GET_MEMORIES, "s1")).resolves.toEqual({ success: false, error: "Server unavailable" });
		h.serverMemories.mockResolvedValueOnce({ success: false, error: "down" });
		await expect(call(C.CONTEXT_SEARCH_MEMORIES, "s1", "q")).resolves.toEqual({ success: false, error: "down" });
		h.serverMemories.mockResolvedValueOnce({ success: false });
		await expect(call(C.CONTEXT_SEARCH_MEMORIES, "s1", "q")).resolves.toEqual({
			success: false,
			error: "Server unavailable",
		});
	});

	it("refuse a project it does not know", async () => {
		h.featureProject = undefined;
		await expect(call(C.CONTEXT_GET_MEMORIES, "x")).resolves.toEqual({ success: false, error: "Project not found" });
		await expect(call(C.CONTEXT_SEARCH_MEMORIES, "x", "q")).resolves.toEqual({
			success: false,
			error: "Project not found",
		});
	});
});
