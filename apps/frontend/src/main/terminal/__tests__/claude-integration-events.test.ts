// @vitest-environment node
/**
 * What the terminal does with Claude's own output (rate limit, login,
 * onboarding, session id, exit) and the resume / profile-switch flows.
 * The output parser is the real one: each case feeds the text Claude prints.
 */
import type * as pty from "@lydell/node-pty";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IPC_CHANNELS } from "../../../shared/constants";
import type { TerminalProcess } from "../types";

const platform = vi.hoisted(() => ({ windows: false }));
vi.mock("../../platform", () => ({
	isWindows: () => platform.windows,
}));

const cli = vi.hoisted(() => ({
	sync: vi.fn(),
	async: vi.fn(),
}));
vi.mock("../../claude-cli-utils", () => ({
	getClaudeCliInvocation: cli.sync,
	getClaudeCliInvocationAsync: cli.async,
}));

const pm = vi.hoisted(() => ({
	getProfile: vi.fn(),
	getActiveProfile: vi.fn(),
	recordRateLimitEvent: vi.fn(),
	getAutoSwitchSettings: vi.fn(),
	getBestAvailableProfile: vi.fn(),
	saveProfile: vi.fn(),
	hasValidAuth: vi.fn(),
	isProfileMigrated: vi.fn(),
	clearMigratedProfile: vi.fn(),
	setActiveProfile: vi.fn(),
	markProfileUsed: vi.fn(),
	getProfileToken: vi.fn(),
}));
vi.mock("../../claude-profile-manager", () => ({
	getClaudeProfileManager: () => pm,
	initializeClaudeProfileManager: async () => pm,
}));

const creds = vi.hoisted(() => ({
	clearKeychainCache: vi.fn(),
	getFullCredentialsFromKeychain: vi.fn(),
	updateProfileSubscriptionMetadata: vi.fn(),
	getEmailFromConfigDir: vi.fn(),
}));
vi.mock("../../claude-profile/credential-utils", () => ({
	clearKeychainCache: creds.clearKeychainCache,
	getFullCredentialsFromKeychain: creds.getFullCredentialsFromKeychain,
	updateProfileSubscriptionMetadata: creds.updateProfileSubscriptionMetadata,
}));
vi.mock("../../claude-profile/profile-utils", () => ({
	getEmailFromConfigDir: creds.getEmailFromConfigDir,
}));

const usage = vi.hoisted(() => ({
	monitor: null as null | {
		clearAuthFailedProfile: ReturnType<typeof vi.fn>;
		checkNow: ReturnType<typeof vi.fn>;
	},
	throwOnGet: false,
}));
vi.mock("../../claude-profile/usage-monitor", () => ({
	getUsageMonitor: () => {
		if (usage.throwOnGet) throw new Error("monitor not ready");
		return usage.monitor;
	},
}));

const session = vi.hoisted(() => ({
	persistSession: vi.fn(),
	persistSessionAsync: vi.fn(),
	releaseSessionId: vi.fn(),
	updateClaudeSessionId: vi.fn(),
}));
vi.mock("../session-handler", () => session);

const writeToPty = vi.hoisted(() => vi.fn());
vi.mock("../pty-manager", () => ({ writeToPty }));

const files = vi.hoisted(() => ({
	writeFileSync: vi.fn(),
	writeFile: vi.fn(async () => undefined),
}));
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	return {
		...actual,
		writeFileSync: files.writeFileSync,
		promises: { ...actual.promises, writeFile: files.writeFile },
	};
});

import {
	handleClaudeExit,
	handleClaudeSessionId,
	handleOAuthToken,
	handleOnboardingComplete,
	handleRateLimit,
	invokeClaude,
	invokeClaudeAsync,
	resumeClaude,
	resumeClaudeAsync,
	switchClaudeProfile,
} from "../claude-integration-handler";

const AUTH_ID = "claude-login-work-1737298800000";
const TOKEN = "sk-ant-oat01-abcdefghijklmnop_qrstuv";

function makeTerminal(overrides: Partial<TerminalProcess> = {}): TerminalProcess {
	return {
		id: "term-1",
		pty: { write: vi.fn() } as unknown as pty.IPty,
		outputBuffer: "",
		isClaudeMode: false,
		title: "Terminal 1",
		cwd: "/work/project",
		projectPath: "/work/project",
		...overrides,
	};
}

function makeWindow() {
	const send = vi.fn();
	return { win: { webContents: { send } } as never, send };
}

function sent(send: ReturnType<typeof vi.fn>, channel: string) {
	return send.mock.calls.filter((c) => c[0] === channel).map((c) => c[1]);
}

