/**
 * MCP health check and connection test: an HTTP server's answer, a
 * launcher found on PATH, or a server that answers `initialize` on stdin;
 * a launcher, flag or (on Windows) shell character outside the lists is
 * refused before anything runs.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type FakeProcess, fakeProcess, type FakeRun } from "./fake-process";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = vi.hoisted(() => new Map<string, Handler>());
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => handlers.set(channel, fn) },
}));
const spawn = vi.hoisted(() => vi.fn());
vi.mock("node:child_process", () => ({ spawn }));
const platform = vi.hoisted(() => ({ windows: false }));
vi.mock("../../platform", () => ({ isWindows: () => platform.windows }));
vi.mock("../../project-store", () => ({ projectStore: { getProject: () => undefined } }));
vi.mock("../../app-logger", () => ({ appLog: { error: vi.fn() } }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { isMcpEnvSafe, registerMcpHandlers } from "../mcp-handlers";

const fetchMock = vi.fn();
const runs: FakeProcess[] = [];
function next(run: FakeRun) {
	spawn.mockImplementationOnce(() => {
		const proc = fakeProcess(run);
		runs.push(proc);
		return proc;
	});
}
async function health(server: Record<string, unknown>) {
	const out = (await handlers.get(IPC_CHANNELS.MCP_CHECK_HEALTH)?.({}, { id: "s", ...server })) as {
		data: Record<string, unknown>;
	};
	return out.data;
}
async function connect(server: Record<string, unknown>) {
	const out = (await handlers.get(IPC_CHANNELS.MCP_TEST_CONNECTION)?.({}, { id: "s", ...server })) as {
		data: Record<string, unknown>;
	};
	return out.data;
}
const response = (status: number, body: unknown = {}, statusText = "") => ({
	ok: status >= 200 && status < 300,
	status,
	statusText,
	json: async () => body,
});

beforeEach(() => {
	handlers.clear();
	spawn.mockReset();
	fetchMock.mockReset();
	runs.length = 0;
	platform.windows = false;
	vi.stubGlobal("fetch", fetchMock);
	registerMcpHandlers();
});
afterEach(() => {
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

describe("health check of an HTTP server", () => {
	it("needs a URL", async () => {
		expect(await health({ type: "http" })).toMatchObject({
			status: "unhealthy",
			message: "No URL configured",
		});
	});

	it("reads the status of a GET with the server's headers", async () => {
		fetchMock.mockResolvedValueOnce(response(200));
		expect(await health({ type: "http", url: "https://mcp.example", headers: { "X-Key": "k" } })).toMatchObject({
			status: "healthy",
			statusCode: 200,
			message: "Server is responding",
		});
		expect(fetchMock.mock.calls[0][1]).toMatchObject({
			method: "GET",
			headers: { Accept: "application/json", "X-Key": "k" },
		});
		fetchMock
			.mockResolvedValueOnce(response(401))
			.mockResolvedValueOnce(response(403))
			.mockResolvedValueOnce(response(502, {}, "Bad Gateway"));
		expect(await health({ type: "http", url: "https://mcp.example" })).toMatchObject({
			status: "needs_auth",
			message: "Authentication required",
		});
		expect(await health({ type: "http", url: "https://mcp.example" })).toMatchObject({
			status: "needs_auth",
			message: "Access forbidden",
		});
		expect(await health({ type: "http", url: "https://mcp.example" })).toMatchObject({
			status: "unhealthy",
			message: "HTTP 502: Bad Gateway",
		});
	});

	it("names a timeout, a refusal and an unknown host", async () => {
		for (const [error, message] of [
			[new Error("This operation was aborted"), "Connection timed out"],
			[new Error("connect ECONNREFUSED"), "Connection refused - server may be down"],
			[new Error("getaddrinfo ENOTFOUND"), "Server not found - check URL"],
			[new Error("socket hang up"), "socket hang up"],
			["odd", "Unknown error"],
		] as const) {
			fetchMock.mockRejectedValueOnce(error);
			expect(await health({ type: "http", url: "https://mcp.example" })).toMatchObject({
				status: "unhealthy",
				message,
			});
		}
	});
});

describe("health check of a command server", () => {
	it("needs a launcher of the list, without a path, and safe arguments", async () => {
		expect(await health({ type: "command" })).toMatchObject({ message: "No command configured" });
		expect(await health({ type: "command", command: "bash" })).toMatchObject({
			message: "Invalid command 'bash' - not in allowlist",
		});
		expect(await health({ type: "command", command: "/usr/bin/node" })).toMatchObject({
			message: "Invalid command '/usr/bin/node' - not in allowlist",
		});
		expect(await health({ type: "command", command: "node", args: ["-e", "x"] })).toMatchObject({
			message: "Args contain dangerous flags or shell metacharacters",
		});
		platform.windows = true;
		expect(await health({ type: "command", command: "npx", args: ["pkg&calc"] })).toMatchObject({
			message: "Args contain dangerous flags or shell metacharacters",
		});
		expect(spawn).not.toHaveBeenCalled();
	});

	it("looks the launcher up with which, or where on Windows", async () => {
		next({ code: 0 });
		expect(await health({ type: "command", command: "npx", args: ["server"] })).toMatchObject({
			status: "healthy",
			message: "Command 'npx' found",
		});
		expect(spawn.mock.calls[0].slice(0, 2)).toEqual(["which", ["npx"]]);
		platform.windows = true;
		next({ stdout: "C:\\npx.cmd", code: 1 });
		expect(await health({ type: "command", command: "npx", args: ["server"] })).toMatchObject({
			status: "healthy",
		});
		expect(spawn.mock.calls[1][0]).toBe("where");
	});

	it("reports a launcher not found or a lookup that fails", async () => {
		next({ code: 1 });
		expect(await health({ type: "command", command: "uvx" })).toMatchObject({
			status: "unhealthy",
			message: "Command 'uvx' not found in PATH",
		});
		next({ error: new Error("ENOENT") });
		expect(await health({ type: "command", command: "uvx" })).toMatchObject({
			status: "unhealthy",
			message: "Failed to check command 'uvx'",
		});
	});
});

describe("connection test of an HTTP server", () => {
	it("needs a URL", async () => {
		expect(await connect({ type: "http" })).toMatchObject({
			success: false,
			message: "No URL configured",
		});
	});

	it("initializes, then lists the tools", async () => {
		fetchMock
			.mockResolvedValueOnce(response(200, { result: {} }))
			.mockResolvedValueOnce(response(200, { result: { tools: [{ name: "search" }, { name: "read" }] } }));
		expect(await connect({ type: "http", url: "https://mcp.example", headers: { "X-Key": "k" } })).toMatchObject({
			success: true,
			message: "Connected successfully, 2 tools available",
			tools: ["search", "read"],
		});
		const init = JSON.parse(fetchMock.mock.calls[0][1].body);
		expect(init).toMatchObject({ method: "initialize", id: 1 });
		expect(fetchMock.mock.calls[1][1].headers).toMatchObject({ "X-Key": "k" });
		expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ method: "tools/list" });
	});

	it("connects without tools when the list is empty or refused", async () => {
		fetchMock
			.mockResolvedValueOnce(response(200, { result: {} }))
			.mockResolvedValueOnce(response(200, { result: {} }))
			.mockResolvedValueOnce(response(200, { result: {} }))
			.mockResolvedValueOnce(response(500));
		for (let i = 0; i < 2; i++) {
			expect(await connect({ type: "http", url: "https://mcp.example" })).toMatchObject({
				success: true,
				message: "Connected successfully",
				tools: [],
			});
		}
	});

	it("reports an auth failure, an HTTP error and an MCP error", async () => {
		fetchMock
			.mockResolvedValueOnce(response(401, {}, "Unauthorized"))
			.mockResolvedValueOnce(response(500, {}, "Internal"))
			.mockResolvedValueOnce(response(200, { error: { message: "bad version" } }))
			.mockResolvedValueOnce(response(200, { error: { code: -32600 } }));
		expect(await connect({ type: "http", url: "https://mcp.example" })).toMatchObject({
			message: "Authentication failed",
			error: "HTTP 401: Unauthorized",
		});
		expect(await connect({ type: "http", url: "https://mcp.example" })).toMatchObject({
			message: "Server returned error",
			error: "HTTP 500: Internal",
		});
		expect(await connect({ type: "http", url: "https://mcp.example" })).toMatchObject({
			message: "MCP error",
			error: "bad version",
		});
		expect(await connect({ type: "http", url: "https://mcp.example" })).toMatchObject({
			message: "MCP error",
			error: '{"code":-32600}',
		});
	});

	it("names a timeout, a refusal and an unknown host", async () => {
		for (const [error, message] of [
			[new Error("request timeout"), "Connection timed out"],
			[new Error("ECONNREFUSED"), "Connection refused - server may be down"],
			[new Error("ENOTFOUND"), "Server not found - check URL"],
			[new Error("TLS"), "Connection failed"],
			[0, "Connection failed"],
		] as const) {
			fetchMock.mockRejectedValueOnce(error);
			expect(await connect({ type: "http", url: "https://mcp.example" })).toMatchObject({
				success: false,
				message,
			});
		}
	});
});

describe("connection test of a command server", () => {
	it("refuses before starting anything", async () => {
		expect(await connect({ type: "command" })).toMatchObject({ message: "No command configured" });
		expect(await connect({ type: "command", command: "curl" })).toMatchObject({
			message: "Invalid command 'curl' - not in allowlist",
		});
		expect(await connect({ type: "command", command: "node", args: ["--require", "x"] })).toMatchObject({
			message: "Args contain dangerous flags or shell metacharacters",
		});
		expect(await connect({ type: "command", command: "node", env: { NODE_OPTIONS: "x" } })).toMatchObject({
			message: "Env sets a variable that changes what the launcher runs",
		});
		expect(spawn).not.toHaveBeenCalled();
	});

	it("succeeds when the server answers initialize, and stops it", async () => {
		next({
			stdout: ['{"jsonrpc":"2.0","id":0}\n{"id":1,', '"result":{}}\n'],
			hang: true,
		});
		expect(await connect({ type: "command", command: "npx", args: ["server"], env: { API_KEY: "k" } })).toMatchObject({
			success: true,
			message: "MCP server started successfully",
		});
		const [command, args, options] = spawn.mock.calls[0];
		expect([command, args]).toEqual(["npx", ["server"]]);
		expect(options).toMatchObject({ shell: false, timeout: 15000 });
		expect(options.env.API_KEY).toBe("k");
		expect(JSON.parse(runs[0].stdin.written[0])).toMatchObject({ method: "initialize" });
		expect(runs[0].signals).toEqual(["SIGTERM"]);
		runs[0].stdout.emit("data", Buffer.from('{"id":1,"result":{}}\n'));
		runs[0].finish(1);
	});

	it("runs through the shell on Windows for npx.cmd", async () => {
		platform.windows = true;
		next({ code: 0 });
		expect(await connect({ type: "command", command: "npx" })).toMatchObject({
			success: true,
			message: "Server process started",
		});
		expect(spawn.mock.calls[0][1]).toEqual([]);
		expect(spawn.mock.calls[0][2].shell).toBe(true);
	});

	it("reports an exit, with stderr, and a process that cannot start", async () => {
		next({ stdout: "starting...\n", stderr: "missing token", code: 2 });
		expect(await connect({ type: "command", command: "node", args: ["s.js"] })).toMatchObject({
			success: false,
			message: "Server exited with code 2",
			error: "missing token",
		});
		next({ code: 3 });
		expect(await connect({ type: "command", command: "node" })).toMatchObject({
			error: undefined,
		});
		next({ error: new Error("ENOENT") });
		expect(await connect({ type: "command", command: "node" })).toMatchObject({
			message: "Failed to start server",
			error: "ENOENT",
		});
		runs[2].finish(1);
	});

	it("stops a server that never answers", async () => {
		vi.useFakeTimers();
		next({ hang: true });
		const pending = connect({ type: "command", command: "uv", args: ["run", "srv"] });
		await vi.advanceTimersByTimeAsync(15000);
		expect(await pending).toMatchObject({ success: false, message: "Connection timed out" });
		expect(runs[0].signals).toEqual(["SIGTERM"]);
		runs[0].emit("error", new Error("late"));
		runs[0].finish(1);
	});
});

describe("handler errors", () => {
	it("refuses what is not a server", async () => {
		for (const channel of [IPC_CHANNELS.MCP_CHECK_HEALTH, IPC_CHANNELS.MCP_TEST_CONNECTION]) {
			await expect(handlers.get(channel)?.({}, "server")).resolves.toEqual({
				success: false,
				error: "Invalid server",
			});
		}
	});

	it("turns a crash of the check into a refusal", async () => {
		spawn.mockImplementation(() => {
			throw new Error("spawn EPERM");
		});
		await expect(
			handlers.get(IPC_CHANNELS.MCP_CHECK_HEALTH)?.({}, { id: "s", type: "command", command: "node" }),
		).resolves.toEqual({ success: false, error: "spawn EPERM" });
		await expect(
			handlers.get(IPC_CHANNELS.MCP_TEST_CONNECTION)?.({}, { id: "s", type: "command", command: "node" }),
		).resolves.toEqual({ success: false, error: "spawn EPERM" });
		spawn.mockImplementation(() => {
			throw "odd";
		});
		await expect(
			handlers.get(IPC_CHANNELS.MCP_CHECK_HEALTH)?.({}, { id: "s", type: "command", command: "node" }),
		).resolves.toEqual({ success: false, error: "Health check failed" });
		await expect(
			handlers.get(IPC_CHANNELS.MCP_TEST_CONNECTION)?.({}, { id: "s", type: "command", command: "node" }),
		).resolves.toEqual({ success: false, error: "Connection test failed" });
	});
});

describe("timeouts of an HTTP server", () => {
	function hangUntilAborted() {
		fetchMock.mockImplementationOnce(
			(_url: string, init: { signal: AbortSignal }) =>
				new Promise((_resolve, reject) => {
					init.signal.addEventListener("abort", () => reject(new Error("This operation was aborted")));
				}),
		);
	}

	it("gives up a health check after 10 s and a connection test after 30 s", async () => {
		vi.useFakeTimers();
		hangUntilAborted();
		const check = health({ type: "http", url: "https://mcp.example" });
		await vi.advanceTimersByTimeAsync(10000);
		expect(await check).toMatchObject({ message: "Connection timed out" });
		hangUntilAborted();
		const test = connect({ type: "http", url: "https://mcp.example" });
		await vi.advanceTimersByTimeAsync(30000);
		expect(await test).toMatchObject({ message: "Connection timed out" });
	});
});

describe("isMcpEnvSafe", () => {
	it("refuses what is not a small map of plain names", () => {
		expect(isMcpEnvSafe(undefined)).toBe(true);
		expect(isMcpEnvSafe({ API_KEY: "k" })).toBe(true);
		for (const env of [null, [], "A=1"]) {
			expect(isMcpEnvSafe(env as never)).toBe(false);
		}
		const many = Object.fromEntries(Array.from({ length: 33 }, (_, i) => [`V${i}`, "x"]));
		expect(isMcpEnvSafe(many)).toBe(false);
	});
});
