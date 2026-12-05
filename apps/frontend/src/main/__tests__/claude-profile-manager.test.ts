/**
 * The profile manager over a real profile store: a temporary home and user
 * data folder, Claude config folders written by the test, and only the OS
 * credential store scripted.
 */

import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeProfile } from "../../shared/types";

const h = vi.hoisted(() => {
	const { mkdtempSync } = process.getBuiltinModule("node:fs");
	const { tmpdir } = process.getBuiltinModule("node:os");
	const { join } = process.getBuiltinModule("node:path");
	const home = mkdtempSync(join(tmpdir(), "wp-profiles-home-"));
	process.env.HOME = home;
	process.env.USERPROFILE = home;
	return {
		home,
		userData: join(home, "userData"),
		keychain: new Map<string, string>(),
		keychainThrows: false,
		metadata: null as null | ((profile: Record<string, unknown>, dir: string) => Record<string, unknown>),
	};
});

vi.mock("electron", async (orig) => {
	const real = await orig<typeof import("electron")>();
	return { ...real, app: { ...real.app, getPath: () => h.userData } };
});

vi.mock("../claude-profile/credential-utils", async (orig) => {
	const real = await orig<typeof import("../claude-profile/credential-utils")>();
	return {
		...real,
		getCredentialsFromKeychain: (dir: string) => {
			if (h.keychainThrows) throw new Error("keychain locked");
			return { token: h.keychain.get(dir) ?? null, email: null };
		},
		updateProfileSubscriptionMetadata: (profile: Record<string, unknown>, dir: string) =>
			h.metadata
				? h.metadata(profile, dir)
				: { subscriptionTypeUpdated: false, rateLimitTierUpdated: false },
	};
});

const { ClaudeProfileManager, getClaudeProfileManager, initializeClaudeProfileManager } = await import(
	"../claude-profile-manager"
);

const storePath = path.join(h.userData, "config", "claude-profiles.json");

function stored(): { activeProfileId: string; profiles: ClaudeProfile[]; [key: string]: unknown } {
	return JSON.parse(readFileSync(storePath, "utf-8"));
}

/** A Claude config folder signed in as `email`. */
function configDir(name: string, email?: string): string {
	const dir = path.join(h.home, "configs", name);
	mkdirSync(dir, { recursive: true });
	if (email) {
		writeFileSync(path.join(dir, ".claude.json"), JSON.stringify({ oauthAccount: { emailAddress: email } }));
	}
	return dir;
}

function profile(id: string, extra: Partial<ClaudeProfile> = {}): ClaudeProfile {
	return { id, name: id, createdAt: new Date("2026-11-01T00:00:00Z"), ...extra } as ClaudeProfile;
}

function writeStore(data: Record<string, unknown>): void {
	mkdirSync(path.dirname(storePath), { recursive: true });
	writeFileSync(storePath, JSON.stringify({ version: 3, ...data }));
}

async function manager(data?: Record<string, unknown>) {
	if (data) writeStore(data);
	const m = new ClaudeProfileManager();
	await m.initialize();
	return m;
}

beforeEach(() => {
	rmSync(h.userData, { recursive: true, force: true });
	rmSync(path.join(h.home, "configs"), { recursive: true, force: true });
	h.keychain.clear();
	h.keychainThrows = false;
	h.metadata = null;
	vi.spyOn(console, "warn").mockImplementation(() => {});
	vi.spyOn(console, "error").mockImplementation(() => {});
	delete process.env.DEBUG;
});

afterAll(() => {
	rmSync(h.home, { recursive: true, force: true });
});

