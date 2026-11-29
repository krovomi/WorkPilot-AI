// @vitest-environment node
/**
 * Reading and writing a profile's OAuth tokens in each OS store, on a simulated
 * machine: the macOS Keychain (`security`), the Linux Secret Service
 * (`secret-tool`), the Windows Credential Manager (PowerShell) and the real
 * `.credentials.json` files in a temporary home.
 */
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

type Os = "mac" | "linux" | "windows" | "other";

const h = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const p = await import("node:path");
	return {
		home: fs.mkdtempSync(p.join(os.tmpdir(), "credential-stores-")),
		os: "linux" as Os,
		/** Which store tools are installed. */
		tools: { security: true, secretTool: true, powershell: true },
		keychain: new Map<string, { account: string; secret: string }>(),
		secretService: new Map<string, string>(),
		credman: new Map<string, string>(),
		/** Makes the next call of a tool action throw this error. */
		fail: new Map<string, Error>(),
		/** Output of a Credential Manager write, "SUCCESS" when it worked. */
		credmanWriteOutput: "SUCCESS",
		calls: [] as { file: string; args: string[] }[],
	};
});

vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, homedir: () => h.home };
});

vi.mock("../../platform", () => ({
	isMacOS: () => h.os === "mac",
	isLinux: () => h.os === "linux",
	isWindows: () => h.os === "windows",
}));

/** Whether a store tool is installed on the simulated machine; undefined for any other file. */
function toolInstalled(file: string): boolean | undefined {
	const name = path.basename(file.replaceAll("\\", "/"));
	if (name === "security") return h.tools.security;
	if (name === "secret-tool") return h.tools.secretTool;
	if (name === "pwsh.exe" || name === "powershell.exe") return h.tools.powershell;
	return undefined;
}

vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const existsSync = (file: string) =>
		toolInstalled(String(file)) ?? actual.existsSync(file);
	return { ...actual, existsSync, default: { ...actual, existsSync } };
});

function failure(action: string): void {
	const error = h.fail.get(action);
	if (error) {
		h.fail.delete(action);
		throw error;
	}
}

function notFound(status: number, message: string): Error {
	return Object.assign(new Error(message), { status });
}

function security(args: string[]): string {
	const service = args[2];
	if (args[0] === "find-generic-password") {
		failure("security:find");
		const entry = h.keychain.get(service);
		if (!entry) throw notFound(44, "The specified item could not be found.");
		return `${entry.secret}\n`;
	}
	if (args[0] === "delete-generic-password") {
		if (!h.keychain.delete(service)) throw notFound(44, "missing");
		return "";
	}
	failure("security:add");
	h.keychain.set(service, { account: args[4], secret: args[6] });
	return "";
}

function secretTool(args: string[], input?: string): string {
	if (args[0] === "lookup") {
		failure("secret-tool:lookup");
		const secret = h.secretService.get(args[2]);
		if (secret === undefined) throw new Error("Command failed: exit code 1");
		return secret;
	}
	failure("secret-tool:store");
	h.secretService.set(args[3], input ?? "");
	return "";
}

function powershell(script: string): string {
	if (script.includes("CredWrite(")) {
		failure("credman:write");
		const target = /\$cred\.TargetName = "([^"]+)"/.exec(script)?.[1] ?? "";
		const base64 = /FromBase64String\('([^']+)'\)/.exec(script)?.[1] ?? "";
		if (h.credmanWriteOutput === "SUCCESS") {
			h.credman.set(target, Buffer.from(base64, "base64").toString("utf-8"));
		}
		return `${h.credmanWriteOutput}\r\n`;
	}
	failure("credman:read");
	const target = /CredRead\("([^"]+)"/.exec(script)?.[1] ?? "";
	return `${h.credman.get(target) ?? ""}\r\n`;
}

vi.mock("node:child_process", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:child_process")>();
	const execFileSync = (
		file: string,
		args: string[],
		options?: { input?: string },
	): string => {
		h.calls.push({ file, args });
		const name = path.basename(file.replaceAll("\\", "/"));
		if (name === "security") return security(args);
		if (name === "secret-tool") return secretTool(args, options?.input);
		if (name === "icacls") {
			failure("icacls");
			return "";
		}
		return powershell(args[args.length - 1]);
	};
	return { ...actual, execFileSync, default: { ...actual, execFileSync } };
});

