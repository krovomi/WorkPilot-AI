/**
 * @vitest-environment node
 *
 * Jira: the project's credentials come from its `.workpilot/.env` and reach
 * the connector through the environment only; the connector's answer, its
 * error and its exit code each become a plain result.
 */
import { EventEmitter } from "node:events";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	spawn: vi.fn(),
	env: {} as Record<string, string>,
	envThrows: false,
	projects: new Map<string, Record<string, unknown>>(),
	images: vi.fn(async () => [{ id: "img" }]),
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: Handler) =>
			state.handlers.set(channel, handler),
	},
}));
vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	spawn: state.spawn,
}));
vi.mock("../../project-store", () => ({
	projectStore: { getProject: (id: string) => state.projects.get(id) },
}));
vi.mock("../../project-env-file", () => ({
	readProjectEnv: () => {
		if (state.envThrows) throw new Error("unreadable");
		return state.env;
	},
}));
vi.mock("../shared/jira-attachments", () => ({
	downloadJiraImageAttachments: state.images,
}));
vi.mock("../../updater/path-resolver", () => ({
	getEffectiveSourcePath: () => "/app/backend",
}));
vi.mock("../../utils/connectors-path", () => ({
	connectorsRoot: () => "/app",
}));

import { registerJiraHandlers } from "../jira-handlers";

const CONFIGURED = {
	JIRA_INSTANCE_URL: "https://example.atlassian.net",
	JIRA_EMAIL: "someone@example.com",
	JIRA_API_TOKEN: "jira-test-0000", // pragma: allowlist secret
	JIRA_PROJECT_KEY: "WP",
};

/** One run of the connector: what it prints, then how it exits. */
function connectorAnswers(out: {
	stdout?: string;
	stderr?: string;
	code?: number;
	error?: Error;
}) {
	state.spawn.mockImplementationOnce(() => {
		const proc = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
		});
		setTimeout(() => {
			if (out.error) {
				proc.emit("error", out.error);
				return;
			}
			if (out.stdout) proc.stdout.emit("data", Buffer.from(out.stdout));
			if (out.stderr) proc.stderr.emit("data", Buffer.from(out.stderr));
			proc.emit("close", out.code ?? 0);
		}, 0);
		return proc;
	});
}

function call(channel: string, ...args: unknown[]) {
	const handler = state.handlers.get(channel);
	if (!handler) throw new Error(`no handler for ${channel}`);
	return handler({}, ...args);
}

beforeEach(() => {
	state.handlers.clear();
	state.spawn.mockReset();
	state.images.mockClear();
	state.env = { ...CONFIGURED };
	state.envThrows = false;
	state.projects.clear();
	state.projects.set("p1", { id: "p1", path: "/work/repo", autoBuildPath: ".workpilot" });
	state.projects.set("bare", { id: "bare", path: "/work/bare", autoBuildPath: "" });
	registerJiraHandlers({} as Parameters<typeof registerJiraHandlers>[0], () => null);
});

describe("jira:checkConnection", () => {
	it("refuses an unknown project", async () => {
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "nope")).resolves.toEqual({
			success: false,
			error: "Project not found",
		});
	});

	it("says not configured without credentials, an env file, or a readable one", async () => {
		const notConfigured = {
			success: true,
			data: { connected: false, error: "Jira not configured" },
		};
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "bare")).resolves.toEqual(
			notConfigured,
		);
		state.envThrows = true;
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual(
			notConfigured,
		);
		state.envThrows = false;
		state.env = { JIRA_INSTANCE_URL: CONFIGURED.JIRA_INSTANCE_URL };
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual(
			notConfigured,
		);
		state.env = {};
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual(
			notConfigured,
		);
		expect(state.spawn).not.toHaveBeenCalled();
	});

	it("runs the connector in the project's folder with the credentials in its environment", async () => {
		connectorAnswers({ stdout: JSON.stringify({ data: { user: "me" } }) });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: {
				connected: true,
				instanceUrl: CONFIGURED.JIRA_INSTANCE_URL,
				projectKey: "WP",
			},
		});
		const [command, args, options] = state.spawn.mock.calls[0];
		expect(command).toBe("python");
		expect(args[0]).toBe("-c");
		expect(args[1]).toContain("operation = 'test_connection'");
		expect(args[1]).not.toContain(CONFIGURED.JIRA_API_TOKEN);
		expect(options.cwd).toMatch(/repo[\\/]\.workpilot$/);
		expect(options.env).toMatchObject({
			JIRA_URL: CONFIGURED.JIRA_INSTANCE_URL,
			JIRA_EMAIL: CONFIGURED.JIRA_EMAIL,
			JIRA_API_TOKEN: CONFIGURED.JIRA_API_TOKEN,
			JIRA_PROJECT_KEY: "WP",
		});
	});

	it("leaves out a project key the project does not set", async () => {
		state.env = { ...CONFIGURED, JIRA_PROJECT_KEY: "" };
		connectorAnswers({ stdout: JSON.stringify({ data: {} }) });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: true, instanceUrl: CONFIGURED.JIRA_INSTANCE_URL, projectKey: undefined },
		});
		expect(state.spawn.mock.calls[0][2].env.JIRA_PROJECT_KEY).toBeUndefined();
	});

	it("reports the connector's refusal, its crash and an unparsable answer", async () => {
		state.env = { ...CONFIGURED, JIRA_PROJECT_KEY: "" };
		connectorAnswers({ stdout: JSON.stringify({ error: "401 Unauthorized" }) });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "401 Unauthorized" },
		});
		connectorAnswers({ stdout: '{"error":"bad"}', stderr: "Traceback", code: 1 });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: 'Traceback\n{"error":"bad"}' },
		});
		connectorAnswers({ code: 2 });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "Process exited with code 2" },
		});
		connectorAnswers({ stdout: "not json" });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "Failed to parse response: not json" },
		});
		connectorAnswers({ error: new Error("spawn python ENOENT") });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "spawn python ENOENT" },
		});
	});

	it("reports a value thrown that is not an error", async () => {
		state.spawn.mockImplementationOnce(() => {
			throw "no python";
		});
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "no python" },
		});
	});
});

