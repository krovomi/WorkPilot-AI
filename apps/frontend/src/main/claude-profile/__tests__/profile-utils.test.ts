// @vitest-environment node
/**
 * Profile helpers read real config folders: what counts as a signed-in
 * profile, where its email comes from, and how a new profile gets its id
 * and folder.
 */
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import type { ClaudeProfile } from "../../../shared/types";

const h = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const p = await import("node:path");
	return {
		home: fs.mkdtempSync(p.join(os.tmpdir(), "profile-utils-home-")),
		keychainToken: null as string | null,
	};
});

vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, homedir: () => h.home };
});
vi.mock("../credential-utils", () => ({
	getCredentialsFromKeychain: vi.fn((dir: string) => ({
		token: h.keychainToken,
		dir,
	})),
}));

import { getCredentialsFromKeychain } from "../credential-utils";
import {
	CLAUDE_PROFILES_DIR,
	createProfileDirectory,
	DEFAULT_CLAUDE_CONFIG_DIR,
	expandHomePath,
	generateProfileId,
	getEmailFromConfigDir,
	hasSignedInBefore,
	hasValidToken,
	isProfileAuthenticated,
} from "../profile-utils";

let dir: string;

function profile(overrides: Partial<ClaudeProfile> = {}): ClaudeProfile {
	return { id: "p", name: "P", isDefault: false, createdAt: new Date(), ...overrides };
}

function write(name: string, content: string | object): void {
	const file = path.join(dir, name);
	mkdirSync(path.dirname(file), { recursive: true });
	writeFileSync(
		file,
		typeof content === "string" ? content : JSON.stringify(content),
		"utf-8",
	);
}

