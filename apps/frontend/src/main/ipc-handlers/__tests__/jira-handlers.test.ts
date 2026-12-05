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
	accounts: new Map<string, Record<string, unknown>>(),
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
vi.mock("../../forge/forge-accounts", () => ({
	forgeAccountStore: () => ({
		get: (id: string) => state.accounts.get(id),
		tokenOf: (id: string) => (state.accounts.has(id) && id !== "acc-empty" ? `token-of-${id}` : undefined),
	}),
}));
vi.mock("../../updater/path-resolver", () => ({
	getEffectiveSourcePath: () => "/app/backend",
}));
vi.mock("../../utils/connectors-path", () => ({
	connectorsRoot: () => "/app",
}));
vi.mock("../../python-env-manager", () => ({
	getConfiguredPythonPath: () => "/venv/bin/python",
}));
vi.mock("../../python-detector", () => ({
	parsePythonCommand: (command: string) => [command, ["-I"]],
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
	state.env = { ...CONFIGURED };
	state.envThrows = false;
	state.projects.clear();
	state.accounts.clear();
	state.accounts.set("acc-dc", {
		id: "acc-dc",
		forge: "jira",
		label: "Corp",
		host: "https://jira.corp.example",
		deployment: "datacenter",
		hasToken: true,
	});
	state.accounts.set("acc-gl", { id: "acc-gl", forge: "gitlab", label: "GL", host: "https://gitlab.com", hasToken: true });
	state.projects.set("p1", { id: "p1", path: "/work/repo", autoBuildPath: ".workpilot" });
	state.projects.set("bare", { id: "bare", path: "/work/bare", autoBuildPath: "" });
	registerJiraHandlers({} as Parameters<typeof registerJiraHandlers>[0], () => null);
});

/** The values the runner received: operation, then parameters. */
const runnerCall = (index = 0) => {
	const [command, args, options] = state.spawn.mock.calls[index];
	return { command, args: args as string[], options, operation: args[3], params: JSON.parse(args[4]) };
};

describe("jira:checkConnection", () => {
	it("refuses an unknown project", async () => {
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "nope")).resolves.toEqual({
			success: false,
			error: "Project not found",
		});
	});

	it("says not configured without credentials, an env file, or a readable one", async () => {
		const notConfigured = { success: true, data: { connected: false, error: "JIRA_NOT_CONFIGURED" } };
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "bare")).resolves.toEqual(notConfigured);
		state.envThrows = true;
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual(notConfigured);
		state.envThrows = false;
		state.env = { JIRA_INSTANCE_URL: CONFIGURED.JIRA_INSTANCE_URL };
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual(notConfigured);
		state.env = {};
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual(notConfigured);
		expect(state.spawn).not.toHaveBeenCalled();
	});

	it("needs the e-mail on Jira Cloud only: Data Center reads the personal access token alone", async () => {
		const notConfigured = { success: true, data: { connected: false, error: "JIRA_NOT_CONFIGURED" } };
		state.env = { ...CONFIGURED, JIRA_EMAIL: "" };
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual(notConfigured);
		state.env = { ...CONFIGURED, JIRA_EMAIL: "", JIRA_DEPLOYMENT: "cloud", JIRA_INSTANCE_URL: "https://jira.example.com" };
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual(notConfigured);
		expect(state.spawn).not.toHaveBeenCalled();

		state.env = { ...CONFIGURED, JIRA_EMAIL: "", JIRA_INSTANCE_URL: "https://jira.example.com" };
		connectorAnswers({ stdout: JSON.stringify({ data: { projectKey: "WP" } }) });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toMatchObject({
			data: { connected: true },
		});
		expect(runnerCall().options.env).toMatchObject({ JIRA_DEPLOYMENT: "auto", JIRA_URL: "https://jira.example.com" });
		expect(runnerCall().options.env.JIRA_EMAIL).toBeUndefined();
	});

	it("reads Jira with the saved account the project names", async () => {
		state.env = { JIRA_ACCOUNT_ID: "acc-dc", JIRA_PROJECT_KEY: "OPS" };
		connectorAnswers({ stdout: JSON.stringify({ data: { projectKey: "OPS" } }) });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toMatchObject({
			data: { connected: true, instanceUrl: "https://jira.corp.example" },
		});
		expect(runnerCall().options.env).toMatchObject({
			JIRA_URL: "https://jira.corp.example",
			JIRA_API_TOKEN: "token-of-acc-dc",
			JIRA_DEPLOYMENT: "datacenter",
		});
	});

	it("passes the stored deployment, and reads an unknown one as automatic", async () => {
		state.env = { ...CONFIGURED, JIRA_DEPLOYMENT: "datacenter" };
		connectorAnswers({ stdout: JSON.stringify({ data: {} }) });
		await call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1");
		expect(runnerCall(0).options.env.JIRA_DEPLOYMENT).toBe("datacenter");
		state.env = { ...CONFIGURED, JIRA_DEPLOYMENT: "mainframe" };
		connectorAnswers({ stdout: JSON.stringify({ data: {} }) });
		await call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1");
		expect(runnerCall(1).options.env.JIRA_DEPLOYMENT).toBe("auto");
	});

	it("runs the backend runner with WorkPilot's Python, values as arguments, credentials in the environment", async () => {
		connectorAnswers({ stdout: JSON.stringify({ data: { projectKey: "WP" } }) });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: true, instanceUrl: CONFIGURED.JIRA_INSTANCE_URL, projectKey: "WP" },
		});
		const { command, args, options, operation, params } = runnerCall();
		expect(command).toBe("/venv/bin/python");
		expect(args[0]).toBe("-I");
		expect(args[1]).toMatch(/runners[\\/]jira[\\/]connector_call\.py$/);
		expect(args[2]).toBe("/app");
		expect(operation).toBe("test_connection");
		expect(params).toEqual({});
		expect(args.join(" ")).not.toContain(CONFIGURED.JIRA_API_TOKEN);
		expect(options.cwd).toMatch(/repo[\\/]\.workpilot$/);
		expect(options.env).toMatchObject({
			JIRA_URL: CONFIGURED.JIRA_INSTANCE_URL,
			JIRA_EMAIL: CONFIGURED.JIRA_EMAIL,
			JIRA_API_TOKEN: CONFIGURED.JIRA_API_TOKEN,
			JIRA_PROJECT_KEY: "WP",
			PYTHONIOENCODING: "utf-8",
		});
	});

	it("leaves out a project key the project does not set", async () => {
		state.env = { ...CONFIGURED, JIRA_PROJECT_KEY: "" };
		connectorAnswers({ stdout: JSON.stringify({ data: {} }) });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: true, instanceUrl: CONFIGURED.JIRA_INSTANCE_URL, projectKey: undefined },
		});
		expect(runnerCall().options.env.JIRA_PROJECT_KEY).toBeUndefined();
	});

	it("passes a code the screen knows, and anything else as it was worded", async () => {
		connectorAnswers({ stdout: JSON.stringify({ error: "401", code: "JIRA_AUTH_FAILED" }), code: 1 });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "JIRA_AUTH_FAILED" },
		});
		connectorAnswers({ stdout: JSON.stringify({ error: "Jira says no", code: "JIRA_API_ERROR" }), code: 1 });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "Jira says no" },
		});
		connectorAnswers({ stdout: '{"error":"bad"}', code: 1 });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "bad" },
		});
		connectorAnswers({ stderr: "Traceback", stdout: "noise", code: 1 });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "Traceback\nnoise" },
		});
		connectorAnswers({ code: 2 });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "Process exited with code 2" },
		});
		connectorAnswers({ stdout: "null", code: 0 });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "null" },
		});
		connectorAnswers({ error: new Error("spawn ENOENT") });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toEqual({
			success: true,
			data: { connected: false, error: "JIRA_PYTHON_UNAVAILABLE" },
		});
	});

	it("reads the last line as the answer, after anything printed before it", async () => {
		connectorAnswers({ stdout: `a warning\n${JSON.stringify({ data: { projectKey: "WP" } })}` });
		await expect(call(IPC_CHANNELS.JIRA_CHECK_CONNECTION, "p1")).resolves.toMatchObject({
			data: { connected: true },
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
	it("refuses an unknown or unconfigured project, or one without a key", async () => {
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES, "nope")).resolves.toEqual({
			success: false,
			error: "Project not found",
		});
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES, "bare")).resolves.toEqual({
			success: false,
			error: "JIRA_NOT_CONFIGURED",
		});
		state.env = { ...CONFIGURED, JIRA_PROJECT_KEY: "" };
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES, "p1")).resolves.toEqual({
			success: false,
			error: "JIRA_PROJECT_KEY_REQUIRED",
		});
		expect(state.spawn).not.toHaveBeenCalled();
	});

	it("lists the project's issues, 100 by default", async () => {
		const items = [{ id: "WP-1", title: "Login" }];
		connectorAnswers({ stdout: JSON.stringify({ data: items }) });
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES, "p1")).resolves.toEqual({ success: true, data: items });
		expect(runnerCall()).toMatchObject({
			operation: "list_issues",
			params: { project_key: "WP", max_results: 100 },
		});
		connectorAnswers({ stdout: JSON.stringify({ data: [] }) });
		await call(IPC_CHANNELS.JIRA_GET_ISSUES, "p1", 5);
		expect(runnerCall(1).params.max_results).toBe(5);
	});

	it("returns the connector's error", async () => {
		connectorAnswers({ stdout: JSON.stringify({ error: "x", code: "JIRA_PROJECT_NOT_FOUND" }), code: 1 });
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES, "p1")).resolves.toEqual({
			success: false,
			error: "JIRA_PROJECT_NOT_FOUND",
		});
		state.spawn.mockImplementationOnce(() => {
			throw 7;
		});
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES, "p1")).resolves.toEqual({ success: false, error: "7" });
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
			error: "JIRA_NOT_CONFIGURED",
		});
	});

	it("asks the connector for that key and returns the issue", async () => {
		connectorAnswers({ stdout: JSON.stringify({ data: { id: "WP-7" } }) });
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUE, "p1", "WP-7")).resolves.toEqual({
			success: true,
			data: { id: "WP-7" },
		});
		expect(runnerCall()).toMatchObject({ operation: "get_issue", params: { issue_key: "WP-7" } });
	});

	it("returns the connector's error", async () => {
		connectorAnswers({ stdout: JSON.stringify({ error: "x", code: "JIRA_ISSUE_NOT_FOUND" }), code: 1 });
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUE, "p1", "WP-404")).resolves.toEqual({
			success: false,
			error: "JIRA_ISSUE_NOT_FOUND",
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
			error: "JIRA_NOT_CONFIGURED",
		});
		expect(state.spawn).not.toHaveBeenCalled();
	});

	it("has the runner download the images with the project's credentials", async () => {
		connectorAnswers({
			stdout: JSON.stringify({
				data: [{ filename: "shot.png", mimeType: "image/png", size: 3, data: "UE5H" }],
			}),
		});
		const result = (await call(IPC_CHANNELS.JIRA_GET_ATTACHMENTS, "p1", "WP-1")) as {
			success: boolean;
			data: { filename: string; mimeType: string; data: string }[];
		};
		expect(result.success).toBe(true);
		expect(result.data).toEqual([
			expect.objectContaining({ filename: "WP-1-shot.png", mimeType: "image/png", data: "UE5H" }),
		]);
		const { operation, params, options } = runnerCall();
		expect(operation).toBe("get_image_attachments");
		expect(params).toEqual({ issue_key: "WP-1" });
		expect(options.env.JIRA_API_TOKEN).toBe(CONFIGURED.JIRA_API_TOKEN);
	});

	it("imports without images when the runner fails", async () => {
		connectorAnswers({ stdout: JSON.stringify({ error: "down", code: "JIRA_UNREACHABLE" }), code: 1 });
		await expect(call(IPC_CHANNELS.JIRA_GET_ATTACHMENTS, "p1", "WP-1")).resolves.toEqual({
			success: true,
			data: [],
		});
	});
});

