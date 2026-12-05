/**
 * @vitest-environment node
 *
 * Testing the Jira connection with the mask uses the project's stored token,
 * and only toward the instance it was saved for (security.md, S6).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS, MASKED_SECRET } from "../../../shared/constants";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;

const state = vi.hoisted(() => ({
	handlers: new Map<string, Handler>(),
	spawn: vi.fn(),
	env: {} as Record<string, string>,
}));

vi.mock("electron", () => ({
	app: { getPath: () => "/tmp", getAppPath: () => "/tmp" },
	ipcMain: {
		handle: (channel: string, handler: Handler) => state.handlers.set(channel, handler),
	},
}));

vi.mock("node:child_process", async (importOriginal) => ({
	...(await importOriginal<typeof import("node:child_process")>()),
	spawn: state.spawn,
}));

vi.mock("../../python-env-manager", () => ({ getConfiguredPythonPath: () => "python" }));
vi.mock("../../python-detector", () => ({ parsePythonCommand: (command: string) => [command, []] }));
vi.mock("../../project-store", () => ({
	projectStore: {
		getProject: (id: string) =>
			id === "p1" ? { id: "p1", path: "/repo", autoBuildPath: ".workpilot" } : undefined,
		getProjects: () => [],
	},
}));

vi.mock("../../project-env-file", () => ({ readProjectEnv: () => state.env }));

const test = (instanceUrl: unknown, apiToken = MASKED_SECRET) =>
	state.handlers.get(IPC_CHANNELS.JIRA_TEST_CONNECTION)?.(
		{},
		{ projectId: "p1", instanceUrl, email: "someone@example.com", apiToken },
	);

describe("jira:testConnection and the stored token's instance", () => {
	beforeEach(async () => {
		state.handlers.clear();
		state.spawn.mockReset();
		state.spawn.mockImplementation(() => {
			throw new Error("not run in this test");
		});
		state.env = {
			JIRA_INSTANCE_URL: "https://acme.atlassian.net",
			JIRA_API_TOKEN: "jira-test-0000",
		};
		const { registerJiraHandlers } = await import("../jira-handlers");
		registerJiraHandlers({} as Parameters<typeof registerJiraHandlers>[0], () => null);
	});

	it("refuses another instance with the mask, and never runs the check", async () => {
		for (const url of ["https://elsewhere.example.org", ""]) {
			await expect(test(url)).resolves.toEqual({
				success: false,
				error: "Enter the token again for the new address",
			});
		}
		// Not an address at all: refused before the handler runs.
		await expect(Promise.resolve().then(() => test(42))).rejects.toThrow("Invalid Jira arguments");
		expect(state.spawn).not.toHaveBeenCalled();
	});

	it("uses the stored token for its own instance", async () => {
		await test("https://acme.atlassian.net/");
		expect(state.spawn).toHaveBeenCalled();
	});

	it("sends a token typed again to the instance named", async () => {
		await test("https://elsewhere.example.org", "jira-test-1111");
		expect(state.spawn).toHaveBeenCalled();
	});

	it("lets a token saved without an instance go to the first one named", async () => {
		state.env = { JIRA_API_TOKEN: "jira-test-0000" };
		await test("https://acme.atlassian.net");
		expect(state.spawn).toHaveBeenCalled();
	});
});