describe("starting", () => {
	it("starts from one isolated Primary profile and creates nothing until a change", async () => {
		const m = await manager();
		expect(m.isInitialized()).toBe(true);
		const settings = m.getSettings();
		expect(settings.activeProfileId).toBe("primary");
		expect(settings.profiles).toEqual([
			expect.objectContaining({
				id: "primary",
				name: "Primary",
				isDefault: true,
				configDir: path.join(h.home, ".claude-profiles", "primary"),
				isAuthenticated: false,
			}),
		]);
		expect(settings.autoSwitch?.enabled).toBe(false);
		expect(existsSync(storePath)).toBe(false);
		await m.initialize();
		expect(m.isInitialized()).toBe(true);
	});

	it("repairs a stored email from the profile's Claude config, and saves once", async () => {
		const work = configDir("work", "me@example.test");
		const m = await manager({
			activeProfileId: "work",
			profiles: [
				profile("work", { configDir: work, email: "me@exa" }),
				profile("same", { configDir: configDir("same", "same@example.test"), email: "same@example.test" }),
				profile("none", { configDir: configDir("none") }),
				profile("bare"),
			],
		});
		expect(m.getProfile("work")?.email).toBe("me@example.test");
		expect(stored().profiles[0].email).toBe("me@example.test");
	});

	it("fills missing subscription details from the credential store, keeping complete profiles", async () => {
		const seen: string[] = [];
		h.metadata = (p, dir) => {
			seen.push(dir);
			if (p.id === "a") {
				p.subscriptionType = "max";
				return { subscriptionTypeUpdated: true, subscriptionType: "max", rateLimitTierUpdated: false };
			}
			p.rateLimitTier = "tier-2";
			return { subscriptionTypeUpdated: false, rateLimitTierUpdated: true, rateLimitTier: "tier-2" };
		};
		const m = await manager({
			activeProfileId: "a",
			profiles: [
				profile("a", { configDir: "/abs/a" }),
				profile("b", { configDir: "~/b", subscriptionType: "pro" }),
				profile("full", { configDir: "/abs/full", subscriptionType: "pro", rateLimitTier: "t" }),
				profile("bare"),
			],
		});
		expect(seen).toEqual(["/abs/a", path.join(h.home, "b")]);
		expect(m.getProfile("a")?.subscriptionType).toBe("max");
		expect(stored().profiles[1].rateLimitTier).toBe("tier-2");
	});

	it("shares one manager, initialised once even when asked twice at the same time", async () => {
		writeStore({ activeProfileId: "x", profiles: [profile("x", { isDefault: true })] });
		const shared = getClaudeProfileManager();
		expect(getClaudeProfileManager()).toBe(shared);
		const [first, second] = await Promise.all([initializeClaudeProfileManager(), initializeClaudeProfileManager()]);
		expect(first).toBe(shared);
		expect(second).toBe(shared);
		expect(shared.getActiveProfile().id).toBe("x");
		expect(await initializeClaudeProfileManager()).toBe(shared);
	});

	it("tries the shared start again after a failed one", async () => {
		vi.resetModules();
		const fresh = await import("../claude-profile-manager");
		mkdirSync(h.home, { recursive: true });
		writeFileSync(h.userData, "not a folder");
		await expect(fresh.initializeClaudeProfileManager()).rejects.toThrow();
		rmSync(h.userData);
		const started = await fresh.initializeClaudeProfileManager();
		expect(started.isInitialized()).toBe(true);
		expect(fresh.getClaudeProfileManager()).toBe(started);
	});
});