beforeEach(() => {
	dir = mkdtempSync(path.join(tmpdir(), "profile-utils-"));
	h.keychainToken = null;
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterAll(() => {
	rmSync(h.home, { recursive: true, force: true });
});

describe("generateProfileId", () => {
	it("slugs the name and numbers it when taken", () => {
		expect(generateProfileId("My Work Account!", [])).toBe("my-work-account");
		const taken = [profile({ id: "work" }), profile({ id: "work-1" })];
		expect(generateProfileId("Work", taken)).toBe("work-2");
	});
});

describe("createProfileDirectory", () => {
	it("creates the profile folder under ~/.claude-profiles, twice without error", async () => {
		expect(DEFAULT_CLAUDE_CONFIG_DIR).toBe(path.join(h.home, ".claude"));
		const created = await createProfileDirectory("Side Project");
		expect(created).toBe(path.join(CLAUDE_PROFILES_DIR, "side-project"));
		expect(statSync(created).isDirectory()).toBe(true);
		await expect(createProfileDirectory("Side Project")).resolves.toBe(created);
	});
});

describe("hasSignedInBefore and hasValidToken", () => {
	it("knows a profile that was signed in once", () => {
		expect(hasSignedInBefore({})).toBe(false);
		for (const record of [
			{ email: "a@b.c" },
			{ subscriptionType: "max" },
			{ rateLimitTier: "tier" },
			{ oauthToken: "enc:x" },
			{ tokenCreatedAt: new Date() },
		]) {
			expect(hasSignedInBefore(record)).toBe(true);
		}
	});

	it("accepts a legacy stored token only", () => {
		expect(hasValidToken(profile())).toBe(false);
		expect(hasValidToken(profile({ oauthToken: "enc:legacy" }))).toBe(true);
	});
});

describe("isProfileAuthenticated", () => {
	it("trusts a legacy token without looking at the disk", () => {
		expect(isProfileAuthenticated(profile({ oauthToken: "enc:legacy" }))).toBe(true);
	});

	it("refuses a profile without a config folder", () => {
		expect(isProfileAuthenticated(profile())).toBe(false);
		expect(
			isProfileAuthenticated(profile({ configDir: path.join(dir, "missing") })),
		).toBe(false);
	});

	it("accepts .claude.json with an account when the keychain holds a token", () => {
		write(".claude.json", { oauthAccount: { accountUuid: "u-1" } });
		h.keychainToken = "token";
		expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(true);
		expect(getCredentialsFromKeychain).toHaveBeenLastCalledWith(dir);
	});

	it("expands ~ before asking the keychain", () => {
		const inHome = path.join(h.home, "cfg-tilde");
		mkdirSync(inHome, { recursive: true });
		writeFileSync(
			path.join(inHome, ".claude.json"),
			JSON.stringify({ oauthAccount: { emailAddress: "me@example.com" } }),
			"utf-8",
		);
		h.keychainToken = "token";
		expect(isProfileAuthenticated(profile({ configDir: "~/cfg-tilde" }))).toBe(true);
		expect(getCredentialsFromKeychain).toHaveBeenLastCalledWith(inHome);
	});

	it("falls back to .credentials.json when the keychain is empty", () => {
		write(".claude.json", { oauthAccount: { emailAddress: "me@example.com" } });
		expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(false);
		write(".credentials.json", { claudeAiOauth: { refreshToken: "r" } });
		expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(true);
	});

	it("reads every shape of .credentials.json", () => {
		const shapes: Array<[object | string, boolean]> = [
			[{ claudeAiOauth: { accessToken: "a" } }, true],
			[{ claudeAiOauth: { email: "a@b.c" } }, true],
			[{ claudeAiOauth: { emailAddress: "a@b.c" } }, true],
			[{ claudeAiOauth: {} }, false],
			[{ oauthAccount: { emailAddress: "a@b.c" } }, true],
			[{ token: "t" }, true],
			[{ accessToken: "t" }, true],
			[{ refreshToken: "t" }, true],
			[{ nothing: true }, false],
			["{not json", false],
		];
		for (const [content, expected] of shapes) {
			rmSync(dir, { recursive: true, force: true });
			mkdirSync(dir);
			write(".credentials.json", content);
			expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(expected);
		}
	});

	it("ignores an unreadable .claude.json and goes on", () => {
		write(".claude.json", "{broken");
		expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(false);
		write(".claude.json", { other: 1 });
		expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(false);
	});

	it("accepts a legacy credentials file with content, not an empty one", () => {
		write("credentials", "short");
		expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(false);
		write("settings.json", '{"apiKeyHelper":"x"}');
		expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(true);
	});

	it("skips a credentials path that is a folder", () => {
		mkdirSync(path.join(dir, "credentials"));
		expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(false);
	});

	it("accepts a folder that already holds Claude sessions", () => {
		mkdirSync(path.join(dir, "projects"));
		expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(false);
		mkdirSync(path.join(dir, "projects", "-work-app"));
		expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(true);
	});

	it("treats an unreadable projects path as no session", () => {
		write("projects", "a file, not a folder");
		expect(isProfileAuthenticated(profile({ configDir: dir }))).toBe(false);
	});
});

describe("expandHomePath", () => {
	it("expands only a leading ~", () => {
		expect(expandHomePath("~/x")).toBe(path.join(h.home, "x"));
		expect(expandHomePath("/abs/~x")).toBe("/abs/~x");
		expect(expandHomePath(undefined as unknown as string)).toBeUndefined();
	});
});

describe("getEmailFromConfigDir", () => {
	it("returns null without a folder or a file", () => {
		expect(getEmailFromConfigDir()).toBeNull();
		expect(getEmailFromConfigDir(dir)).toBeNull();
	});

	it("reads the account email from .claude.json, ~ included", () => {
		const inHome = path.join(h.home, "cfg-email");
		mkdirSync(inHome, { recursive: true });
		writeFileSync(
			path.join(inHome, ".claude.json"),
			JSON.stringify({ oauthAccount: { emailAddress: "me@example.com" } }),
			"utf-8",
		);
		expect(getEmailFromConfigDir("~/cfg-email")).toBe("me@example.com");
	});

	it("falls back to .credentials.json, in each of its spellings", () => {
		write(".claude.json", { oauthAccount: { emailAddress: 42 } });
		for (const [content, email] of [
			[{ claudeAiOauth: { email: "a@x.io" } }, "a@x.io"],
			[{ claudeAiOauth: { emailAddress: "b@x.io" } }, "b@x.io"],
			[{ email: "c@x.io" }, "c@x.io"],
			[{ email: 7 }, null],
		] as const) {
			write(".credentials.json", content);
			expect(getEmailFromConfigDir(dir)).toBe(email);
		}
	});

	it("survives unreadable files", () => {
		write(".claude.json", "{bad");
		write(".credentials.json", "{bad");
		expect(getEmailFromConfigDir(dir)).toBeNull();
	});
});
