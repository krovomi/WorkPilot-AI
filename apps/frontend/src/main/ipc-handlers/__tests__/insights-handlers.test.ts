/**
 * The Insights IPC handlers, for a project on this computer and for a server
 * project: sessions, messages, cards made from a suggestion, and the service's
 * events sent on to the window.
 *
 * Replaced seams: the Insights service (an event emitter recording what it is
 * asked; its own tests: insights/__tests__/), the server calls (their own
 * tests: server-insights.test.ts), the server board, the page's model settings
 * and the project lookup. Cards are written as real spec folders in a
 * temporary project. The cache drop after a card: insights-create-task-cache.test.ts.
 */

import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => unknown;
type Project = { id: string; path: string; autoBuildPath?: string; remote?: boolean };
type Service = import("node:events").EventEmitter & {
	calls: unknown[][];
	answers: Record<string, unknown>;
};

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	listeners: new Map<string, Handler>(),
	projects: new Map<string, Project>(),
	serverCalls: [] as unknown[][],
	page: { model: "claude-haiku-5-5", thinkingLevel: "low" },
	service: null as unknown,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: Handler) => {
			state.handlers.set(channel, handler);
		},
		on: (channel: string, handler: Handler) => {
			state.listeners.set(channel, handler);
		},
	},
}));

vi.mock("../server-feature-files", () => ({
	featureProject: (id: unknown) => (typeof id === "string" ? state.projects.get(id) : undefined),
}));
vi.mock("../../project-store", () => ({ projectStore: { invalidateTasksCache: () => undefined } }));
vi.mock("../../services/page-llm-config", () => ({ getPageFeatureSettings: () => state.page }));
vi.mock("../../server-board-actions", () => ({
	createServerCard: async (...args: unknown[]) => {
		state.serverCalls.push(["card", ...args]);
		return { success: true, data: { id: "server-card" } };
	},
}));

vi.mock("../../insights/server-insights", () => {
	const record =
		(name: string) =>
		async (...args: unknown[]) => {
			state.serverCalls.push([name, ...args]);
			return { success: true, data: name };
		};
	return {
		getServerSession: record("get"),
		clearServerSession: record("clear"),
		listServerSessions: record("list"),
		newServerSession: record("new"),
		switchServerSession: record("switch"),
		deleteServerSession: record("delete"),
		renameServerSession: record("rename"),
		updateServerModelConfig: record("model"),
		askServer: async (
			project: unknown,
			message: unknown,
			config: unknown,
			events: Record<string, (value: unknown) => void>,
		) => {
			state.serverCalls.push(["ask", project, message, config]);
			events.chunk({ text: "hi" });
			events.status({ phase: "thinking" });
			events.error("server busy");
			events.sessionUpdated({ id: "s" });
		},
	};
});

vi.mock("../../insights-service", async () => {
	const { EventEmitter } = await import("node:events");
	const service = Object.assign(new EventEmitter(), {
		calls: [] as unknown[][],
		answers: {} as Record<string, unknown>,
	});
	for (const name of [
		"loadSession",
		"sendMessage",
		"clearSession",
		"listSessions",
		"createNewSession",
		"switchSession",
		"deleteSession",
		"renameSession",
		"updateSessionModelConfig",
	]) {
		Object.assign(service, {
			[name]: (...args: unknown[]) => {
				service.calls.push([name, ...args]);
				const answer = service.answers[name];
				return typeof answer === "function" ? answer(...args) : answer;
			},
		});
	}
	state.service = service;
	return { insightsService: service };
});

import { IPC_CHANNELS } from "../../../shared/constants";
import { registerInsightsHandlers } from "../insights-handlers";

let root: string;
let sent: unknown[][];
let window: unknown;
const service = () => state.service as Service;

function call(channel: string, ...args: unknown[]): Promise<Record<string, unknown>> {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`No handler for ${channel}`);
	return Promise.resolve(handler({}, ...args)) as Promise<Record<string, unknown>>;
}

function send(...args: unknown[]): Promise<unknown> {
	const listener = state.listeners.get(IPC_CHANNELS.INSIGHTS_SEND_MESSAGE);
	if (!listener) throw new Error("No listener");
	return Promise.resolve(listener({}, ...args));
}

