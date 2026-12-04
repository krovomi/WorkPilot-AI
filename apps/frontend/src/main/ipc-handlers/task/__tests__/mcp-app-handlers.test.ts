/**
 * @vitest-environment node
 *
 * The MCP App views of a task over IPC: the renderer names a task and a view
 * id, the views are read from the task's own spec folder on disk, and an
 * opened view is served by token until it is closed.
 */

import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../../shared/constants";

const state = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	projects: [] as unknown[],
	tasks: [] as unknown[],
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, fn: (...args: unknown[]) => unknown) =>
			state.handlers.set(channel, fn),
	},
}));
vi.mock("../../../project-store", () => ({
	projectStore: {
		getProjects: () => state.projects,
		getTasks: () => state.tasks,
	},
}));
vi.mock("../../../worktree-paths", () => ({ findTaskWorktree: () => null }));

import { _resetMcpAppViews, serveMcpAppRequest } from "../../../mcp-apps/view-protocol";
import { parseMcpAppViewEvent, registerMcpAppHandlers } from "../mcp-app-handlers";

const VIEW = "0123456789abcdef";
const OLDER = "fedcba9876543210";
let root: string;
let viewsDir: string;

function call(channel: string, ...args: unknown[]) {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return handler({}, ...args) as Promise<{ success: boolean; data?: unknown; error?: string }>;
}

function writeView(viewId: string, createdAt: number, ui: Record<string, unknown> = {}) {
	writeFileSync(
		path.join(viewsDir, `${viewId}.json`),
		JSON.stringify({
			viewId,
			server: "charts",
			tool: "plot",
			resourceUri: "ui://charts/plot",
			html: "<p>chart</p>",
			ui,
			toolInput: { series: 2 },
			toolResult: { ok: true },
			createdAt,
		}),
		"utf-8",
	);
}

beforeEach(() => {
	root = mkdtempSync(path.join(tmpdir(), "mcp-app-handlers-"));
	const project = { id: "p-1", path: path.join(root, "shop"), autoBuildPath: ".workpilot" };
	viewsDir = path.join(project.path, ".workpilot", "specs", "001-chart", "mcp-apps");
	mkdirSync(viewsDir, { recursive: true });
	state.projects = [project];
	state.tasks = [{ id: "task-1", specId: "001-chart" }];
	state.handlers.clear();
	_resetMcpAppViews();
	registerMcpAppHandlers();
});

afterEach(() => {
	rmSync(root, { recursive: true, force: true });
});

describe("the views of a task", () => {
	it("are listed newest first from the task's spec folder", async () => {
		writeView(OLDER, 100);
		writeView(VIEW, 200);
		const listed = await call(IPC_CHANNELS.TASK_MCP_APPS_LIST, "task-1");
		expect(listed.success).toBe(true);
		expect((listed.data as Array<{ viewId: string }>).map((v) => v.viewId)).toEqual([VIEW, OLDER]);
	});

	it("are refused for a task the app does not know, or a task id that is not a string", async () => {
		for (const taskId of ["nope", "", 42]) {
			expect(await call(IPC_CHANNELS.TASK_MCP_APPS_LIST, taskId)).toEqual({
				success: false,
				error: "Task not found",
			});
			expect(await call(IPC_CHANNELS.TASK_MCP_APP_OPEN, taskId, VIEW)).toEqual({
				success: false,
				error: "Task not found",
			});
		}
	});

	it("open by id into a served frame, and close by token", async () => {
		writeView(VIEW, 200, { prefersBorder: true });
		const opened = await call(IPC_CHANNELS.TASK_MCP_APP_OPEN, "task-1", VIEW);
		expect(opened.success).toBe(true);
		const data = opened.data as Record<string, unknown>;
		expect(data).toMatchObject({
			viewId: VIEW,
			server: "charts",
			tool: "plot",
			createdAt: 200,
			toolInput: { series: 2 },
			toolResult: { ok: true },
			prefersBorder: true,
		});
		expect(data.url).toBe(`workpilot-mcp-app://${data.token}/`);
		expect(serveMcpAppRequest("GET", data.url as string).status).toBe(200);

		expect(await call(IPC_CHANNELS.TASK_MCP_APP_CLOSE, data.token)).toEqual({ success: true });
		expect(serveMcpAppRequest("GET", data.url as string).status).not.toBe(200);
	});

	it("open without a border unless the view asks for one, and refuse an unknown view", async () => {
		writeView(VIEW, 200);
		const opened = await call(IPC_CHANNELS.TASK_MCP_APP_OPEN, "task-1", VIEW);
		expect((opened.data as { prefersBorder: boolean }).prefersBorder).toBe(false);

		for (const viewId of [OLDER, "../../secrets", 7]) {
			expect(await call(IPC_CHANNELS.TASK_MCP_APP_OPEN, "task-1", viewId)).toEqual({
				success: false,
				error: "View not found",
			});
		}
	});
});

describe("the view event of a build", () => {
	it("is read when well formed, and dropped otherwise", () => {
		expect(
			parseMcpAppViewEvent({ mcpApp: { viewId: VIEW, server: "charts", tool: "plot" } }),
		).toEqual({ viewId: VIEW, server: "charts", tool: "plot" });
		expect(parseMcpAppViewEvent({ mcpApp: { viewId: "../x", server: "charts", tool: "plot" } })).toBeNull();
		expect(parseMcpAppViewEvent(null)).toBeNull();
	});
});
