/**
 * @vitest-environment node
 *
 * The GitHub Copilot channels hand the renderer the service's views, in
 * which a token is the mask: the environment the Python process would get
 * included (security.md, S6).
 */
import { describe, expect, it, vi } from "vitest";
import { MASKED_SECRET } from "../../../shared/constants";

const world = vi.hoisted(() => ({
	handlers: new Map<string, (...args: unknown[]) => unknown>(),
	env: {} as Record<string, string>,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: (channel: string, handler: (...args: unknown[]) => unknown) =>
			world.handlers.set(channel, handler),
	},
}));
vi.mock("../../services/github-copilot-service", () => ({
	gitHubCopilotService: { getEnvironmentVariables: () => world.env },
}));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerGitHubCopilotHandlers } from "../github-copilot-handlers";

registerGitHubCopilotHandlers();
const getEnv = () => world.handlers.get(IPC_CHANNELS.GITHUB_COPILOT_GET_ENV)?.({});

describe("GITHUB_COPILOT_GET_ENV", () => {
	it("names the token without its value", () => {
		world.env = { GITHUB_TOKEN: "ghp_saved0000", GITHUB_USERNAME: "octo" }; // pragma: allowlist secret
		expect(getEnv()).toEqual({ GITHUB_TOKEN: MASKED_SECRET, GITHUB_USERNAME: "octo" });
	});

	it("passes an environment without a token as it is", () => {
		world.env = { GITHUB_USERNAME: "octo" };
		expect(getEnv()).toEqual({ GITHUB_USERNAME: "octo" });
	});
});