describe("jira:testConnection", () => {
	const fields = { instanceUrl: "https://new.atlassian.net", email: "a@b.test", apiToken: "typed" };

	it("tests what the screen holds, its project key included, from the project's folder", async () => {
		connectorAnswers({ stdout: JSON.stringify({ data: { projectKey: "NEW" } }) });
		await expect(
			call(IPC_CHANNELS.JIRA_TEST_CONNECTION, { ...fields, projectId: "p1", projectKey: "new" }),
		).resolves.toEqual({
			success: true,
			data: { connected: true, instanceUrl: fields.instanceUrl, projectKey: "NEW" },
		});
		const { options, operation } = runnerCall();
		expect(operation).toBe("test_connection");
		expect(options.cwd).toMatch(/repo[\\/]\.workpilot$/);
		expect(options.env).toMatchObject({
			JIRA_URL: fields.instanceUrl,
			JIRA_API_TOKEN: "typed",
			JIRA_PROJECT_KEY: "new",
		});
	});

	it("keeps the stored key when the screen sends none, and none when it sends an empty one", async () => {
		connectorAnswers({ stdout: JSON.stringify({ data: {} }) });
		await call(IPC_CHANNELS.JIRA_TEST_CONNECTION, { ...fields, projectId: "p1" });
		expect(runnerCall().options.env.JIRA_PROJECT_KEY).toBe("WP");
		connectorAnswers({ stdout: JSON.stringify({ data: {} }) });
		await call(IPC_CHANNELS.JIRA_TEST_CONNECTION, { ...fields, projectId: "p1", projectKey: "" });
		expect(runnerCall(1).options.env.JIRA_PROJECT_KEY).toBeUndefined();
	});

	it("tests Data Center without an e-mail, and refuses a test without an address", async () => {
		connectorAnswers({ stdout: JSON.stringify({ data: {} }) });
		await expect(
			call(IPC_CHANNELS.JIRA_TEST_CONNECTION, {
				instanceUrl: "https://jira.example.com",
				email: "",
				apiToken: "pat",
				projectId: "bare",
			}),
		).resolves.toMatchObject({ data: { connected: true } });
		expect(runnerCall().options.env.JIRA_EMAIL).toBeUndefined();
		expect(runnerCall().options.cwd).toMatch(/bare$/);
		await expect(
			call(IPC_CHANNELS.JIRA_TEST_CONNECTION, { instanceUrl: "", email: "", apiToken: "pat" }),
		).resolves.toEqual({ success: false, error: "JIRA_NOT_CONFIGURED" });
	});

	it("tests a saved Jira account the screen picked, with the key the screen shows", async () => {
		connectorAnswers({ stdout: JSON.stringify({ data: { projectKey: "OPS" } }) });
		await expect(
			call(IPC_CHANNELS.JIRA_TEST_CONNECTION, {
				instanceUrl: "",
				email: "",
				apiToken: "",
				projectId: "p1",
				projectKey: "ops",
				accountId: "acc-dc",
			}),
		).resolves.toEqual({
			success: true,
			data: { connected: true, instanceUrl: "https://jira.corp.example", projectKey: "OPS" },
		});
		expect(runnerCall().options.env).toMatchObject({
			JIRA_URL: "https://jira.corp.example",
			JIRA_API_TOKEN: "token-of-acc-dc",
			JIRA_DEPLOYMENT: "datacenter",
			JIRA_PROJECT_KEY: "ops",
		});
		expect(runnerCall().options.env.JIRA_EMAIL).toBeUndefined();
		connectorAnswers({ stdout: JSON.stringify({ data: {} }) });
		await call(IPC_CHANNELS.JIRA_TEST_CONNECTION, { instanceUrl: "", email: "", apiToken: "", accountId: "acc-dc" });
		expect(runnerCall(1).options.env.JIRA_PROJECT_KEY).toBeUndefined();
		// An account without a token (not decryptable now) is not a configuration.
		state.accounts.set("acc-empty", { id: "acc-empty", forge: "jira", label: "E", host: "https://e.test" });
		for (const accountId of ["gone", "acc-gl", "acc-empty"]) {
			await expect(
				call(IPC_CHANNELS.JIRA_TEST_CONNECTION, { instanceUrl: "", email: "", apiToken: "", accountId }),
			).resolves.toEqual({ success: false, error: "JIRA_NOT_CONFIGURED" });
		}
	});

	it("keeps the project's own token behind the mask, never its account's", async () => {
		state.env = { ...CONFIGURED, JIRA_ACCOUNT_ID: "acc-dc" };
		connectorAnswers({ stdout: JSON.stringify({ data: {} }) });
		await call(IPC_CHANNELS.JIRA_TEST_CONNECTION, {
			instanceUrl: CONFIGURED.JIRA_INSTANCE_URL,
			email: CONFIGURED.JIRA_EMAIL,
			apiToken: "",
			projectId: "p1",
		});
		expect(runnerCall().options.env.JIRA_API_TOKEN).toBe(CONFIGURED.JIRA_API_TOKEN);
	});

	it("tests the deployment the screen chose, the stored one otherwise", async () => {
		state.env = { ...CONFIGURED, JIRA_DEPLOYMENT: "cloud" };
		connectorAnswers({ stdout: JSON.stringify({ data: {} }) });
		await call(IPC_CHANNELS.JIRA_TEST_CONNECTION, { ...fields, projectId: "p1", deployment: "datacenter" });
		expect(runnerCall(0).options.env.JIRA_DEPLOYMENT).toBe("datacenter");
		connectorAnswers({ stdout: JSON.stringify({ data: {} }) });
		await call(IPC_CHANNELS.JIRA_TEST_CONNECTION, { ...fields, projectId: "p1" });
		expect(runnerCall(1).options.env.JIRA_DEPLOYMENT).toBe("cloud");
	});

	it("reports a failure as data", async () => {
		connectorAnswers({ stdout: JSON.stringify({ error: "x", code: "JIRA_UNREACHABLE" }), code: 1 });
		await expect(call(IPC_CHANNELS.JIRA_TEST_CONNECTION, fields)).resolves.toEqual({
			success: true,
			data: { connected: false, error: "JIRA_UNREACHABLE" },
		});
		expect(runnerCall().options.cwd).toBe(process.cwd());
	});
});