import {
	calculateConfigDirHash,
	clearCredentialCache,
	type FullOAuthCredentials,
	getCredentialsFromKeychain,
	getFullCredentialsFromKeychain,
	getKeychainServiceName,
	normalizeWindowsPath,
	pickFresherCredentials,
	updateKeychainCredentials,
	updateProfileSubscriptionMetadata,
} from "../credential-utils";

const realPlatform = await vi.importActual<typeof import("../../platform")>("../../platform");

const TOKEN = "sk-ant-oat01-test-0000";
const NEW_TOKEN = "sk-ant-oat01-test-1111";
const REFRESH = "sk-ant-ort01-test-0000";
const EXPIRES = 1_900_000_000_000;

let profileDir: string;

function oauth(fields: Record<string, unknown> = {}): string {
	return JSON.stringify({
		claudeAiOauth: {
			accessToken: TOKEN,
			refreshToken: REFRESH,
			expiresAt: EXPIRES,
			scopes: ["user:inference"],
			email: "dev@example.test",
			subscriptionType: "max",
			rateLimitTier: "default_claude_max_20x",
			...fields,
		},
	});
}

function writeCredentialsFile(dir: string, content: string): string {
	mkdirSync(dir, { recursive: true });
	const file = path.join(dir, ".credentials.json");
	writeFileSync(file, content, "utf-8");
	return file;
}

function secretAttribute(dir: string): string {
	return `claude-code-${calculateConfigDirHash(dir)}`;
}

function logs(): string {
	return JSON.stringify([
		...vi.mocked(console.warn).mock.calls,
		...vi.mocked(console.error).mock.calls,
	]);
}

const NEW_CREDS = {
	accessToken: NEW_TOKEN,
	refreshToken: "sk-ant-ort01-test-1111",
	expiresAt: EXPIRES + 1,
};