describe("profiles", () => {
	it("adds and updates profiles, expanding a home path, and generates free ids", async () => {
		const m = await manager();
		m.saveProfile(profile("work", { name: "Work", configDir: "~/.work" }));
		expect(m.getProfile("work")?.configDir).toBe(path.join(h.home, ".work"));
		m.saveProfile(profile("work", { name: "Work 2" }));
		expect(m.getSettings().profiles.map((p) => p.name)).toEqual(["Primary", "Work 2"]);
		expect(stored().profiles).toHaveLength(2);
		expect(m.generateProfileId("Work")).toBe("work-1");
		expect(m.generateProfileId("Side Job!")).toBe("side-job");
	});

	it("deletes a profile, but never the default or the last one, and falls back when the active one goes", async () => {
		const m = await manager({
			activeProfileId: "b",
			profiles: [profile("a", { isDefault: true }), profile("b"), profile("c")],
		});
		expect(m.deleteProfile("missing")).toBe(false);
		expect(m.deleteProfile("a")).toBe(false);
		expect(m.deleteProfile("b")).toBe(true);
		expect(m.getActiveProfile().id).toBe("a");
		expect(m.deleteProfile("c")).toBe(true);
		expect(stored().profiles.map((p) => p.id)).toEqual(["a"]);

		const lone = await manager({ activeProfileId: "x", profiles: [profile("x")] });
		expect(lone.deleteProfile("x")).toBe(false);

		const noDefault = await manager({ activeProfileId: "y", profiles: [profile("x"), profile("y")] });
		expect(noDefault.deleteProfile("y")).toBe(true);
		expect(noDefault.getActiveProfile().id).toBe("x");
	});

	it("renames with a trimmed name, refusing an empty one", async () => {
		const m = await manager();
		expect(m.renameProfile("primary", "  Main  ")).toBe(true);
		expect(stored().profiles[0].name).toBe("Main");
		expect(m.renameProfile("primary", "   ")).toBe(false);
		expect(m.renameProfile("missing", "x")).toBe(false);
	});

	it("switches the active profile and stamps its use", async () => {
		process.env.DEBUG = "true";
		const m = await manager({ activeProfileId: "a", profiles: [profile("a"), profile("b")] });
		expect(m.setActiveProfile("missing")).toBe(false);
		expect(m.setActiveProfile("b")).toBe(true);
		expect(m.getActiveProfile().id).toBe("b");
		expect(m.getProfile("b")?.lastUsedAt).toBeInstanceOf(Date);
		expect(stored().activeProfileId).toBe("b");
		m.markProfileUsed("a");
		expect(stored().profiles[0].lastUsedAt).toBeDefined();
		m.markProfileUsed("missing");
		delete process.env.DEBUG;
		expect(m.setActiveProfile("a")).toBe(true);
	});

	it("falls back on the default, then the first profile, when the active id is unknown", async () => {
		process.env.DEBUG = "true";
		let m = await manager({ activeProfileId: "gone", profiles: [profile("a"), profile("b", { isDefault: true })] });
		expect(m.getActiveProfile().id).toBe("b");
		delete process.env.DEBUG;
		expect(m.getActiveProfile().id).toBe("b");
		process.env.DEBUG = "true";
		m = await manager({ activeProfileId: "gone", profiles: [profile("a"), profile("b")] });
		expect(m.getActiveProfile().id).toBe("a");
		delete process.env.DEBUG;
		expect(m.getActiveProfile().id).toBe("a");
	});

	it("creates a profile folder under the profiles directory", async () => {
		const m = await manager();
		const dir = await m.createProfileDirectory("My Work");
		expect(dir).toBe(path.join(h.home, ".claude-profiles", "my-work"));
		expect(existsSync(dir)).toBe(true);
	});

	it("keeps and clears the profiles moved out of the shared folder", async () => {
		let m = await manager();
		expect(m.getMigratedProfileIds()).toEqual([]);
		m.clearMigratedProfile("a");
		expect(existsSync(storePath)).toBe(false);

		m = await manager({ activeProfileId: "a", profiles: [profile("a")], migratedProfileIds: ["a", "b"] });
		expect(m.isProfileMigrated("a")).toBe(true);
		m.clearMigratedProfile("a");
		expect(m.getMigratedProfileIds()).toEqual(["b"]);
		m.clearMigratedProfile("b");
		expect(m.isProfileMigrated("b")).toBe(false);
		expect(stored()).not.toHaveProperty("migratedProfileIds");
	});
});

describe("settings", () => {
	it("merges auto-switch changes into the defaults and keeps the account order", async () => {
		const m = await manager();
		m.updateAutoSwitchSettings({ enabled: true, sessionThreshold: 80 });
		expect(m.getAutoSwitchSettings()).toMatchObject({ enabled: true, sessionThreshold: 80, weeklyThreshold: 99 });
		m.updateAutoSwitchSettings({ weeklyThreshold: 90 });
		expect(stored().autoSwitch).toMatchObject({ enabled: true, weeklyThreshold: 90 });

		expect(m.getAccountPriorityOrder()).toEqual([]);
		m.setAccountPriorityOrder(["oauth-primary", "api-x"]);
		expect(stored().accountPriorityOrder).toEqual(["oauth-primary", "api-x"]);
	});

	it("serves the default auto-switch settings when the store has none", async () => {
		const m = await manager({ activeProfileId: "a", profiles: [profile("a")] });
		expect(m.getAutoSwitchSettings().enabled).toBe(false);
		expect(m.getSettings().autoSwitch?.usageCheckInterval).toBe(30000);
		m.updateAutoSwitchSettings({ enabled: true });
		expect(m.getAutoSwitchSettings()).toMatchObject({ enabled: true, sessionThreshold: 95 });
	});
});