describe("jira:listStatuses", () => {
	const screen = {
		instanceUrl: CONFIGURED.JIRA_INSTANCE_URL,
		email: CONFIGURED.JIRA_EMAIL,
		apiToken: "••••",
		projectId: "p1",
	};

	it("reads the project's statuses with what the screen holds, the stored token behind the mask", async () => {
		const statuses = [{ id: "3", name: "In Review", category: "indeterminate" }];
		connectorAnswers({ stdout: JSON.stringify({ data: statuses }) });
		await expect(call(IPC_CHANNELS.JIRA_LIST_STATUSES, { ...screen, projectKey: "shop" })).resolves.toEqual({
			success: true,
			data: statuses,
		});
		const { operation, params, options } = runnerCall();
		expect(operation).toBe("list_statuses");
		expect(params).toEqual({ project_key: "shop" });
		expect(options.env.JIRA_API_TOKEN).toBe(CONFIGURED.JIRA_API_TOKEN);
	});

	it("reads them with the saved Jira account the screen names", async () => {
		connectorAnswers({ stdout: JSON.stringify({ data: [] }) });
		await expect(
			call(IPC_CHANNELS.JIRA_LIST_STATUSES, {
				instanceUrl: "",
				email: "",
				apiToken: "",
				projectId: "p1",
				projectKey: "ops",
				accountId: "acc-dc",
			}),
		).resolves.toEqual({ success: true, data: [] });
		expect(runnerCall().options.env).toMatchObject({
			JIRA_URL: "https://jira.corp.example",
			JIRA_API_TOKEN: "token-of-acc-dc",
		});
		await expect(
			call(IPC_CHANNELS.JIRA_LIST_STATUSES, { instanceUrl: "", email: "", apiToken: "", projectKey: "ops", accountId: "gone" }),
		).resolves.toEqual({ success: false, error: "JIRA_NOT_CONFIGURED" });
	});

	it("needs a project key and a complete configuration", async () => {
		await expect(call(IPC_CHANNELS.JIRA_LIST_STATUSES, { ...screen, projectKey: "" })).resolves.toEqual({
			success: false,
			error: "JIRA_PROJECT_KEY_REQUIRED",
		});
		await expect(
			call(IPC_CHANNELS.JIRA_LIST_STATUSES, { instanceUrl: "", email: "", apiToken: "t", projectKey: "WP" }),
		).resolves.toEqual({ success: false, error: "JIRA_NOT_CONFIGURED" });
		expect(state.spawn).not.toHaveBeenCalled();
	});

	it("never sends the stored token to another address", async () => {
		await expect(
			call(IPC_CHANNELS.JIRA_LIST_STATUSES, { ...screen, instanceUrl: "https://elsewhere.example" }),
		).resolves.toMatchObject({ success: false });
		expect(state.spawn).not.toHaveBeenCalled();
	});

	it("passes Jira's refusal as its code", async () => {
		connectorAnswers({ stdout: JSON.stringify({ error: "x", code: "JIRA_AUTH_FAILED" }), code: 1 });
		await expect(call(IPC_CHANNELS.JIRA_LIST_STATUSES, screen)).resolves.toEqual({
			success: false,
			error: "JIRA_AUTH_FAILED",
		});
	});
});

