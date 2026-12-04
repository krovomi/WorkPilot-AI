/**
 * "Use from other apps" channels: the status and the registration run for a
 * local project with the backend's MCP entry, the person's config folders
 * and, when it can run without a shell, the `claude` CLI; a missing or
 * server project, Python not ready, an unknown client, an unreadable config
 * or any other failure is answered as an error.
 */
import os from "node:os";
import path from "node:path";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
type Ctx = {
	dirs: Record<string, string | undefined>;
	entry: unknown;
	projectName: string;
	claude: ((args: string[]) => Promise<{ code: number; output: string }>) | null;
};
const h = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	app: { isPackaged: false, getAppPath: () => "/app/frontend", getPath: () => "/home/me/.config" },
	project: { name: "App", path: "/work/app" } as { name: string; path: string; remote?: unknown } | undefined,
	python: "/venv/bin/python" as string | null,
	env: {} as Record<string, string | undefined>,
	windows: false,
	tool: { found: true, path: "/usr/bin/claude" } as { found: boolean; path?: string },
	shell: false,
	secure: true,
	execFile: vi.fn(),
	status: vi.fn((ctx: Ctx): unknown => ({ clients: [], ctx })),
	apply: vi.fn(async (ctx: Ctx, client: string, add: boolean): Promise<unknown> => ({ client, add, ctx })),
	buildEntry: vi.fn((python: unknown, backend: string, project: string) => ({ python, backend, project })),
}));
vi.mock("electron", () => ({
	app: h.app,
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("node:child_process", () => ({ execFile: h.execFile }));
vi.mock("../../board-mcp/service", () => ({
	applyBoardMcp: h.apply,
	boardMcpStatus: h.status,
	buildEntry: h.buildEntry,
}));
vi.mock("../../cli-tool-manager", () => ({ getToolInfo: () => h.tool }));
vi.mock("../../env-utils", () => ({ getAugmentedEnv: () => ({ PATH: "/bin" }) }));
vi.mock("../../platform", () => ({
	getEnvVar: (name: string) => h.env[name],
	isSecurePath: () => h.secure,
	isWindows: () => h.windows,
	requiresShell: () => h.shell,
}));
vi.mock("../../project-store", () => ({ projectStore: { getProject: () => h.project } }));
vi.mock("../../python-detector", () => ({ parsePythonCommand: (p: string) => [p, []] }));
vi.mock("../../python-env-manager", () => ({ pythonEnvManager: { getPythonPath: () => h.python } }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { ConfigParseError } from "../../board-mcp/clients";
import { registerBoardMcpHandlers } from "../board-mcp-handlers";

const C = IPC_CHANNELS;
const status = (projectId: unknown) => h.handlers.get(C.BOARD_MCP_STATUS)?.({}, projectId);
const apply = (...args: unknown[]) => h.handlers.get(C.BOARD_MCP_APPLY)?.({}, ...args);
const lastCtx = () => h.status.mock.calls.at(-1)?.[0] as Ctx;

beforeEach(() => {
	h.handlers.clear();
	h.status.mockClear();
	h.execFile.mockReset();
	h.app.isPackaged = false;
	h.project = { name: "App", path: "/work/app" };
	h.python = "/venv/bin/python";
	h.env = {};
	h.windows = false;
	h.tool = { found: true, path: "/usr/bin/claude" };
	h.shell = false;
	h.secure = true;
	registerBoardMcpHandlers();
});

describe("boardMcp:status", () => {
	it("reads the status with the backend's entry and the person's config folders", async () => {
		await expect(status("p1")).resolves.toMatchObject({ success: true, data: { clients: [] } });
		expect(lastCtx()).toMatchObject({
			dirs: {
				home: os.homedir(),
				appData: "/home/me/.config",
				codexHome: undefined,
				xdgConfig: undefined,
				hermesHome: undefined,
			},
			entry: {
				python: ["/venv/bin/python", []],
				backend: path.resolve("/app/frontend", "..", "backend"),
				project: "/work/app",
			},
			projectName: "App",
		});
	});

	it("finds hermes's folder from HERMES_HOME, else under the Windows local app data", async () => {
		h.env = { HERMES_HOME: "/opt/hermes", CODEX_HOME: "/c", XDG_CONFIG_HOME: "/x" };
		await status("p1");
		expect(lastCtx().dirs).toMatchObject({ hermesHome: "/opt/hermes", codexHome: "/c", xdgConfig: "/x" });
		h.env = { LOCALAPPDATA: "C:/Users/me/AppData/Local" };
		h.windows = true;
		await status("p1");
		expect(lastCtx().dirs.hermesHome).toBe(path.join("C:/Users/me/AppData/Local", "hermes"));
		h.env = {};
		await status("p1");
		expect(lastCtx().dirs.hermesHome).toBe(path.join(os.homedir(), "AppData", "Local", "hermes"));
	});

	it("uses the packaged backend once installed", async () => {
		h.app.isPackaged = true;
		const proc = process as NodeJS.Process & { resourcesPath?: string };
		const before = proc.resourcesPath;
		proc.resourcesPath = "/opt/WorkPilot/resources";
		onTestFinished(() => {
			proc.resourcesPath = before;
		});
		await status("p1");
		expect(h.buildEntry).toHaveBeenLastCalledWith(
			["/venv/bin/python", []],
			path.resolve("/opt/WorkPilot/resources", "backend"),
			"/work/app",
		);
	});

	it("runs the claude CLI without a shell, answering its exit code and output", async () => {
		await status("p1");
		const claude = lastCtx().claude;
		h.execFile
			.mockImplementationOnce((_f, _a, _o, done) => done(null, "added", ""))
			.mockImplementationOnce((_f, _a, _o, done) => done(Object.assign(new Error("x"), { code: 3 }), "", "exists"))
			.mockImplementationOnce((_f, _a, _o, done) => done(Object.assign(new Error("x"), { code: "ETIMEDOUT" }), "", ""));
		await expect(claude?.(["mcp", "add"])).resolves.toEqual({ code: 0, output: "added\n" });
		await expect(claude?.(["mcp", "add"])).resolves.toEqual({ code: 3, output: "\nexists" });
		await expect(claude?.(["mcp", "add"])).resolves.toEqual({ code: 1, output: "\n" });
		expect(h.execFile.mock.calls[0].slice(0, 3)).toEqual([
			"/usr/bin/claude",
			["mcp", "add"],
			{ encoding: "utf-8", timeout: 20_000, windowsHide: true, env: { PATH: "/bin" } },
		]);
	});

	it("leaves the claude CLI out when it is missing, needs a shell or is not in a safe place", async () => {
		for (const setup of [
			() => (h.tool = { found: false }),
			() => (h.tool = { found: true, path: undefined }),
			() => (h.shell = true),
			() => (h.secure = false),
		]) {
			setup();
			await status("p1");
			expect(lastCtx().claude).toBeNull();
		}
	});

	it("refuses a missing or server project and Python not ready, and answers a failure", async () => {
		await expect(status("")).resolves.toEqual({ success: false, error: "projectId is required" });
		await expect(status(3)).resolves.toEqual({ success: false, error: "projectId is required" });
		h.project = undefined;
		await expect(status("p1")).resolves.toEqual({ success: false, error: "Project not found" });
		h.project = { name: "S", path: "/srv", remote: { id: "s1" } };
		await expect(status("p1")).resolves.toEqual({ success: false, error: "server_project" });
		h.project = { name: "App", path: "/work/app" };
		h.python = null;
		await expect(status("p1")).resolves.toEqual({ success: false, error: "python_not_ready" });
		h.python = "/venv/bin/python";
		h.status.mockImplementationOnce(() => {
			throw new ConfigParseError("bad json");
		});
		await expect(status("p1")).resolves.toEqual({ success: false, error: "config_unreadable" });
		h.status.mockImplementationOnce(() => {
			throw new Error("EACCES");
		});
		await expect(status("p1")).resolves.toEqual({ success: false, error: "EACCES" });
	});
});

describe("boardMcp:apply", () => {
	it("registers or removes the server with a known client, refusing the others", async () => {
		await expect(apply("p1", "codex")).resolves.toMatchObject({ success: true, data: { client: "codex", add: true } });
		await expect(apply("p1", "codex", false)).resolves.toMatchObject({ data: { add: false } });
		await expect(apply("p1", "../evil", true)).resolves.toEqual({ success: false, error: "unknown client" });
		await expect(apply("", "codex", true)).resolves.toEqual({ success: false, error: "projectId is required" });
		h.apply.mockRejectedValueOnce("locked");
		await expect(apply("p1", "codex", true)).resolves.toEqual({ success: false, error: "locked" });
	});
});