describe("tokens and authentication", () => {
	it("stores a token for a profile and hands it back, clearing its rate limits", async () => {
		const m = await manager();
		expect(m.getActiveProfileToken()).toBeUndefined();
		expect(m.getProfileToken("primary")).toBeUndefined();
		expect(m.hasValidToken("primary")).toBe(false);
		m.recordRateLimitEvent("primary", "Dec 1 at 3pm");
		expect(m.setProfileToken("primary", "tok-test-0000", "me@example.test")).toBe(true);
		expect(m.getActiveProfileToken()).toBe("tok-test-0000");
		expect(m.getProfileToken("primary")).toBe("tok-test-0000");
		expect(m.getProfileToken("missing")).toBeUndefined();
		expect(m.hasValidToken("primary")).toBe(true);
		expect(m.hasValidToken("missing")).toBe(false);
		expect(m.getProfile("primary")).toMatchObject({ email: "me@example.test", rateLimitEvents: [] });
		expect(m.setProfileToken("missing", "tok-test-0001")).toBe(false);
		m.setProfileToken("primary", "tok-test-0002");
		expect(m.getProfile("primary")?.email).toBe("me@example.test");
	});

	it("counts a token, or a signed-in config folder, as valid authentication", async () => {
		const signed = configDir("signed", "s@example.test");
		h.keychain.set(signed, "tok-test-0000");
		const m = await manager({
			activeProfileId: "signed",
			profiles: [profile("signed", { configDir: signed }), profile("out", { configDir: configDir("out") })],
		});
		expect(m.hasValidAuth()).toBe(true);
		expect(m.hasValidAuth("out")).toBe(false);
		expect(m.hasValidAuth("missing")).toBe(false);
		expect(m.getSettings().profiles.map((p) => p.isAuthenticated)).toEqual([true, false]);
		m.setProfileToken("out", "tok-test-0001");
		expect(m.hasValidAuth("out")).toBe(true);
	});
});

describe("environments", () => {
	it("points the active profile's processes at its config folder, home path expanded", async () => {
		process.env.DEBUG = "true";
		const m = await manager({ activeProfileId: "a", profiles: [profile("a", { configDir: "~/.claude-a" })] });
		expect(m.getActiveProfileEnv()).toEqual({ CLAUDE_CONFIG_DIR: path.join(h.home, ".claude-a") });
		delete process.env.DEBUG;
		expect(m.getActiveProfileEnv()).toEqual({ CLAUDE_CONFIG_DIR: path.join(h.home, ".claude-a") });
		m.saveProfile(profile("a", { configDir: "/abs/a" }));
		expect(m.getActiveProfileEnv()).toEqual({ CLAUDE_CONFIG_DIR: "/abs/a" });
		m.saveProfile(profile("a"));
		expect(m.getActiveProfileEnv()).toEqual({});
	});

	it("gives a profile's processes its config folder and the token of its credential store", async () => {
		process.env.DEBUG = "true";
		const m = await manager({
			activeProfileId: "a",
			profiles: [profile("a", { configDir: "~/.claude-a" }), profile("b", { configDir: "/abs/b" }), profile("c")],
		});
		const home = path.join(h.home, ".claude-a");
		h.keychain.set(home, "tok-test-0000");
		expect(m.getProfileEnv("a")).toEqual({ CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_OAUTH_TOKEN: "tok-test-0000" });
		delete process.env.DEBUG;
		expect(m.getProfileEnv("a")).toEqual({ CLAUDE_CONFIG_DIR: home, CLAUDE_CODE_OAUTH_TOKEN: "tok-test-0000" });
		expect(m.getProfileEnv("b")).toEqual({ CLAUDE_CONFIG_DIR: "/abs/b" });
		h.keychainThrows = true;
		expect(m.getProfileEnv("b")).toEqual({ CLAUDE_CONFIG_DIR: "/abs/b" });
		expect(m.getProfileEnv("c")).toEqual({});
		expect(m.getProfileEnv("missing")).toEqual({});
	});
});