function local(): Project {
	const folder = path.join(root, "p1");
	mkdirSync(folder, { recursive: true });
	const project = { id: "p1", path: folder, autoBuildPath: ".workpilot" };
	state.projects.set("p1", project);
	return project;
}

function remote(): Project {
	const project = { id: "s1", path: "", remote: true };
	state.projects.set("s1", project);
	return project;
}

const calls = (name: string) => service().calls.filter(([n]) => n === name).map(([, ...args]) => args);

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "insights-handlers-"));
	state.handlers.clear();
	state.listeners.clear();
	state.projects.clear();
	state.serverCalls = [];
	state.page = { model: "claude-haiku-5-5", thinkingLevel: "low" };
	service().removeAllListeners();
	service().calls = [];
	service().answers = {};
	sent = [];
	window = {
		isDestroyed: () => false,
		webContents: { isDestroyed: () => false, send: (...args: unknown[]) => sent.push(args) },
	};
	registerInsightsHandlers(() => window as never);
});

afterEach(() => {
	vi.restoreAllMocks();
	rmSync(root, { recursive: true, force: true });
});

describe("an unknown project", () => {
	it("is refused on every channel, and reported for a message", async () => {
		for (const channel of [
			IPC_CHANNELS.INSIGHTS_GET_SESSION,
			IPC_CHANNELS.INSIGHTS_CLEAR_SESSION,
			IPC_CHANNELS.INSIGHTS_CREATE_TASK,
			IPC_CHANNELS.INSIGHTS_LIST_SESSIONS,
			IPC_CHANNELS.INSIGHTS_NEW_SESSION,
			IPC_CHANNELS.INSIGHTS_SWITCH_SESSION,
			IPC_CHANNELS.INSIGHTS_DELETE_SESSION,
			IPC_CHANNELS.INSIGHTS_RENAME_SESSION,
			IPC_CHANNELS.INSIGHTS_UPDATE_MODEL_CONFIG,
		]) {
			expect(await call(channel, "nope")).toEqual({ success: false, error: "Project not found" });
		}
		await send("nope", "hello");
		expect(sent).toEqual([[IPC_CHANNELS.INSIGHTS_ERROR, "nope", "Project not found"]]);
		expect(service().calls).toEqual([]);
	});
});

describe("sessions of a local project", () => {
	it("reads, lists, creates, switches and clears through the service", async () => {
		const p = local();
		service().answers = {
			loadSession: { id: "a" },
			listSessions: [{ id: "a" }],
			createNewSession: { id: "b" },
			switchSession: { id: "a" },
		};
		expect(await call(IPC_CHANNELS.INSIGHTS_GET_SESSION, "p1")).toEqual({ success: true, data: { id: "a" } });
		expect(await call(IPC_CHANNELS.INSIGHTS_LIST_SESSIONS, "p1")).toEqual({ success: true, data: [{ id: "a" }] });
		expect(await call(IPC_CHANNELS.INSIGHTS_NEW_SESSION, "p1")).toEqual({ success: true, data: { id: "b" } });
		expect(await call(IPC_CHANNELS.INSIGHTS_SWITCH_SESSION, "p1", "a")).toEqual({
			success: true,
			data: { id: "a" },
		});
		expect(await call(IPC_CHANNELS.INSIGHTS_CLEAR_SESSION, "p1")).toEqual({ success: true });
		expect(service().calls).toEqual([
			["loadSession", "p1", p.path],
			["listSessions", p.path],
			["createNewSession", "p1", p.path],
			["switchSession", "p1", p.path, "a"],
			["clearSession", "p1", p.path],
		]);
	});

	it("says when the service could not delete, rename or reconfigure a session", async () => {
		const p = local();
		const config = { profileId: "balanced", model: "opus", thinkingLevel: "high" };
		for (const answer of [true, false]) {
			service().answers = { deleteSession: answer, renameSession: answer, updateSessionModelConfig: answer };
			const results = [
				await call(IPC_CHANNELS.INSIGHTS_DELETE_SESSION, "p1", "a"),
				await call(IPC_CHANNELS.INSIGHTS_RENAME_SESSION, "p1", "a", "Plan"),
				await call(IPC_CHANNELS.INSIGHTS_UPDATE_MODEL_CONFIG, "p1", "a", config),
			];
			expect(results).toEqual(
				answer
					? [{ success: true }, { success: true }, { success: true }]
					: [
							{ success: false, error: "Failed to delete session" },
							{ success: false, error: "Failed to rename session" },
							{ success: false, error: "Failed to update model configuration" },
						],
			);
		}
		expect(calls("deleteSession")[0]).toEqual(["p1", p.path, "a"]);
		expect(calls("renameSession")[0]).toEqual([p.path, "a", "Plan"]);
		expect(calls("updateSessionModelConfig")[0]).toEqual([p.path, "a", config]);
	});
});