describe("jira:searchIssues", () => {
	it("refuses an unconfigured project or one without a key", async () => {
		await expect(call(IPC_CHANNELS.JIRA_SEARCH_ISSUES, "bare", {})).resolves.toEqual({
			success: false,
			error: "JIRA_NOT_CONFIGURED",
		});
		state.env = { ...CONFIGURED, JIRA_PROJECT_KEY: "" };
		await expect(call(IPC_CHANNELS.JIRA_SEARCH_ISSUES, "p1", {})).resolves.toEqual({
			success: false,
			error: "JIRA_PROJECT_KEY_REQUIRED",
		});
		await expect(call(IPC_CHANNELS.JIRA_SEARCH_ISSUES, "nope", {})).resolves.toEqual({
			success: false,
			error: "Project not found",
		});
		expect(state.spawn).not.toHaveBeenCalled();
	});

	it("passes the search to the runner, which writes the JQL", async () => {
		const page = { items: [{ id: "WP-1" }], next: "n" };
		connectorAnswers({ stdout: JSON.stringify({ data: page }) });
		await expect(
			call(IPC_CHANNELS.JIRA_SEARCH_ISSUES, "p1", {
				text: "login",
				jql: "labels = a",
				mine: true,
				currentSprint: true,
				openOnly: true,
				types: ["Bug"],
				statuses: ["Done"],
				cursor: "c1",
				maxResults: 50,
			}),
		).resolves.toEqual({ success: true, data: page });
		expect(runnerCall()).toMatchObject({
			operation: "search_issues",
			params: {
				project_key: "WP",
				text: "login",
				jql: "labels = a",
				mine: true,
				current_sprint: true,
				open_only: true,
				types: ["Bug"],
				statuses: ["Done"],
				cursor: "c1",
				max_results: 50,
			},
		});
	});

	it("returns the connector's error", async () => {
		connectorAnswers({ stdout: JSON.stringify({ error: "x", code: "JIRA_INVALID_QUERY" }), code: 1 });
		await expect(call(IPC_CHANNELS.JIRA_SEARCH_ISSUES, "p1", {})).resolves.toEqual({
			success: false,
			error: "JIRA_INVALID_QUERY",
		});
	});
});