describe("usage and rate limits", () => {
	it("stores usage parsed from /usage output, and usage read from the API, keeping known reset times", async () => {
		const m = await manager({ activeProfileId: "a", profiles: [profile("a"), profile("b")] });
		expect(m.updateProfileUsage("missing", "")).toBeNull();
		const parsed = m.updateProfileUsage("a", "Current session\n42% used\nResets 3pm\nCurrent week\n10% used\nResets Dec 1");
		expect(parsed).toEqual(m.getProfile("a")?.usage);

		expect(m.updateProfileUsageFromAPI("missing", 1, 2)).toBeNull();
		const fromApi = m.updateProfileUsageFromAPI("a", 50, 60);
		expect(fromApi).toMatchObject({
			sessionUsagePercent: 50,
			weeklyUsagePercent: 60,
			sessionResetTime: parsed?.sessionResetTime,
			weeklyResetTime: parsed?.weeklyResetTime,
		});
		expect(m.updateProfileUsageFromAPI("b", 5, 6)).toMatchObject({ sessionResetTime: "", weeklyResetTime: "" });
		expect(stored().profiles[1].usage?.sessionUsagePercent).toBe(5);
	});

	it("updates several profiles' usage with one save, skipping unknown ones", async () => {
		const m = await manager({
			activeProfileId: "a",
			profiles: [profile("a", { usage: { sessionUsagePercent: 1, sessionResetTime: "3pm", weeklyUsagePercent: 1, weeklyResetTime: "Mon", opusUsagePercent: 7, lastUpdated: new Date() } }), profile("b")],
		});
		expect(m.batchUpdateProfileUsageFromAPI([])).toBe(0);
		expect(existsSync(storePath)).toBe(true);
		const before = readFileSync(storePath, "utf-8");
		expect(m.batchUpdateProfileUsageFromAPI([{ profileId: "missing", sessionPercent: 1, weeklyPercent: 1 }])).toBe(0);
		expect(readFileSync(storePath, "utf-8")).toBe(before);
		expect(
			m.batchUpdateProfileUsageFromAPI([
				{ profileId: "a", sessionPercent: 30, weeklyPercent: 40 },
				{ profileId: "b", sessionPercent: 10, weeklyPercent: 20 },
				{ profileId: "missing", sessionPercent: 1, weeklyPercent: 1 },
			]),
		).toBe(2);
		expect(m.getProfile("a")?.usage).toMatchObject({ sessionUsagePercent: 30, sessionResetTime: "3pm", weeklyResetTime: "Mon", opusUsagePercent: 7 });
		expect(stored().profiles[1].usage).toMatchObject({ sessionUsagePercent: 10, sessionResetTime: "" });
	});

	it("records, reads and clears a rate limit", async () => {
		const m = await manager();
		expect(() => m.recordRateLimitEvent("missing", "3pm")).toThrow("Profile not found");
		expect(m.isProfileRateLimited("missing")).toEqual({ limited: false });
		const event = m.recordRateLimitEvent("primary", "Dec 31 at 11pm");
		expect(event.resetAt).toBeInstanceOf(Date);
		expect(m.isProfileRateLimited("primary").limited).toBe(true);
		expect(stored().profiles[0].rateLimitEvents).toHaveLength(1);
		m.clearRateLimitEvents("primary");
		expect(m.isProfileRateLimited("primary").limited).toBe(false);
		m.clearRateLimitEvents("missing");
	});

	it("suggests another signed-in profile when the active one runs out", async () => {
		const m = await manager({
			activeProfileId: "a",
			profiles: [profile("a", { isDefault: true }), profile("b")],
		});
		m.setProfileToken("a", "tok-test-0000");
		m.setProfileToken("b", "tok-test-0001");
		m.updateAutoSwitchSettings({ enabled: true, proactiveSwapEnabled: true });
		m.updateProfileUsageFromAPI("a", 99, 10);
		m.updateProfileUsageFromAPI("b", 5, 5);
		expect(m.getBestAvailableProfile("a")?.id).toBe("b");
		expect(m.shouldProactivelySwitch("a")).toMatchObject({ shouldSwitch: true, suggestedProfile: { id: "b" } });
		expect(m.shouldProactivelySwitch("missing")).toEqual({ shouldSwitch: false });
		expect(m.getProfilesSortedByAvailability().map((p) => p.id)).toEqual(["b", "a"]);
	});
});