describe("sessions of a server project", () => {
	it("are the server's, the page's model given to a new one", async () => {
		const s = remote();
		const config = { profileId: "fast", model: "haiku", thinkingLevel: "low" };
		const answers = [
			await call(IPC_CHANNELS.INSIGHTS_GET_SESSION, "s1"),
			await call(IPC_CHANNELS.INSIGHTS_CLEAR_SESSION, "s1"),
			await call(IPC_CHANNELS.INSIGHTS_LIST_SESSIONS, "s1"),
			await call(IPC_CHANNELS.INSIGHTS_NEW_SESSION, "s1"),
			await call(IPC_CHANNELS.INSIGHTS_SWITCH_SESSION, "s1", "a"),
			await call(IPC_CHANNELS.INSIGHTS_DELETE_SESSION, "s1", "a"),
			await call(IPC_CHANNELS.INSIGHTS_RENAME_SESSION, "s1", "a", "Plan"),
			await call(IPC_CHANNELS.INSIGHTS_UPDATE_MODEL_CONFIG, "s1", "a", config),
		];
		expect(answers.map((a) => a.data)).toEqual([
			"get",
			"clear",
			"list",
			"new",
			"switch",
			"delete",
			"rename",
			"model",
		]);
		expect(state.serverCalls).toEqual([
			["get", s],
			["clear", s],
			["list", s],
			["new", s, { profileId: "balanced", model: "haiku", thinkingLevel: "low" }],
			["switch", s, "a"],
			["delete", s, "a"],
			["rename", s, "a", "Plan"],
			["model", s, "a", config],
		]);
		expect(service().calls).toEqual([]);
	});
});

describe("INSIGHTS_SEND_MESSAGE", () => {
	it("sends the page's model and effort, overridden by the message's own choice", async () => {
		const p = local();
		state.page = { model: "claude-opus-5-5", thinkingLevel: "medium" };
		await send("p1", "What changed?");
		await send("p1", "And now?", { model: "haiku", thinkingLevel: "high" });
		state.page = { model: "some-other-model", thinkingLevel: "low" };
		await send("p1", "Again");
		expect(calls("sendMessage")).toEqual([
			["p1", p.path, "What changed?", { profileId: "balanced", model: "opus", thinkingLevel: "medium" }],
			["p1", p.path, "And now?", { profileId: "balanced", model: "haiku", thinkingLevel: "high" }],
			["p1", p.path, "Again", { profileId: "balanced", model: "sonnet", thinkingLevel: "low" }],
		]);
		expect(sent).toEqual([]);
	});

	it("reports a message the service could not send", async () => {
		local();
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		service().answers.sendMessage = async () => {
			throw new Error("no python");
		};
		await send("p1", "hi");
		service().answers.sendMessage = async () => {
			throw "spawn failed";
		};
		await send("p1", "hi");
		expect(sent).toEqual([
			[IPC_CHANNELS.INSIGHTS_ERROR, "p1", "Failed to send message: no python"],
			[IPC_CHANNELS.INSIGHTS_ERROR, "p1", "Failed to send message: spawn failed"],
		]);
	});

	it("asks the server for a server project, its answer sent on to the window", async () => {
		const s = remote();
		await send("s1", "hi", { model: "opus" });
		expect(state.serverCalls).toEqual([
			["ask", s, "hi", { profileId: "balanced", model: "opus", thinkingLevel: "low" }],
		]);
		expect(sent).toEqual([
			[IPC_CHANNELS.INSIGHTS_STREAM_CHUNK, "s1", { text: "hi" }],
			[IPC_CHANNELS.INSIGHTS_STATUS, "s1", { phase: "thinking" }],
			[IPC_CHANNELS.INSIGHTS_ERROR, "s1", "server busy"],
			[IPC_CHANNELS.INSIGHTS_SESSION_UPDATED, "s1", { id: "s" }],
		]);
	});
});