beforeEach(() => {
	rmSync(h.home, { recursive: true, force: true });
	mkdirSync(h.home, { recursive: true });
	profileDir = path.join(h.home, ".claude-profiles", "work");
	h.os = "linux";
	h.tools = { security: true, secretTool: true, powershell: true };
	h.keychain.clear();
	h.secretService.clear();
	h.credman.clear();
	h.fail.clear();
	h.credmanWriteOutput = "SUCCESS";
	h.calls = [];
	clearCredentialCache();
	vi.unstubAllEnvs();
	vi.stubEnv("DEBUG", "true");
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterAll(() => {
	rmSync(h.home, { recursive: true, force: true });
	vi.unstubAllEnvs();
});

describe("pickFresherCredentials", () => {
	const creds = (token: string | null, expiresAt: number | null) =>
		({ token, expiresAt }) as FullOAuthCredentials;

	it("keeps the token that expires last, and the preferred one on a tie", () => {
		const a = creds("sk-ant-a", 10);
		expect(pickFresherCredentials(a, creds(null, 99))).toBe(a);
		expect(pickFresherCredentials(a, creds("sk-ant-a", 99))).toBe(a);
		const later = creds("sk-ant-b", 11);
		expect(pickFresherCredentials(a, later)).toBe(later);
		expect(pickFresherCredentials(a, creds("sk-ant-b", 10))).toBe(a);
		const any = creds("sk-ant-b", null);
		expect(pickFresherCredentials(creds(null, null), any)).toBe(any);
		expect(pickFresherCredentials(creds("sk-ant-a", null), any).token).toBe("sk-ant-a");
	});
});

describe("basic credentials on macOS", () => {
	beforeEach(() => {
		h.os = "mac";
	});

	it("reads the Keychain once, then serves the cache, logging only a fingerprint", () => {
		const short = "sk-ant-x0000";
		h.keychain.set(getKeychainServiceName(profileDir), {
			account: "me",
			secret: oauth({ accessToken: short }),
		});
		expect(getCredentialsFromKeychain(profileDir).token).toBe(short);
		h.keychain.clear();
		expect(getCredentialsFromKeychain(profileDir).token).toBe(short);
		expect(h.calls).toHaveLength(1);
		expect(logs()).toContain("sk-a...00");
		expect(logs()).not.toContain(short);
	});

	it("drops a malformed token, and reports a broken or missing Keychain", () => {
		h.keychain.set(getKeychainServiceName(profileDir), {
			account: "me",
			secret: oauth({ accessToken: "bogus" }),
		});
		expect(getCredentialsFromKeychain(profileDir)).toEqual({
			token: null,
			email: "dev@example.test",
		});

		h.fail.set("security:find", new Error("User interaction is not allowed."));
		expect(getCredentialsFromKeychain(profileDir, true).error).toBe(
			"Keychain access failed: User interaction is not allowed.",
		);

		h.tools.security = false;
		expect(getCredentialsFromKeychain(profileDir, true).error).toBe(
			"macOS security command not found",
		);
	});
});

describe("full credentials on macOS", () => {
	beforeEach(() => {
		h.os = "mac";
	});

	it("reads every field of the profile's Keychain entry, without logging the token", () => {
		h.keychain.set(getKeychainServiceName(profileDir), { account: "me", secret: oauth() });
		expect(getFullCredentialsFromKeychain(profileDir)).toEqual({
			token: TOKEN,
			email: "dev@example.test",
			refreshToken: REFRESH,
			expiresAt: EXPIRES,
			scopes: ["user:inference"],
			subscriptionType: "max",
			rateLimitTier: "default_claude_max_20x",
		});
		expect(logs()).not.toContain(TOKEN);
		expect(logs()).not.toContain(REFRESH);
	});

	it("drops a token that is not an Anthropic token but keeps the rest", () => {
		h.keychain.set(getKeychainServiceName(profileDir), {
			account: "me",
			secret: oauth({ accessToken: "not-a-token" }),
		});
		const creds = getFullCredentialsFromKeychain(profileDir);
		expect(creds.token).toBeNull();
		expect(creds.refreshToken).toBe(REFRESH);
	});

	it("returns empty credentials for a missing entry and an error for a broken Keychain", () => {
		expect(getFullCredentialsFromKeychain(profileDir)).toMatchObject({
			token: null,
			refreshToken: null,
		});
		expect(getFullCredentialsFromKeychain(profileDir).error).toBeUndefined();

		h.fail.set("security:find", new Error("User interaction is not allowed."));
		expect(getFullCredentialsFromKeychain(profileDir).error).toBe(
			"Keychain access failed: User interaction is not allowed.",
		);

		h.tools.security = false;
		expect(getFullCredentialsFromKeychain(profileDir).error).toBe(
			"macOS security command not found",
		);
	});

	it("replaces the entry under the system user, keeping email and subscription", () => {
		const service = getKeychainServiceName(profileDir);
		h.keychain.set(service, { account: "claude-ai-oauth", secret: oauth() });
		expect(updateKeychainCredentials(profileDir, NEW_CREDS)).toEqual({ success: true });

		const entry = h.keychain.get(service);
		expect(entry?.account).toBe(userInfo().username);
		expect(JSON.parse(entry?.secret ?? "{}")).toEqual({
			claudeAiOauth: {
				...NEW_CREDS,
				scopes: ["user:inference"],
				email: "dev@example.test",
				emailAddress: "dev@example.test",
				subscriptionType: "max",
				rateLimitTier: "default_claude_max_20x",
			},
			email: "dev@example.test",
		});
		expect(getCredentialsFromKeychain(profileDir).token).toBe(NEW_TOKEN);
		expect(logs()).not.toContain(NEW_TOKEN);
	});

	it("creates the entry when there was none, and reports a refused write", () => {
		expect(
			updateKeychainCredentials(profileDir, { ...NEW_CREDS, scopes: ["a"] }).success,
		).toBe(true);
		const stored = JSON.parse(h.keychain.get(getKeychainServiceName(profileDir))?.secret ?? "");
		expect(stored.claudeAiOauth.scopes).toEqual(["a"]);
		expect(stored.email).toBeUndefined();

		h.fail.set("security:add", new Error("write refused"));
		expect(updateKeychainCredentials(profileDir, NEW_CREDS)).toEqual({
			success: false,
			error: "Keychain update failed: write refused",
		});

		h.tools.security = false;
		expect(updateKeychainCredentials(profileDir, NEW_CREDS)).toEqual({
			success: false,
			error: "macOS security command not found",
		});
	});
});

describe("basic credentials on Linux", () => {
	it("reads the Secret Service, caches it, and falls back to the file", () => {
		const attribute = secretAttribute(profileDir);
		h.secretService.set(attribute, oauth());
		expect(getCredentialsFromKeychain(profileDir)).toEqual({
			token: TOKEN,
			email: "dev@example.test",
		});
		h.secretService.delete(attribute);
		// Served from the cache, the store is not asked again.
		expect(getCredentialsFromKeychain(profileDir).token).toBe(TOKEN);
		expect(getCredentialsFromKeychain(profileDir, true).token).toBeNull();
		expect(logs()).not.toContain(TOKEN);
	});

	it("drops a malformed Secret Service token and uses the file when the store fails", () => {
		const attribute = secretAttribute(profileDir);
		h.secretService.set(attribute, oauth({ accessToken: "bogus" }));
		expect(getCredentialsFromKeychain(profileDir)).toEqual({ token: null, email: null });
		expect(logs()).toContain("Invalid token format for attribute");

		writeCredentialsFile(profileDir, oauth({ accessToken: NEW_TOKEN }));
		h.fail.set("secret-tool:lookup", new Error("D-Bus is locked"));
		expect(getCredentialsFromKeychain(profileDir, true).token).toBe(NEW_TOKEN);
	});

	it("reads only the file when secret-tool is not installed", () => {
		h.tools.secretTool = false;
		writeCredentialsFile(profileDir, oauth());
		expect(getCredentialsFromKeychain(profileDir).token).toBe(TOKEN);
		// The file is cached too, and its debug line never shows the token.
		expect(getCredentialsFromKeychain(profileDir).token).toBe(TOKEN);
		expect(logs()).not.toContain(TOKEN);
	});

	it("reports a file it cannot read, then reads it again after ten seconds", () => {
		vi.useFakeTimers({ toFake: ["Date"] });
		try {
			h.tools.secretTool = false;
			// A folder where the file should be: reading it fails.
			const file = path.join(profileDir, ".credentials.json");
			mkdirSync(file, { recursive: true });
			const failed = getCredentialsFromKeychain(profileDir);
			expect(failed.token).toBeNull();
			expect(failed.error).toMatch(/^Failed to read credentials: /);
			rmSync(file, { recursive: true });
			writeCredentialsFile(profileDir, oauth());
			expect(getCredentialsFromKeychain(profileDir)).toBe(failed);
			vi.setSystemTime(Date.now() + 10_001);
			expect(getCredentialsFromKeychain(profileDir).token).toBe(TOKEN);
		} finally {
			vi.useRealTimers();
		}
	});

});

describe("full credentials on Linux", () => {
	it("prefers a newer `claude /login` file over an older Secret Service copy", () => {
		h.secretService.set(secretAttribute(profileDir), oauth({ expiresAt: EXPIRES - 1 }));
		writeCredentialsFile(profileDir, oauth({ accessToken: NEW_TOKEN }));
		expect(getFullCredentialsFromKeychain(profileDir).token).toBe(NEW_TOKEN);

		h.secretService.set(secretAttribute(profileDir), oauth({ expiresAt: EXPIRES + 9 }));
		expect(getFullCredentialsFromKeychain(profileDir).token).toBe(TOKEN);
	});

	it("falls back to the file when the Secret Service is missing, empty or failing", () => {
		writeCredentialsFile(profileDir, oauth());
		expect(getFullCredentialsFromKeychain(profileDir).token).toBe(TOKEN);

		h.fail.set("secret-tool:lookup", new Error("D-Bus is locked"));
		expect(getFullCredentialsFromKeychain(profileDir).token).toBe(TOKEN);

		h.tools.secretTool = false;
		expect(getFullCredentialsFromKeychain(profileDir).token).toBe(TOKEN);
		expect(logs()).not.toContain(TOKEN);
	});

	it("drops a malformed Secret Service token", () => {
		h.secretService.set(secretAttribute(profileDir), oauth({ accessToken: "bogus" }));
		expect(getFullCredentialsFromKeychain(profileDir).token).toBeNull();
		expect(logs()).toContain("Invalid token format for attribute");
	});

	it("reads the default ~/.claude file without a profile folder", () => {
		h.tools.secretTool = false;
		writeCredentialsFile(path.join(h.home, ".claude"), oauth());
		expect(getFullCredentialsFromKeychain().token).toBe(TOKEN);
		expect(getFullCredentialsFromKeychain("~/.claude").token).toBe(TOKEN);
	});

	it("returns empty credentials for a broken, odd or malformed file", () => {
		h.tools.secretTool = false;
		const empty = { token: null, refreshToken: null, scopes: null };

		expect(getFullCredentialsFromKeychain(profileDir)).toMatchObject(empty);
		writeCredentialsFile(profileDir, "{not json");
		expect(getFullCredentialsFromKeychain(profileDir)).toMatchObject(empty);
		writeCredentialsFile(profileDir, JSON.stringify({ claudeAiOauth: "x" }));
		expect(getFullCredentialsFromKeychain(profileDir)).toMatchObject(empty);
		writeCredentialsFile(profileDir, JSON.stringify({ email: 3 }));
		expect(getFullCredentialsFromKeychain(profileDir)).toMatchObject(empty);
		writeCredentialsFile(profileDir, oauth({ accessToken: "bogus" }));
		expect(getFullCredentialsFromKeychain(profileDir)).toMatchObject({
			token: null,
			refreshToken: REFRESH,
		});

		rmSync(profileDir, { recursive: true });
		mkdirSync(path.join(profileDir, ".credentials.json"), { recursive: true });
		expect(getFullCredentialsFromKeychain(profileDir).error).toMatch(
			/^Failed to read credentials: /,
		);
	});

	it("checks each field of the stored JSON for the basic read too", () => {
		h.tools.secretTool = false;
		for (const bad of [
			{ claudeAiOauth: { accessToken: 1 } },
			{ claudeAiOauth: { email: 1 } },
			{ claudeAiOauth: { emailAddress: 1 } },
			{ claudeAiOauth: null },
			[],
		]) {
			writeCredentialsFile(profileDir, JSON.stringify(bad));
			const creds = getCredentialsFromKeychain(profileDir, true);
			expect(creds.token).toBeNull();
		}
		writeCredentialsFile(profileDir, "null");
		expect(getCredentialsFromKeychain(profileDir, true).token).toBeNull();
		writeCredentialsFile(profileDir, "{broken");
		expect(getCredentialsFromKeychain(profileDir, true).token).toBeNull();
		writeCredentialsFile(profileDir, oauth({ accessToken: "bogus", email: undefined }));
		expect(getCredentialsFromKeychain(profileDir, true)).toEqual({ token: null, email: null });
	});

	it("reads a Secret Service secret that is not JSON or not a credential as empty", () => {
		h.secretService.set(secretAttribute(profileDir), "{broken");
		expect(getFullCredentialsFromKeychain(profileDir).token).toBeNull();
		h.secretService.set(secretAttribute(profileDir), JSON.stringify({ email: false }));
		expect(getFullCredentialsFromKeychain(profileDir).token).toBeNull();
		expect(logs()).toContain("Invalid credential data structure");
	});
});

describe("saving refreshed tokens on Linux", () => {
	it("stores them in the Secret Service, keeping what the refresh does not return", () => {
		const attribute = secretAttribute(profileDir);
		h.secretService.set(attribute, oauth());
		expect(updateKeychainCredentials(profileDir, NEW_CREDS)).toEqual({ success: true });
		const stored = JSON.parse(h.secretService.get(attribute) ?? "");
		expect(stored.claudeAiOauth).toMatchObject({
			accessToken: NEW_TOKEN,
			subscriptionType: "max",
			scopes: ["user:inference"],
		});
		expect(existsSync(path.join(profileDir, ".credentials.json"))).toBe(false);
		expect(logs()).not.toContain(NEW_TOKEN);
	});

	it("writes the file when the Secret Service refuses or is absent", () => {
		writeCredentialsFile(profileDir, oauth());
		h.fail.set("secret-tool:store", new Error("locked"));
		expect(updateKeychainCredentials(profileDir, NEW_CREDS).success).toBe(true);
		const file = path.join(profileDir, ".credentials.json");
		const stored = JSON.parse(readFileSync(file, "utf-8"));
		expect(stored.claudeAiOauth).toMatchObject({
			accessToken: NEW_TOKEN,
			email: "dev@example.test",
			rateLimitTier: "default_claude_max_20x",
		});

		h.tools.secretTool = false;
		const fresh = path.join(h.home, "fresh");
		expect(updateKeychainCredentials(fresh, NEW_CREDS).success).toBe(true);
		if (!realPlatform.isWindows()) {
			expect(statSync(fresh).mode & 0o777).toBe(0o700);
			expect(statSync(path.join(fresh, ".credentials.json")).mode & 0o777).toBe(0o600);
		}
		const created = JSON.parse(readFileSync(path.join(fresh, ".credentials.json"), "utf-8"));
		expect(created.claudeAiOauth.scopes).toEqual([]);
	});

	it("reports a file it cannot write", () => {
		h.tools.secretTool = false;
		writeFileSync(path.join(h.home, "blocker"), "a file", "utf-8");
		const result = updateKeychainCredentials(path.join(h.home, "blocker"), NEW_CREDS);
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/^File update failed: /);
	});
});

describe("Windows", () => {
	beforeEach(() => {
		h.os = "windows";
	});

	const target = () => getKeychainServiceName(profileDir);
	const powershellCalls = () => h.calls.filter((c) => c.file.endsWith(".exe"));

	it("names a drive-letter profile with backslashes, as the Claude CLI does", () => {
		expect(normalizeWindowsPath("C:/Users/me/.claude")).toBe("C:\\Users\\me\\.claude");
		expect(normalizeWindowsPath("//server/share")).toBe("\\\\server\\share");
		expect(normalizeWindowsPath("relative/dir")).toBe("relative/dir");
		expect(getKeychainServiceName("C:/Users/me/.claude")).toBe(
			getKeychainServiceName("C:\\Users\\me\\.claude"),
		);
		h.os = "linux";
		expect(normalizeWindowsPath("C:/Users")).toBe("C:/Users");
	});

	it("reads ~/… profile files from the home folder", () => {
		writeCredentialsFile(path.join(h.home, ".claude"), oauth());
		expect(getCredentialsFromKeychain("~/.claude").token).toBe(TOKEN);
	});

	it("uses the file without starting PowerShell when it has a token", () => {
		writeCredentialsFile(profileDir, oauth());
		h.credman.set(target(), oauth({ accessToken: NEW_TOKEN }));
		expect(getCredentialsFromKeychain(profileDir).token).toBe(TOKEN);
		expect(getFullCredentialsFromKeychain(profileDir).token).toBe(TOKEN);
		expect(powershellCalls()).toEqual([]);
	});

	it("falls back to the Credential Manager, and caches what it read", () => {
		h.credman.set(target(), oauth());
		expect(getCredentialsFromKeychain(profileDir)).toEqual({
			token: TOKEN,
			email: "dev@example.test",
		});
		expect(getCredentialsFromKeychain(profileDir).token).toBe(TOKEN);
		expect(powershellCalls()).toHaveLength(1);
		expect(getFullCredentialsFromKeychain(profileDir)).toMatchObject({
			token: TOKEN,
			refreshToken: REFRESH,
			subscriptionType: "max",
		});
		expect(logs()).not.toContain(TOKEN);
	});

	it("returns the empty file result when neither store has a token", () => {
		expect(getCredentialsFromKeychain(profileDir)).toEqual({ token: null, email: null });
		expect(getFullCredentialsFromKeychain(profileDir).token).toBeNull();
	});

	it("drops a malformed Credential Manager token", () => {
		h.credman.set(target(), oauth({ accessToken: "bogus" }));
		expect(getCredentialsFromKeychain(profileDir)).toEqual({ token: null, email: null });
		expect(getFullCredentialsFromKeychain(profileDir).token).toBeNull();
		expect(logs().match(/Invalid token format for target/g)).toHaveLength(2);
	});

	it("reports a failing or missing PowerShell", () => {
		h.fail.set("credman:read", new Error("Add-Type failed"));
		expect(getCredentialsFromKeychain(profileDir).token).toBeNull();
		h.fail.set("credman:read", new Error("Add-Type failed"));
		expect(getFullCredentialsFromKeychain(profileDir).token).toBeNull();
		expect(logs()).toContain("Credential Manager access failed");

		h.tools.powershell = false;
		expect(getCredentialsFromKeychain(profileDir, true).token).toBeNull();
		expect(getFullCredentialsFromKeychain(profileDir).token).toBeNull();
	});

	it("writes the file first through an owner-only temp file, then the Credential Manager", () => {
		writeCredentialsFile(profileDir, oauth());
		expect(updateKeychainCredentials(profileDir, NEW_CREDS)).toEqual({ success: true });

		const file = path.join(profileDir, ".credentials.json");
		expect(JSON.parse(readFileSync(file, "utf-8")).claudeAiOauth).toMatchObject({
			accessToken: NEW_TOKEN,
			subscriptionType: "max",
		});
		expect(readdirSync(profileDir).filter((f) => f.endsWith(".tmp"))).toEqual([]);
		const icacls = h.calls.filter((c) => c.file === "icacls");
		expect(icacls[0].args[0]).toMatch(/\.credentials\.json\.\d+\.tmp$/);
		expect(icacls[1].args).toEqual([icacls[0].args[0], "/grant:r", `${userInfo().username}:F`]);
		expect(JSON.parse(h.credman.get(target()) ?? "").claudeAiOauth.accessToken).toBe(NEW_TOKEN);
		// The token travels base64-encoded, never inside the script text.
		const write = powershellCalls().find((c) => c.args.at(-1)?.includes("CredWrite("));
		expect(write?.args.at(-1)).not.toContain(NEW_TOKEN);
		expect(logs()).not.toContain(NEW_TOKEN);
	});

	it("restricts a new folder too, and still succeeds when icacls is refused", () => {
		const fresh = path.join(h.home, "fresh");
		h.fail.set("icacls", new Error("Access is denied."));
		expect(updateKeychainCredentials(fresh, NEW_CREDS).success).toBe(true);
		expect(h.calls.find((c) => c.file === "icacls")?.args).toEqual([fresh, "/inheritance:r"]);
		expect(logs()).toContain("Could not set restrictive file permissions");
		expect(existsSync(path.join(fresh, ".credentials.json"))).toBe(true);
	});

	it("keeps the file update when the Credential Manager write fails or is unavailable", () => {
		h.credmanWriteOutput = "FAILED";
		expect(updateKeychainCredentials(profileDir, NEW_CREDS).success).toBe(true);
		h.fail.set("credman:write", new Error("CredWrite failed"));
		expect(updateKeychainCredentials(profileDir, NEW_CREDS).success).toBe(true);
		expect(h.credman.size).toBe(0);

		h.tools.powershell = false;
		expect(updateKeychainCredentials(profileDir, NEW_CREDS).success).toBe(true);
		expect(h.credman.size).toBe(0);
	});

	it("stops before the Credential Manager when the file cannot be written", () => {
		mkdirSync(path.join(profileDir, ".credentials.json"), { recursive: true });
		const result = updateKeychainCredentials(profileDir, NEW_CREDS);
		expect(result.success).toBe(false);
		expect(result.error).toMatch(/^File update failed: /);
		expect(h.credman.size).toBe(0);
		expect(readdirSync(profileDir)).toEqual([".credentials.json"]);
	});
});

describe("unsupported platform", () => {
	it("returns errors instead of reading or writing anything", () => {
		h.os = "other";
		expect(getFullCredentialsFromKeychain(profileDir).error).toMatch(/^Unsupported platform/);
		expect(updateKeychainCredentials(profileDir, NEW_CREDS).error).toMatch(
			/^Unsupported platform/,
		);
		expect(h.calls).toEqual([]);
	});
});

describe("updateProfileSubscriptionMetadata", () => {
	it("copies the subscription from the stored credentials", () => {
		h.tools.secretTool = false;
		writeCredentialsFile(profileDir, oauth());
		const profile: { subscriptionType?: string | null; rateLimitTier?: string | null } = {};
		expect(updateProfileSubscriptionMetadata(profile, profileDir)).toEqual({
			subscriptionTypeUpdated: true,
			rateLimitTierUpdated: true,
			subscriptionType: "max",
			rateLimitTier: "default_claude_max_20x",
		});
		expect(profile).toEqual({ subscriptionType: "max", rateLimitTier: "default_claude_max_20x" });
	});

	it("keeps existing values with onlyIfMissing, and ignores empty credentials", () => {
		const creds = { subscriptionType: "pro", rateLimitTier: "tier" } as FullOAuthCredentials;
		const profile = { subscriptionType: "max", rateLimitTier: "old" };
		expect(updateProfileSubscriptionMetadata(profile, creds, { onlyIfMissing: true })).toEqual({
			subscriptionTypeUpdated: false,
			rateLimitTierUpdated: false,
		});
		expect(updateProfileSubscriptionMetadata(profile, creds).subscriptionType).toBe("pro");
		expect(profile).toEqual({ subscriptionType: "pro", rateLimitTier: "tier" });
		expect(
			updateProfileSubscriptionMetadata(profile, {} as FullOAuthCredentials),
		).toMatchObject({ subscriptionTypeUpdated: false, rateLimitTierUpdated: false });
	});
});