describe("jira:getIssuesByKey", () => {
	it("reads the issues again by key", async () => {
		const answer = { items: [{ id: "WP-1" }], missing: ["WP-2"] };
		connectorAnswers({ stdout: JSON.stringify({ data: answer }) });
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES_BY_KEY, "p1", ["WP-1", "WP-2"])).resolves.toEqual({
			success: true,
			data: answer,
		});
		expect(runnerCall()).toMatchObject({ operation: "get_issues", params: { issue_keys: ["WP-1", "WP-2"] } });
	});

	it("refuses an unconfigured project", async () => {
		await expect(call(IPC_CHANNELS.JIRA_GET_ISSUES_BY_KEY, "bare", ["WP-1"])).resolves.toEqual({
			success: false,
			error: "JIRA_NOT_CONFIGURED",
		});
	});
});

describe("jira:getProjectMeta", () => {
	it("reads the project's types and statuses", async () => {
		const meta = { issueTypes: [{ id: "1", name: "Bug" }], statuses: [] };
		connectorAnswers({ stdout: JSON.stringify({ data: meta }) });
		await expect(call(IPC_CHANNELS.JIRA_GET_PROJECT_META, "p1")).resolves.toEqual({ success: true, data: meta });
		expect(runnerCall()).toMatchObject({ operation: "project_meta", params: { project_key: "WP" } });
	});

	it("needs a project key", async () => {
		state.env = { ...CONFIGURED, JIRA_PROJECT_KEY: "" };
		await expect(call(IPC_CHANNELS.JIRA_GET_PROJECT_META, "p1")).resolves.toEqual({
			success: false,
			error: "JIRA_PROJECT_KEY_REQUIRED",
		});
	});
});