function workProfile(overrides: Record<string, unknown> = {}) {
	return {
		id: "work",
		name: "Work",
		configDir: "/home/me/.claude-profiles/work",
		isDefault: false,
		...overrides,
	} as Record<string, unknown>;
}

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	vi.clearAllMocks();
	for (const fn of Object.values(pm)) fn.mockReset();
	platform.windows = false;
	usage.monitor = null;
	usage.throwOnGet = false;
	pm.getAutoSwitchSettings.mockReturnValue({
		enabled: false,
		autoSwitchOnRateLimit: false,
	});
	pm.recordRateLimitEvent.mockReturnValue({ type: "session" });
	creds.getFullCredentialsFromKeychain.mockReturnValue({
		token: null,
		email: null,
	});
	creds.getEmailFromConfigDir.mockReturnValue(null);
	cli.sync.mockReturnValue({ command: "/usr/bin/claude", env: { PATH: "" } });
	cli.async.mockResolvedValue({
		command: "/usr/bin/claude",
		env: { PATH: "" },
	});
	warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	error = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.useRealTimers();
	warn.mockRestore();
	error.mockRestore();
});

function logged(spy: ReturnType<typeof vi.spyOn>): string {
	return JSON.stringify(spy.mock.calls);
}

describe("handleRateLimit", () => {
	const LIMIT = "Limit reached · resets 5pm (Europe/Paris)";

	it("ignores output without a rate limit message", () => {
		const { win, send } = makeWindow();
		handleRateLimit(makeTerminal(), "hello", new Map(), () => win, vi.fn());
		expect(pm.recordRateLimitEvent).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	it("records the limit, tells the window once per reset time, and suggests a profile", () => {
		pm.getBestAvailableProfile.mockReturnValue({ id: "alt", name: "Alt" });
		const { win, send } = makeWindow();
		const seen = new Map<string, string>();
		const terminal = makeTerminal({ claudeProfileId: "work" });
		const switchProfile = vi.fn(async () => undefined);

		handleRateLimit(terminal, LIMIT, seen, () => win, switchProfile);
		handleRateLimit(terminal, LIMIT, seen, () => win, switchProfile);

		expect(pm.recordRateLimitEvent).toHaveBeenCalledTimes(1);
		expect(pm.recordRateLimitEvent).toHaveBeenCalledWith(
			"work",
			"5pm (Europe/Paris)",
		);
		const events = sent(send, IPC_CHANNELS.TERMINAL_RATE_LIMIT);
		expect(events).toHaveLength(1);
		expect(events[0]).toMatchObject({
			terminalId: "term-1",
			resetTime: "5pm (Europe/Paris)",
			profileId: "work",
			suggestedProfileId: "alt",
			suggestedProfileName: "Alt",
			autoSwitchEnabled: false,
		});
		expect(switchProfile).not.toHaveBeenCalled();
	});

	it("switches to the best profile when auto-switch is on, and survives a failed switch", async () => {
		pm.getAutoSwitchSettings.mockReturnValue({
			enabled: true,
			autoSwitchOnRateLimit: true,
		});
		pm.getBestAvailableProfile.mockReturnValue({ id: "alt", name: "Alt" });
		pm.recordRateLimitEvent.mockImplementation(() => {
			throw new Error("disk full");
		});
		const switchProfile = vi.fn(async () => {
			throw new Error("switch failed");
		});

		handleRateLimit(makeTerminal(), LIMIT, new Map(), () => null, switchProfile);
		await vi.waitFor(() =>
			expect(logged(error)).toContain("Auto-switch failed"),
		);

		expect(pm.recordRateLimitEvent).toHaveBeenCalledWith(
			"default",
			"5pm (Europe/Paris)",
		);
		expect(switchProfile).toHaveBeenCalledWith("term-1", "alt");
		expect(logged(error)).toContain("Failed to record rate limit event");
	});

	it("reports a completed auto-switch", async () => {
		pm.getAutoSwitchSettings.mockReturnValue({
			enabled: true,
			autoSwitchOnRateLimit: true,
		});
		pm.getBestAvailableProfile.mockReturnValue({ id: "alt", name: "Alt" });
		const switchProfile = vi.fn(async () => undefined);
		handleRateLimit(makeTerminal(), LIMIT, new Map(), () => null, switchProfile);
		await vi.waitFor(() =>
			expect(logged(warn)).toContain("Auto-switch completed"),
		);
	});
});

describe("handleOAuthToken — login success in an auth terminal", () => {
	const LOGIN = "Login successful";

	it("does nothing for a profile that no longer exists", () => {
		pm.getProfile.mockReturnValue(undefined);
		const { win, send } = makeWindow();
		handleOAuthToken(makeTerminal({ id: AUTH_ID }), LOGIN, () => win);
		expect(pm.getProfile).toHaveBeenCalledWith("work");
		expect(pm.saveProfile).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	it("stops on a keychain access error without saving", () => {
		pm.getProfile.mockReturnValue(workProfile());
		creds.getFullCredentialsFromKeychain.mockReturnValue({
			token: null,
			email: null,
			error: "locked",
		});
		const { win, send } = makeWindow();
		handleOAuthToken(makeTerminal({ id: AUTH_ID }), LOGIN, () => win);
		expect(creds.clearKeychainCache).toHaveBeenCalledWith(
			"/home/me/.claude-profiles/work",
		);
		expect(pm.saveProfile).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});

	it("marks the profile authenticated with the config file email, never storing the token", () => {
		const profile = workProfile();
		pm.getProfile.mockReturnValue(profile);
		creds.getFullCredentialsFromKeychain.mockReturnValue({
			token: TOKEN,
			email: null,
			expiresAt: 123,
		});
		creds.getEmailFromConfigDir.mockReturnValue("real.user@example.com");
		const terminal = makeTerminal({
			id: AUTH_ID,
			outputBuffer: "Logged in as typo.user@example.com",
		});
		const { win, send } = makeWindow();

		handleOAuthToken(terminal, LOGIN, () => win);

		expect(profile.email).toBe("real.user@example.com");
		expect(profile.isAuthenticated).toBe(true);
		expect(profile).not.toHaveProperty("oauthToken");
		expect(pm.saveProfile).toHaveBeenCalledWith(profile);
		expect(creds.updateProfileSubscriptionMetadata).toHaveBeenCalledWith(
			profile,
			expect.objectContaining({ token: TOKEN }),
		);
		expect(terminal.awaitingOnboardingComplete).toBe(true);
		expect(sent(send, IPC_CHANNELS.TERMINAL_OAUTH_TOKEN)[0]).toMatchObject({
			terminalId: AUTH_ID,
			profileId: "work",
			email: "typo.user@example.com",
			success: true,
			needsOnboarding: true,
		});
		// Emails are masked in the logs, and the token never appears in full.
		const logs = logged(warn);
		expect(logs).toContain("t***@e***.com");
		expect(logs).toContain("r***@e***.com");
		expect(logs).not.toContain("real.user@example.com");
		expect(logs).not.toContain(TOKEN);
	});

	it("falls back to the config file email when neither output nor keychain has one", () => {
		const profile = workProfile();
		pm.getProfile.mockReturnValue(profile);
		creds.getFullCredentialsFromKeychain.mockReturnValue({
			token: TOKEN,
			email: null,
		});
		creds.getEmailFromConfigDir.mockReturnValue("nobody");
		handleOAuthToken(makeTerminal({ id: AUTH_ID }), LOGIN, () => null);
		expect(profile.email).toBe("nobody");
		expect(logged(warn)).toContain("n***");
	});

	it("keeps the keychain email when the config file has none", () => {
		const profile = workProfile({ email: "old@example.com" });
		pm.getProfile.mockReturnValue(profile);
		creds.getFullCredentialsFromKeychain.mockReturnValue({
			token: TOKEN,
			email: "kc@example.com",
		});
		const { win, send } = makeWindow();
		handleOAuthToken(makeTerminal({ id: AUTH_ID }), LOGIN, () => win);
		expect(profile.email).toBe("kc@example.com");
		expect(sent(send, IPC_CHANNELS.TERMINAL_OAUTH_TOKEN)[0]).toMatchObject({
			email: "kc@example.com",
		});
	});

	it("leaves the email alone when no source has one", () => {
		const profile = workProfile();
		pm.getProfile.mockReturnValue(profile);
		creds.getFullCredentialsFromKeychain.mockReturnValue({
			token: TOKEN,
			email: null,
		});
		creds.getEmailFromConfigDir.mockReturnValue("same@example.com");
		const terminal = makeTerminal({
			id: AUTH_ID,
			outputBuffer: "Logged in as same@example.com",
		});
		handleOAuthToken(terminal, LOGIN, () => null);
		expect(profile.email).toBe("same@example.com");
		expect(logged(warn)).not.toContain("differs from config file");
	});

	it("asks for onboarding when the config dir already holds credentials", () => {
		pm.getProfile.mockReturnValue(workProfile({ email: "w@example.com" }));
		pm.hasValidAuth.mockReturnValue(true);
		const terminal = makeTerminal({ id: AUTH_ID });
		const { win, send } = makeWindow();
		handleOAuthToken(terminal, LOGIN, () => win);
		expect(pm.hasValidAuth).toHaveBeenCalledWith("work");
		expect(terminal.awaitingOnboardingComplete).toBe(true);
		expect(sent(send, IPC_CHANNELS.TERMINAL_OAUTH_TOKEN)[0]).toMatchObject({
			profileId: "work",
			email: "w@example.com",
			needsOnboarding: true,
		});
		expect(pm.saveProfile).not.toHaveBeenCalled();
	});

	it("only waits for onboarding when there is no window to tell", () => {
		pm.getProfile.mockReturnValue(workProfile());
		pm.hasValidAuth.mockReturnValue(true);
		const terminal = makeTerminal({ id: AUTH_ID });
		handleOAuthToken(terminal, LOGIN, () => null);
		expect(terminal.awaitingOnboardingComplete).toBe(true);
	});

	it("reports nothing when the login left no credentials anywhere", () => {
		pm.getProfile.mockReturnValue(workProfile());
		pm.hasValidAuth.mockReturnValue(false);
		const terminal = makeTerminal({ id: AUTH_ID });
		const { win, send } = makeWindow();
		handleOAuthToken(terminal, LOGIN, () => win);
		expect(terminal.awaitingOnboardingComplete).toBeUndefined();
		expect(send).not.toHaveBeenCalled();
	});

	it("does not treat a login message in an ordinary terminal as a profile login", () => {
		const { win, send } = makeWindow();
		handleOAuthToken(makeTerminal({ id: "term-9" }), LOGIN, () => win);
		expect(pm.getProfile).not.toHaveBeenCalled();
		expect(send).not.toHaveBeenCalled();
	});
});

describe("handleOAuthToken — token printed in the output (legacy)", () => {
	it("ignores output without a token", () => {
		handleOAuthToken(makeTerminal({ id: AUTH_ID }), "nothing", () => null);
		expect(pm.getProfile).not.toHaveBeenCalled();
	});

	it("updates the auth terminal's profile from the config file email", () => {
		const profile = workProfile();
		pm.getProfile.mockReturnValue(profile);
		creds.getEmailFromConfigDir.mockReturnValue("cfg@example.com");
		const { win, send } = makeWindow();
		handleOAuthToken(
			makeTerminal({ id: AUTH_ID, outputBuffer: "email: out@example.com" }),
			TOKEN,
			() => win,
		);
		expect(profile.email).toBe("cfg@example.com");
		expect(profile.isAuthenticated).toBe(true);
		expect(profile).not.toHaveProperty("oauthToken");
		expect(creds.updateProfileSubscriptionMetadata).toHaveBeenCalledWith(
			profile,
			"/home/me/.claude-profiles/work",
		);
		expect(creds.clearKeychainCache).toHaveBeenCalledWith(
			"/home/me/.claude-profiles/work",
		);
		expect(sent(send, IPC_CHANNELS.TERMINAL_OAUTH_TOKEN)[0]).toMatchObject({
			profileId: "work",
			email: "cfg@example.com",
			success: true,
		});
		expect(logged(warn)).not.toContain(TOKEN);
	});

	it("uses the config file email when the output has none", () => {
		const profile = workProfile();
		pm.getProfile.mockReturnValue(profile);
		creds.getEmailFromConfigDir.mockReturnValue("me@localhost");
		handleOAuthToken(makeTerminal({ id: AUTH_ID }), TOKEN, () => null);
		expect(profile.email).toBe("me@localhost");
		expect(logged(warn)).toContain("m***@l***");
	});

	it("keeps the profile without an email when nothing names one", () => {
		const profile = workProfile();
		pm.getProfile.mockReturnValue(profile);
		handleOAuthToken(makeTerminal({ id: AUTH_ID }), TOKEN, () => null);
		expect(profile).not.toHaveProperty("email");
		expect(pm.saveProfile).toHaveBeenCalledWith(profile);
	});

	it("reports nothing for an auth terminal whose profile is gone", () => {
		pm.getProfile.mockReturnValue(undefined);
		const { win, send } = makeWindow();
		handleOAuthToken(makeTerminal({ id: AUTH_ID }), TOKEN, () => win);
		expect(send).not.toHaveBeenCalled();
		expect(logged(error)).toContain("Profile not found for OAuth token");
	});

	it("tells the window when no profile is active in an ordinary terminal", () => {
		pm.getActiveProfile.mockReturnValue(undefined);
		const { win, send } = makeWindow();
		handleOAuthToken(makeTerminal(), TOKEN, () => win);
		expect(sent(send, IPC_CHANNELS.TERMINAL_OAUTH_TOKEN)[0]).toMatchObject({
			profileId: undefined,
			success: false,
			message: "No active profile found",
		});
	});

	it("handles a missing active profile without a window", () => {
		pm.getActiveProfile.mockReturnValue(undefined);
		expect(() => handleOAuthToken(makeTerminal(), TOKEN, () => null)).not.toThrow();
	});

	it("updates the active profile, preferring the config file email", () => {
		const active = workProfile({ id: "main", name: "Main" });
		pm.getActiveProfile.mockReturnValue(active);
		creds.getEmailFromConfigDir.mockReturnValue("cfg@example.com");
		const { win, send } = makeWindow();
		handleOAuthToken(
			makeTerminal({ outputBuffer: "Authenticated as out@example.com" }),
			TOKEN,
			() => win,
		);
		expect(active.email).toBe("cfg@example.com");
		expect(active.isAuthenticated).toBe(true);
		expect(pm.saveProfile).toHaveBeenCalledWith(active);
		expect(sent(send, IPC_CHANNELS.TERMINAL_OAUTH_TOKEN)[0]).toMatchObject({
			profileId: "main",
			email: "cfg@example.com",
			success: true,
		});
	});

	it("fills the active profile email from the config file, or leaves it unset", () => {
		const active = workProfile({ id: "main" });
		pm.getActiveProfile.mockReturnValue(active);
		creds.getEmailFromConfigDir.mockReturnValueOnce("cfg@example.com");
		handleOAuthToken(makeTerminal(), TOKEN, () => null);
		expect(active.email).toBe("cfg@example.com");

		const bare = workProfile({ id: "bare" });
		pm.getActiveProfile.mockReturnValue(bare);
		handleOAuthToken(makeTerminal(), TOKEN, () => null);
		expect(bare).not.toHaveProperty("email");
	});

	it("keeps the output email when it matches the config file", () => {
		const active = workProfile({ id: "main" });
		pm.getActiveProfile.mockReturnValue(active);
		creds.getEmailFromConfigDir.mockReturnValue("same@example.com");
		handleOAuthToken(
			makeTerminal({ outputBuffer: "Logged in as same@example.com" }),
			TOKEN,
			() => null,
		);
		expect(active.email).toBe("same@example.com");
		expect(logged(warn)).not.toContain("differs from config file");
	});

	it("keeps the output email for an auth terminal when it matches the config file", () => {
		const profile = workProfile();
		pm.getProfile.mockReturnValue(profile);
		creds.getEmailFromConfigDir.mockReturnValue("same@example.com");
		handleOAuthToken(
			makeTerminal({ id: AUTH_ID, outputBuffer: "email: same@example.com" }),
			TOKEN,
			() => null,
		);
		expect(profile.email).toBe("same@example.com");
	});
});

describe("handleOnboardingComplete", () => {
	const WELCOME = "Welcome back Leub! user@example.com's Organization";

	it("does nothing unless the terminal waits for onboarding", () => {
		const { win, send } = makeWindow();
		handleOnboardingComplete(makeTerminal({ id: AUTH_ID }), WELCOME, () => win);
		expect(send).not.toHaveBeenCalled();
	});

	it("keeps waiting while the welcome screen has not appeared", () => {
		const terminal = makeTerminal({
			id: AUTH_ID,
			awaitingOnboardingComplete: true,
		});
		handleOnboardingComplete(terminal, "loading…", () => null);
		expect(terminal.awaitingOnboardingComplete).toBe(true);
	});

	it("saves the welcome-screen email, switches to the profile and checks usage", () => {
		vi.useFakeTimers();
		const monitor = { clearAuthFailedProfile: vi.fn(), checkNow: vi.fn() };
		usage.monitor = monitor;
		const profile = workProfile();
		pm.getProfile.mockReturnValue(profile);
		pm.isProfileMigrated.mockReturnValue(true);
		pm.getActiveProfile.mockReturnValue({ id: "other" });
		creds.getEmailFromConfigDir.mockReturnValue("user@example.com");
		const terminal = makeTerminal({
			id: AUTH_ID,
			awaitingOnboardingComplete: true,
		});
		const { win, send } = makeWindow();

		handleOnboardingComplete(terminal, WELCOME, () => win);

		expect(terminal.awaitingOnboardingComplete).toBe(false);
		expect(profile.email).toBe("user@example.com");
		expect(pm.saveProfile).toHaveBeenCalledWith(profile);
		expect(
			sent(send, IPC_CHANNELS.TERMINAL_ONBOARDING_COMPLETE)[0],
		).toMatchObject({ terminalId: AUTH_ID, profileId: "work" });
		expect(monitor.clearAuthFailedProfile).toHaveBeenCalledWith("work");
		expect(pm.clearMigratedProfile).toHaveBeenCalledWith("work");
		expect(pm.setActiveProfile).toHaveBeenCalledWith("work");
		expect(monitor.checkNow).not.toHaveBeenCalled();
		vi.advanceTimersByTime(500);
		expect(monitor.checkNow).toHaveBeenCalledTimes(1);
		// The previous email was unknown: logged as empty, never in clear.
		expect(logged(warn)).not.toContain("user@example.com");
	});

	it("reads the email from the buffer, then prefers a different config file email", () => {
		const profile = workProfile({ email: "old@example.com" });
		pm.getProfile.mockReturnValue(profile);
		pm.getActiveProfile.mockReturnValue({ id: "work" });
		creds.getEmailFromConfigDir.mockReturnValue("right@example.com");
		usage.monitor = { clearAuthFailedProfile: vi.fn(), checkNow: vi.fn() };
		const terminal = makeTerminal({
			id: AUTH_ID,
			awaitingOnboardingComplete: true,
			outputBuffer: "Logged in as wrong@example.com",
		});
		handleOnboardingComplete(terminal, "Claude Code v2.1.12", () => null);
		expect(profile.email).toBe("right@example.com");
		expect(pm.setActiveProfile).not.toHaveBeenCalled();
		expect(pm.clearMigratedProfile).not.toHaveBeenCalled();
	});

	it("keeps the same email without logging a change", () => {
		const profile = workProfile({ email: "user@example.com" });
		pm.getProfile.mockReturnValue(profile);
		creds.getEmailFromConfigDir.mockReturnValue(null);
		handleOnboardingComplete(
			makeTerminal({ id: AUTH_ID, awaitingOnboardingComplete: true }),
			WELCOME,
			() => null,
		);
		expect(pm.saveProfile).toHaveBeenCalledWith(profile);
		expect(logged(warn)).not.toContain("Updated profile email");
	});

	it("falls back to the config file when the screen shows no email", () => {
		const profile = workProfile();
		pm.getProfile.mockReturnValue(profile);
		creds.getEmailFromConfigDir.mockReturnValue("cfg@example.com");
		handleOnboardingComplete(
			makeTerminal({ id: AUTH_ID, awaitingOnboardingComplete: true }),
			"Claude Max",
			() => null,
		);
		expect(profile.email).toBe("cfg@example.com");
	});

	it("saves nothing when no email can be found", () => {
		pm.getProfile.mockReturnValue(workProfile());
		handleOnboardingComplete(
			makeTerminal({ id: AUTH_ID, awaitingOnboardingComplete: true }),
			"Claude Max",
			() => null,
		);
		expect(pm.saveProfile).not.toHaveBeenCalled();
	});

	it("notifies an ordinary terminal without touching profiles or usage", () => {
		usage.monitor = { clearAuthFailedProfile: vi.fn(), checkNow: vi.fn() };
		const { win, send } = makeWindow();
		handleOnboardingComplete(
			makeTerminal({ awaitingOnboardingComplete: true }),
			WELCOME,
			() => win,
		);
		expect(pm.getProfile).not.toHaveBeenCalled();
		expect(
			sent(send, IPC_CHANNELS.TERMINAL_ONBOARDING_COMPLETE)[0],
		).toMatchObject({ profileId: undefined });
		expect(usage.monitor.clearAuthFailedProfile).not.toHaveBeenCalled();
	});

	it("survives a usage monitor that is missing or fails", () => {
		pm.getProfile.mockReturnValue(workProfile());
		const terminal = () =>
			makeTerminal({ id: AUTH_ID, awaitingOnboardingComplete: true });
		expect(() =>
			handleOnboardingComplete(terminal(), WELCOME, () => null),
		).not.toThrow();
		usage.throwOnGet = true;
		expect(() =>
			handleOnboardingComplete(terminal(), WELCOME, () => null),
		).not.toThrow();
		expect(logged(error)).toContain("Failed to trigger post-auth usage fetch");
	});
});

describe("handleClaudeSessionId and handleClaudeExit", () => {
	it("stores the session id, persists it for the project and tells the window", () => {
		const terminal = makeTerminal();
		const { win, send } = makeWindow();
		handleClaudeSessionId(terminal, "sess-1", () => win);
		expect(terminal.claudeSessionId).toBe("sess-1");
		expect(session.updateClaudeSessionId).toHaveBeenCalledWith(
			"/work/project",
			"term-1",
			"sess-1",
		);
		expect(send).toHaveBeenCalledWith(
			IPC_CHANNELS.TERMINAL_CLAUDE_SESSION,
			"term-1",
			"sess-1",
		);
	});

	it("keeps the id in memory only for a terminal without a project", () => {
		const terminal = makeTerminal({ projectPath: undefined });
		handleClaudeSessionId(terminal, "sess-2", () => null);
		expect(terminal.claudeSessionId).toBe("sess-2");
		expect(session.updateClaudeSessionId).not.toHaveBeenCalled();
	});

	it("ignores an exit while Claude is not running", () => {
		const { win, send } = makeWindow();
		handleClaudeExit(makeTerminal(), () => win);
		expect(send).not.toHaveBeenCalled();
	});

	it("leaves Claude mode, persists and tells the window", () => {
		const terminal = makeTerminal({
			isClaudeMode: true,
			claudeSessionId: "sess",
		});
		const { win, send } = makeWindow();
		handleClaudeExit(terminal, () => win);
		expect(terminal.isClaudeMode).toBe(false);
		expect(terminal.claudeSessionId).toBeUndefined();
		expect(session.persistSession).toHaveBeenCalledWith(terminal);
		expect(send).toHaveBeenCalledWith(
			IPC_CHANNELS.TERMINAL_CLAUDE_EXIT,
			"term-1",
		);
	});

	it("leaves Claude mode quietly without project or window", () => {
		const terminal = makeTerminal({ isClaudeMode: true, projectPath: undefined });
		handleClaudeExit(terminal, () => null);
		expect(terminal.isClaudeMode).toBe(false);
		expect(session.persistSession).not.toHaveBeenCalled();
	});
});

describe("invoking Claude with a token-only profile", () => {
	const tokenProfile = { id: "legacy", name: "Legacy", isDefault: false };

	it("writes the token to a private temp file and sources it (async)", async () => {
		pm.getProfile.mockReturnValue(tokenProfile);
		pm.getProfileToken.mockReturnValue(TOKEN);
		const terminal = makeTerminal();
		await invokeClaudeAsync(terminal, "/work/project", "legacy", () => null, vi.fn());

		expect(files.writeFile).toHaveBeenCalledTimes(1);
		const [file, content, options] = files.writeFile.mock.calls[0] as unknown as [
			string,
			string,
			{ mode: number },
		];
		expect(content).toBe(`export CLAUDE_CODE_OAUTH_TOKEN='${TOKEN}'\n`);
		expect(options.mode).toBe(0o600);
		const command = writeToPty.mock.calls[0][1] as string;
		expect(command).toContain(`source '${file}'`);
		expect(command).not.toContain(TOKEN);
		expect(pm.markProfileUsed).toHaveBeenCalledWith("legacy");
	});

	it("writes a .bat file on Windows", async () => {
		platform.windows = true;
		pm.getProfile.mockReturnValue(tokenProfile);
		pm.getProfileToken.mockReturnValue(TOKEN);
		await invokeClaudeAsync(makeTerminal(), "/work/project", "legacy", () => null, vi.fn());
		const [file, content] = files.writeFile.mock.calls[0] as unknown as [
			string,
			string,
		];
		expect(file.endsWith(".bat")).toBe(true);
		expect(content).toBe(
			`@echo off\r\nset "CLAUDE_CODE_OAUTH_TOKEN=${TOKEN}"\r\n`,
		);
	});

	it("falls back to the terminal environment when the profile has no token (async and sync)", async () => {
		pm.getProfile.mockReturnValue(tokenProfile);
		pm.getProfileToken.mockReturnValue(null);
		await invokeClaudeAsync(makeTerminal(), "/work/project", "legacy", () => null, vi.fn());
		invokeClaude(makeTerminal(), "/work/project", "legacy", () => null, vi.fn());
		expect(files.writeFile).not.toHaveBeenCalled();
		expect(files.writeFileSync).not.toHaveBeenCalled();
		for (const call of writeToPty.mock.calls) {
			expect(call[1]).not.toContain("CLAUDE_CODE_OAUTH_TOKEN");
			expect(call[1]).not.toContain("CLAUDE_CONFIG_DIR");
		}
		expect(pm.markProfileUsed).toHaveBeenCalledTimes(2);
	});

	it("gives up when the CLI cannot be located within 10 s", async () => {
		vi.useFakeTimers();
		cli.async.mockReturnValue(new Promise(() => undefined));
		const terminal = makeTerminal({ claudeProfileId: "before" });
		const pending = invokeClaudeAsync(terminal, undefined, undefined, () => null, vi.fn());
		const assertion = expect(pending).rejects.toThrow(
			"CLI invocation timeout after 10s",
		);
		await vi.advanceTimersByTimeAsync(10_000);
		await assertion;
		expect(terminal.isClaudeMode).toBe(false);
		expect(terminal.claudeProfileId).toBe("before");
	});
});

describe("building the PATH prefix", () => {
	it("adds nothing on Windows when every CLI path is already on the PATH", () => {
		platform.windows = true;
		const original = process.env.PATH;
		process.env.PATH = "C:\\Tools;C:\\Windows\\System32\\";
		try {
			cli.sync.mockReturnValue({
				command: "claude.exe",
				env: { PATH: "c:\\tools;C:\\Windows\\System32" },
			});
			invokeClaude(makeTerminal(), undefined, undefined, () => null, vi.fn());
		} finally {
			process.env.PATH = original;
		}
		expect(writeToPty.mock.calls[0][1]).not.toContain("PATH=");
	});
});

describe("resumeClaude / resumeClaudeAsync", () => {
	it("continues the last conversation and renames a default-named terminal", async () => {
		const terminal = makeTerminal({ claudeSessionId: "stale" });
		const { win, send } = makeWindow();
		await resumeClaudeAsync(terminal, "ignored-id", () => win);
		expect(writeToPty).toHaveBeenCalledWith(
			terminal,
			"'/usr/bin/claude' --continue\r",
		);
		expect(terminal.isClaudeMode).toBe(true);
		expect(terminal.claudeSessionId).toBeUndefined();
		expect(terminal.title).toBe("Claude");
		expect(send).toHaveBeenCalledWith(
			IPC_CHANNELS.TERMINAL_TITLE_CHANGE,
			"term-1",
			"Claude",
		);
		expect(session.persistSessionAsync).toHaveBeenCalledWith(terminal);
		expect(logged(warn)).toContain("sessionId parameter is deprecated");
	});

	it("keeps a custom title and skips persistence without a project", async () => {
		const terminal = makeTerminal({ title: "My build", projectPath: undefined });
		await resumeClaudeAsync(terminal, undefined, () => null);
		expect(terminal.title).toBe("My build");
		expect(session.persistSessionAsync).not.toHaveBeenCalled();
		expect(logged(warn)).not.toContain("deprecated");
	});

	it("renames without a window to tell", async () => {
		const terminal = makeTerminal();
		await resumeClaudeAsync(terminal, undefined, () => null);
		expect(terminal.title).toBe("Claude");
	});

	it("restores the mode when the CLI lookup fails", async () => {
		cli.async.mockRejectedValue(new Error("not installed"));
		const terminal = makeTerminal();
		await expect(resumeClaudeAsync(terminal, undefined, () => null)).rejects.toThrow(
			"not installed",
		);
		expect(terminal.isClaudeMode).toBe(false);
		expect(writeToPty).not.toHaveBeenCalled();
	});

	it("times out the async CLI lookup after 10 s", async () => {
		vi.useFakeTimers();
		cli.async.mockReturnValue(new Promise(() => undefined));
		const pending = resumeClaudeAsync(makeTerminal(), undefined, () => null);
		const assertion = expect(pending).rejects.toThrow("CLI invocation timeout");
		await vi.advanceTimersByTimeAsync(10_000);
		await assertion;
	});

	it("renames the terminal in the sync version, with or without a window", () => {
		const terminal = makeTerminal();
		resumeClaude(terminal, undefined, () => null);
		expect(terminal.title).toBe("Claude");

		const other = makeTerminal({ id: "term-2" });
		const { win, send } = makeWindow();
		resumeClaude(other, undefined, () => win);
		expect(send).toHaveBeenCalledWith(
			IPC_CHANNELS.TERMINAL_TITLE_CHANGE,
			"term-2",
			"Claude",
		);
	});
});

describe("switchClaudeProfile", () => {
	it("refuses an unknown profile", async () => {
		pm.getProfile.mockReturnValue(undefined);
		const invoke = vi.fn();
		const result = await switchClaudeProfile(
			makeTerminal(),
			"ghost",
			() => null,
			invoke,
			vi.fn(),
		);
		expect(result).toEqual({ success: false, error: "Profile not found" });
		expect(invoke).not.toHaveBeenCalled();
	});

	it("starts Claude on the new profile right away from a plain shell, keeping YOLO mode", async () => {
		pm.getProfile.mockReturnValue(workProfile());
		const invoke = vi.fn(async () => undefined);
		const clearRateLimit = vi.fn();
		const terminal = makeTerminal({
			projectPath: undefined,
			dangerouslySkipPermissions: true,
		});
		const result = await switchClaudeProfile(
			terminal,
			"work",
			() => null,
			invoke,
			clearRateLimit,
		);
		expect(result).toEqual({ success: true });
		expect(writeToPty).not.toHaveBeenCalled();
		expect(clearRateLimit).toHaveBeenCalledWith("term-1");
		expect(invoke).toHaveBeenCalledWith("term-1", "/work/project", "work", true);
		expect(pm.setActiveProfile).toHaveBeenCalledWith("work");
	});

	it("exits the running Claude first and waits for the shell prompt", async () => {
		pm.getProfile.mockReturnValue(workProfile());
		const terminal = makeTerminal({ isClaudeMode: true, outputBuffer: "> busy" });
		// The prompt comes back a moment after /exit, like a real shell.
		writeToPty.mockImplementation((t: TerminalProcess, data: string) => {
			if (data === "/exit\r")
				setTimeout(() => {
					t.outputBuffer += "\nme@laptop:~/project$ ";
				}, 150);
		});
		const invoke = vi.fn(async () => undefined);
		const result = await switchClaudeProfile(terminal, "work", () => null, invoke, vi.fn());
		expect(writeToPty.mock.calls.map((c) => c[1])).toEqual(["\x03", "/exit\r"]);
		expect(result.success).toBe(true);
		expect(logged(warn)).toContain("Claude exited successfully");
		expect(invoke).toHaveBeenCalledTimes(1);
	});

	it("stops waiting as soon as another handler clears Claude mode", async () => {
		pm.getProfile.mockReturnValue(workProfile());
		const terminal = makeTerminal({ isClaudeMode: true });
		writeToPty.mockImplementation((t: TerminalProcess, data: string) => {
			if (data === "/exit\r")
				setTimeout(() => {
					t.isClaudeMode = false;
				}, 150);
		});
		const result = await switchClaudeProfile(terminal, "work", () => null, vi.fn(), vi.fn());
		expect(result.success).toBe(true);
		expect(logged(warn)).toContain("Claude exited successfully");
	});

	it("goes on with the switch after 5 s without a prompt", async () => {
		vi.useFakeTimers();
		pm.getProfile.mockReturnValue(workProfile());
		const terminal = makeTerminal({ isClaudeMode: true });
		writeToPty.mockImplementation(() => undefined);
		const invoke = vi.fn(async () => undefined);
		const pending = switchClaudeProfile(terminal, "work", () => null, invoke, vi.fn());
		await vi.advanceTimersByTimeAsync(5_300);
		await expect(pending).resolves.toEqual({ success: true });
		expect(logged(warn)).toContain("Timed out waiting for Claude to exit");
		expect(invoke).toHaveBeenCalledTimes(1);
	});
});
