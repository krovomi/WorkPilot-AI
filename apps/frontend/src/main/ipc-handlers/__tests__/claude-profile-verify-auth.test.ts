/**
 * CLAUDE_PROFILE_VERIFY_AUTH answers the renderer with the verdict and the
 * account name, as its preload type says, and nothing else it read on disk.
 */

import path from "node:path";
import { beforeEach, describe, expect, it, vi } from "vitest";

type IpcHandler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const handlers = new Map<string, IpcHandler>();

const files = vi.hoisted(() => new Map<string, string>());
const profile = vi.hoisted(() => ({
	id: "p1",
	configDir: "/home/user/.claude-p1",
	isAuthenticated: false,
	email: undefined as string | undefined,
}));

vi.mock("electron", () => ({
	ipcMain: {
		handle: vi.fn((channel: string, handler: IpcHandler) => {
			handlers.set(channel, handler);
		}),
	},
}));

vi.mock("node:fs", () => {
	const existsSync = vi.fn((p: string) => files.has(p));
	const readFileSync = vi.fn((p: string) => {
		const content = files.get(p);
		if (content === undefined) throw new Error(`ENOENT: ${p}`);
		return content;
	});
	const promises = { readdir: vi.fn(async () => []) };
	return {
		default: { existsSync, readFileSync, promises },
		existsSync,
		readFileSync,
		promises,
	};
});

vi.mock("node:fs/promises", () => ({
	mkdir: vi.fn(async () => undefined),
	rename: vi.fn(async () => undefined),
	unlink: vi.fn(async () => undefined),
}));

vi.mock("node:os", () => ({
	default: { homedir: () => "/home/user" },
	homedir: () => "/home/user",
}));

vi.mock("../../claude-profile-manager", () => ({
	getClaudeProfileManager: () => ({
		getProfile: (id: string) => (id === profile.id ? profile : undefined),
		saveProfile: vi.fn(),
	}),
}));

vi.mock("../../claude-profile/credential-utils", () => ({
	clearKeychainCache: vi.fn(),
	getCredentialsFromKeychain: vi.fn(() => ({ token: null, email: null })),
	updateProfileSubscriptionMetadata: vi.fn(),
}));

vi.mock("../../claude-profile/usage-monitor", () => ({
	getUsageMonitor: () => ({ clearProfileUsageCache: vi.fn() }),
}));

vi.mock("../../cli-tool-manager", () => ({
	clearToolCache: vi.fn(),
	updateToolConfig: vi.fn(),
	getToolInfo: vi.fn(),
	getClaudeDetectionPaths: vi.fn(() => ({
		homebrewPaths: [],
		platformPaths: [],
		nvmVersionsDir: "",
	})),
	sortNvmVersionDirs: vi.fn(() => []),
}));

vi.mock("../../settings-utils", () => ({
	readSettingsFile: vi.fn(() => ({})),
	writeSettingsFile: vi.fn(),
}));

vi.mock("../../utils/config-path-validator", () => ({
	isValidConfigDir: vi.fn(() => true),
}));

vi.mock("../../platform", () => ({
	isLinux: () => true,
	isMacOS: () => false,
	isWindows: () => false,
}));

import { IPC_CHANNELS } from "../../../shared/constants";
import { registerClaudeCodeHandlers } from "../claude-code-handlers";

const FAKE_ACCESS = "sk-ant-oat01-test-0000"; // pragma: allowlist secret
const FAKE_REFRESH = "sk-ant-ort01-test-0000"; // pragma: allowlist secret

async function verify(): Promise<unknown> {
	const handler = handlers.get(IPC_CHANNELS.CLAUDE_PROFILE_VERIFY_AUTH);
	if (!handler) throw new Error("CLAUDE_PROFILE_VERIFY_AUTH not registered");
	return handler({}, profile.id);
}

describe("CLAUDE_PROFILE_VERIFY_AUTH", () => {
	beforeEach(() => {
		files.clear();
		handlers.clear();
		registerClaudeCodeHandlers();
	});

	it("answers the account of .claude.json without its tokens", async () => {
		files.set(
			path.join(profile.configDir, ".claude.json"),
			JSON.stringify({
				oauthAccount: {
					emailAddress: "dev@example.test",
					accessToken: FAKE_ACCESS,
					refreshToken: FAKE_REFRESH,
				},
			}),
		);

		const result = await verify();

		expect(result).toEqual({
			success: true,
			data: { authenticated: true, email: "dev@example.test" },
		});
		expect(JSON.stringify(result)).not.toContain("test-0000");
	});

	it("answers the verdict of .credentials.json without its tokens", async () => {
		files.set(
			path.join(profile.configDir, ".credentials.json"),
			JSON.stringify({
				claudeAiOauth: { accessToken: FAKE_ACCESS, refreshToken: FAKE_REFRESH },
			}),
		);

		const result = await verify();

		expect(result).toMatchObject({
			success: true,
			data: { authenticated: true },
		});
		expect(Object.keys((result as { data: object }).data).sort()).toEqual([
			"authenticated",
			"email",
		]);
		expect(JSON.stringify(result)).not.toContain("test-0000");
	});

	it("does not log what it read", async () => {
		const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
		files.set(
			path.join(profile.configDir, ".credentials.json"),
			JSON.stringify({ accessToken: FAKE_ACCESS, refreshToken: FAKE_REFRESH }),
		);

		await verify();

		const logged = JSON.stringify(warn.mock.calls);
		warn.mockRestore();
		expect(logged).not.toContain("test-0000");
	});

	it("answers not authenticated when nothing is on disk", async () => {
		await expect(verify()).resolves.toEqual({
			success: true,
			data: { authenticated: false, email: undefined },
		});
	});
});