describe("INSIGHTS_CREATE_TASK", () => {
	const read = (file: string) => JSON.parse(readFileSync(file, "utf-8"));

	it("writes a backlog card after the highest spec number", async () => {
		const p = local();
		const specs = path.join(p.path, ".workpilot", "specs");
		mkdirSync(path.join(specs, "012-old"), { recursive: true });
		mkdirSync(path.join(specs, "drafts"));
		writeFileSync(path.join(specs, "099-a-file"), "");
		const result = await call(IPC_CHANNELS.INSIGHTS_CREATE_TASK, "p1", "Add a cache", "Why and how.", {
			category: "performance",
		});
		expect(result).toMatchObject({
			success: true,
			data: {
				id: "013-add-a-cache",
				specId: "013-add-a-cache",
				projectId: "p1",
				title: "Add a cache",
				description: "Why and how.",
				status: "backlog",
				metadata: { sourceType: "insights", category: "performance" },
			},
		});
		const folder = path.join(specs, "013-add-a-cache");
		expect(read(path.join(folder, "implementation_plan.json"))).toMatchObject({
			feature: "Add a cache",
			description: "Why and how.",
			status: "pending",
			phases: [],
		});
		expect(read(path.join(folder, "task_metadata.json"))).toEqual({
			sourceType: "insights",
			category: "performance",
		});
	});

	it("starts at 001 in a specs folder that holds no numbered spec", async () => {
		const p = local();
		mkdirSync(path.join(p.path, ".workpilot", "specs", "notes"), { recursive: true });
		await call(IPC_CHANNELS.INSIGHTS_CREATE_TASK, "p1", "First", "x");
		expect(readdirSync(path.join(p.path, ".workpilot", "specs")).sort()).toEqual(["001-first", "notes"]);
	});

	it("reports a card it cannot write", async () => {
		const p = local();
		writeFileSync(path.join(p.path, ".workpilot"), "a file where the folder goes");
		const result = await call(IPC_CHANNELS.INSIGHTS_CREATE_TASK, "p1", "Blocked", "x");
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/ENOTDIR|EEXIST/);
	});

	it("asks the server board for a server project's card", async () => {
		const s = remote();
		expect(await call(IPC_CHANNELS.INSIGHTS_CREATE_TASK, "s1", "Card", "Body", { priority: "high" })).toEqual({
			success: true,
			data: { id: "server-card" },
		});
		expect(state.serverCalls).toEqual([
			["card", s, "Card", "Body", { sourceType: "insights", priority: "high" }],
		]);
	});
});

describe("service events", () => {
	it("are sent on to the window", () => {
		service().emit("stream-chunk", "p1", { text: "a" });
		service().emit("status", "p1", { phase: "done" });
		service().emit("error", "p1", "boom");
		service().emit("sdk-rate-limit", { resetAt: 1 });
		service().emit("session-updated", "p1", { id: "a" });
		expect(sent).toEqual([
			[IPC_CHANNELS.INSIGHTS_STREAM_CHUNK, "p1", { text: "a" }],
			[IPC_CHANNELS.INSIGHTS_STATUS, "p1", { phase: "done" }],
			[IPC_CHANNELS.INSIGHTS_ERROR, "p1", "boom"],
			[IPC_CHANNELS.CLAUDE_SDK_RATE_LIMIT, { resetAt: 1 }],
			[IPC_CHANNELS.INSIGHTS_SESSION_UPDATED, "p1", { id: "a" }],
		]);
	});
});