describe("jira:getIssues", () => {
	it("refuses an unknown or unconfigured project", async () => {
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES, "nope")).resolves.toEqual({
			success: false,
			error: "Project not found",
		});
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES, "bare")).resolves.toEqual({
			success: false,
			error: "Jira not configured for this project",
		});
	});

	it("lists the project's issues, 100 by default", async () => {
		const items = [{ id: "WP-1", title: "Login" }];
		connectorAnswers({ stdout: JSON.stringify({ data: items }) });
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES, "p1")).resolves.toEqual({
			success: true,
			data: items,
		});
		expect(state.spawn.mock.calls[0][1][1]).toContain(
			'params = {"project_key":"WP","max_results":100}',
		);
		connectorAnswers({ stdout: JSON.stringify({ data: [] }) });
		await call(IPC_CHANNELS.JIRA_GET_ISSUES, "p1", 5);
		expect(state.spawn.mock.calls[1][1][1]).toContain('"max_results":5');
	});

	it("returns the connector's error", async () => {
		state.env = { ...CONFIGURED, JIRA_PROJECT_KEY: "" };
		connectorAnswers({ stdout: JSON.stringify({ error: "Jira project key is required" }) });
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES, "p1")).resolves.toEqual({
			success: false,
			error: "Jira project key is required",
		});
		state.spawn.mockImplementationOnce(() => {
			throw 7;
		});
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES, "p1")).resolves.toEqual({
			success: false,
			error: "7",
		});
	});
});

describe("jira:getIssue", () => {
	it("refuses an unknown or unconfigured project", async () => {
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUE, "nope", "WP-1")).resolves.toEqual({
			success: false,
			error: "Project not found",
		});
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUE, "bare", "WP-1")).resolves.toEqual({
			success: false,
			error: "Jira not configured for this project",
		});
	});

	it("asks the connector for that key and returns the issue", async () => {
		connectorAnswers({ stdout: JSON.stringify({ data: { id: "WP-7" } }) });
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUE, "p1", "WP-7")).resolves.toEqual({
			success: true,
			data: { id: "WP-7" },
		});
		expect(state.spawn.mock.calls[0][1][1]).toContain('params = {"issue_key":"WP-7"}');
	});

	it("returns the connector's error", async () => {
		state.env = { ...CONFIGURED, JIRA_PROJECT_KEY: "" };
		connectorAnswers({ stdout: JSON.stringify({ error: "Issue does not exist" }) });
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUE, "p1", "WP-404")).resolves.toEqual({
			success: false,
			error: "Issue does not exist",
		});
		state.spawn.mockImplementationOnce(() => {
			throw "gone";
		});
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUE, "p1", "WP-1")).resolves.toEqual({
			success: false,
			error: "gone",
		});
	});
});

describe("jira:getAttachments", () => {
	it("refuses an unknown or unconfigured project", async () => {
		await expect(call(IPC_CHANNELS.JIRA_GET_ATTACHMENTS, "nope", "WP-1")).resolves.toEqual({
			success: false,
			error: "Project not found",
		});
		await expect(call(IPC_CHANNELS.JIRA_GET_ATTACHMENTS, "bare", "WP-1")).resolves.toEqual({
			success: false,
			error: "Jira not configured for this project",
		});
		expect(state.images).not.toHaveBeenCalled();
	});

	it("downloads the images in the main process with the project's credentials", async () => {
		await expect(call(IPC_CHANNELS.JIRA_GET_ATTACHMENTS, "p1", "WP-1")).resolves.toEqual({
			success: true,
			data: [{ id: "img" }],
		});
		expect(state.images).toHaveBeenCalledWith(
			{
				instanceUrl: CONFIGURED.JIRA_INSTANCE_URL,
				email: CONFIGURED.JIRA_EMAIL,
				apiToken: CONFIGURED.JIRA_API_TOKEN,
			},
			"WP-1",
		);
	});
});
