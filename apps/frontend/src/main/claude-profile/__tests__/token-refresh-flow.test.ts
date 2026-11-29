// @vitest-environment node
/**
 * Keeping a profile's OAuth token valid, end to end: the real credential
 * store (a `.credentials.json` in a temporary home, as on Linux without a
 * Secret Service) and a simulated Anthropic token endpoint.
 */
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Reply = { status: number; body?: unknown; text?: string } | Error;

const h = await vi.hoisted(async () => {
	const fs = await import("node:fs");
	const os = await import("node:os");
	const p = await import("node:path");
	return {
		home: fs.mkdtempSync(p.join(os.tmpdir(), "token-refresh-")),
		replies: [] as Reply[],
		/** Runs when the endpoint receives a request, before it answers. */
		onRequest: undefined as (() => void) | undefined,
		requests: [] as URLSearchParams[],
	};
});

vi.mock("node:os", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:os")>();
	return { ...actual, homedir: () => h.home };
});

vi.mock("../../platform", () => ({
	isMacOS: () => false,
	isLinux: () => true,
	isWindows: () => false,
}));

// No Secret Service on this machine: credentials live in the file only.
vi.mock("node:fs", async (importOriginal) => {
	const actual = await importOriginal<typeof import("node:fs")>();
	const existsSync = (file: string) =>
		!String(file).endsWith("secret-tool") && actual.existsSync(file);
	return { ...actual, existsSync, default: { ...actual, existsSync } };
});

const OLD = "sk-ant-oat01-test-0000";
const NEW = "sk-ant-oat01-test-1111";
const OTHER = "sk-ant-oat01-test-2222";
const REFRESH = "sk-ant-ort01-test-0000";
const NEW_REFRESH = "sk-ant-ort01-test-1111";
const MINUTE = 60_000;

type Module = typeof import("../token-refresh");
let tr: Module;
let dir: string;

function writeCreds(
	configDir: string,
	fields: { accessToken?: string; refreshToken?: string; expiresAt?: number } = {},
): void {
	mkdirSync(configDir, { recursive: true });
	writeFileSync(
		path.join(configDir, ".credentials.json"),
		JSON.stringify({
			claudeAiOauth: {
				accessToken: OLD,
				refreshToken: REFRESH,
				expiresAt: Date.now() + 5 * MINUTE,
				scopes: ["user:inference"],
				subscriptionType: "max",
				...fields,
			},
		}),
		"utf-8",
	);
}

function stored(configDir = dir): Record<string, unknown> {
	return JSON.parse(readFileSync(path.join(configDir, ".credentials.json"), "utf-8"))
		.claudeAiOauth;
}

function granted(expiresIn = 8 * 3600): Reply {
	return {
		status: 200,
		body: { access_token: NEW, refresh_token: NEW_REFRESH, expires_in: expiresIn },
	};
}

const invalidGrant: Reply = {
	status: 400,
	body: { error: "invalid_grant", error_description: "Refresh token revoked" },
};

function logs(): string {
	return JSON.stringify([
		...vi.mocked(console.warn).mock.calls,
		...vi.mocked(console.error).mock.calls,
	]);
}

beforeEach(async () => {
	rmSync(h.home, { recursive: true, force: true });
	dir = path.join(h.home, ".claude-profiles", "work");
	h.replies = [];
	h.requests = [];
	h.onRequest = undefined;
	vi.stubEnv("DEBUG", "true");
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	vi.stubGlobal(
		"fetch",
		vi.fn(async (_url: string, init: { body: string }) => {
			h.requests.push(new URLSearchParams(init.body));
			h.onRequest?.();
			const reply = h.replies.shift() ?? new Error("no reply scripted");
			if (reply instanceof Error) throw reply;
			return {
				ok: reply.status < 400,
				status: reply.status,
				statusText: reply.status === 503 ? "Service Unavailable" : "Bad Request",
				json: async () => {
					if (reply.text !== undefined) return JSON.parse(reply.text);
					return reply.body;
				},
			};
		}),
	);
	vi.resetModules();
	tr = await import("../token-refresh");
	(await import("../credential-utils")).clearCredentialCache();
});

afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.unstubAllEnvs();
	vi.restoreAllMocks();
});

afterAll(() => {
	rmSync(h.home, { recursive: true, force: true });
});

describe("refreshOAuthToken", () => {
	it("retries a busy endpoint and a network error with backoff, then returns the new tokens", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		h.replies = [{ status: 503, text: "<html>" }, new Error("ECONNRESET"), granted()];
		const pending = tr.refreshOAuthToken(REFRESH, dir);
		await vi.advanceTimersByTimeAsync(999);
		expect(h.requests).toHaveLength(1);
		await vi.advanceTimersByTimeAsync(1);
		expect(h.requests).toHaveLength(2);
		await vi.advanceTimersByTimeAsync(2000);
		const result = await pending;
		expect(result).toMatchObject({
			success: true,
			accessToken: NEW,
			refreshToken: NEW_REFRESH,
			expiresIn: 8 * 3600,
		});
		expect(h.requests[0].get("grant_type")).toBe("refresh_token");
		expect(h.requests[0].get("refresh_token")).toBe(REFRESH);
		for (const secret of [REFRESH, NEW, NEW_REFRESH]) {
			expect(logs()).not.toContain(secret);
		}
	});

	it("gives up after three failed attempts", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		h.replies = [{ status: 503, body: {} }, { status: 503, body: {} }, { status: 503, body: {} }];
		const pending = tr.refreshOAuthToken(REFRESH);
		await vi.advanceTimersByTimeAsync(3000);
		expect(await pending).toEqual({
			success: false,
			error: "HTTP 503: Service Unavailable",
			errorCode: "network_error",
		});
	});

	it("rejects an answer without an access token, and defaults the lifetime to eight hours", async () => {
		h.replies = [{ status: 200, body: { refresh_token: NEW_REFRESH } }];
		expect(await tr.refreshOAuthToken(REFRESH)).toMatchObject({
			success: false,
			errorCode: "invalid_response",
		});
		h.replies = [{ status: 200, body: { access_token: NEW } }];
		expect((await tr.refreshOAuthToken(REFRESH)).expiresIn).toBe(28800);
	});
});

describe("agent guard", () => {
	it("knows which profiles have an agent running, ~ included", () => {
		tr.markAgentRunning("~/.claude-profiles/work");
		expect(tr.isAgentRunning(dir)).toBe(true);
		tr.markAgentRunning(undefined);
		expect(tr.isAgentRunning(undefined)).toBe(true);
		tr.markAgentStopped(dir);
		expect(tr.isAgentRunning("~/.claude-profiles/work")).toBe(false);
	});
});

describe("ensureValidToken", () => {
	it("keeps a token that is still valid for long", async () => {
		writeCreds(dir, { expiresAt: Date.now() + 2 * 3600_000 });
		expect(await tr.ensureValidToken(dir)).toEqual({ token: OLD, wasRefreshed: false });
		expect(h.requests).toEqual([]);
	});

	it("refreshes a token near expiry, saves it and tells the caller", async () => {
		writeCreds(dir);
		h.replies = [granted()];
		const onRefreshed = vi.fn();
		expect(await tr.ensureValidToken(dir, onRefreshed)).toEqual({
			token: NEW,
			wasRefreshed: true,
		});
		expect(stored()).toMatchObject({
			accessToken: NEW,
			refreshToken: NEW_REFRESH,
			scopes: ["user:inference"],
			subscriptionType: "max",
		});
		expect(onRefreshed).toHaveBeenCalledWith(dir, NEW, NEW_REFRESH, expect.any(Number));
		expect(logs()).not.toContain(NEW_REFRESH);
	});

	it("lets concurrent callers share one refresh", async () => {
		writeCreds(dir);
		h.replies = [granted()];
		const [a, b] = await Promise.all([tr.ensureValidToken(dir), tr.ensureValidToken(dir)]);
		expect(a).toEqual({ token: NEW, wasRefreshed: true });
		expect(b).toBe(a);
		expect(h.requests).toHaveLength(1);
	});

	it("waits a minute before refreshing the same profile again, unless forced", async () => {
		writeCreds(dir);
		// A short-lived answer: the new token is itself near expiry.
		h.replies = [granted(60)];
		await tr.ensureValidToken(dir);
		expect(await tr.ensureValidToken(dir)).toEqual({
			token: NEW,
			wasRefreshed: false,
			error: "Refresh skipped: cooldown after recent refresh",
		});
		h.replies = [{ status: 200, body: { access_token: OTHER, refresh_token: REFRESH } }];
		expect(await tr.ensureValidToken(dir, undefined, { forceRefresh: true })).toEqual({
			token: OTHER,
			wasRefreshed: true,
		});
		expect(h.requests).toHaveLength(2);
		expect(logs()).not.toContain(OTHER);
	});

	it("never refreshes the token an agent is using", async () => {
		writeCreds(dir);
		tr.markAgentRunning(dir);
		expect(await tr.ensureValidToken(dir)).toEqual({
			token: OLD,
			wasRefreshed: false,
			error: "Refresh skipped: agent process running with this token",
		});
		expect(await tr.reactiveTokenRefresh(dir)).toMatchObject({ token: null });
		expect(h.requests).toEqual([]);
	});

	it("reports unreadable, empty or refresh-less credentials", async () => {
		mkdirSync(path.join(dir, ".credentials.json"), { recursive: true });
		expect((await tr.ensureValidToken(dir)).error).toMatch(/^Failed to read credentials: /);
		expect((await tr.reactiveTokenRefresh(dir)).error).toMatch(/^Failed to read credentials: /);

		const empty = path.join(h.home, "empty");
		expect(await tr.ensureValidToken(empty)).toEqual({
			token: null,
			wasRefreshed: false,
			error: "No access token found in credentials",
			errorCode: "missing_credentials",
		});

		const noRefresh = path.join(h.home, "no-refresh");
		writeCreds(noRefresh, { refreshToken: "" });
		expect(await tr.ensureValidToken(noRefresh)).toEqual({
			token: OLD,
			wasRefreshed: false,
			error: "Token expired but no refresh token available",
		});
		expect((await tr.reactiveTokenRefresh(noRefresh)).error).toBe(
			"No refresh token available for reactive refresh",
		);
	});

	it("keeps the old token through a passing outage", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout"] });
		writeCreds(dir);
		h.replies = [new Error("offline"), new Error("offline"), new Error("offline")];
		const pending = tr.ensureValidToken(dir);
		await vi.advanceTimersByTimeAsync(3000);
		expect(await pending).toEqual({
			token: OLD,
			wasRefreshed: false,
			error: "Token refresh failed: offline",
			errorCode: "network_error",
		});
	});

	it("adopts the token another process just saved when its refresh token was revoked", async () => {
		writeCreds(dir);
		h.replies = [invalidGrant];
		// The CLI refreshes first and saves its own new token.
		h.onRequest = () => writeCreds(dir, { accessToken: OTHER, expiresAt: Date.now() + 3600_000 });
		expect(await tr.ensureValidToken(dir)).toEqual({ token: OTHER, wasRefreshed: true });
	});

	it("asks for a new sign-in, pointing at a login saved in ~/.claude, and warns once", async () => {
		writeCreds(dir);
		writeCreds(path.join(h.home, ".claude"), {
			accessToken: OTHER,
			expiresAt: Date.now() + 3600_000,
		});
		h.replies = [invalidGrant, invalidGrant, invalidGrant];
		const failed = {
			token: null,
			wasRefreshed: false,
			error: "Token refresh failed: Token refresh failed: Refresh token revoked",
			errorCode: "invalid_grant",
			reauthHint: "login_in_default_config_dir",
		};
		expect(await tr.ensureValidToken(dir)).toEqual(failed);
		expect(await tr.ensureValidToken(dir)).toEqual(failed);
		const warning = /does not update WorkPilot profiles/g;
		expect(logs().match(warning)).toHaveLength(1);
		tr.resetDefaultStoreLoginWarning(dir);
		await tr.ensureValidToken(dir);
		expect(logs().match(warning)).toHaveLength(2);
		tr.resetDefaultStoreLoginWarning();
	});

	it("gives no ~/.claude hint to the default profile itself", async () => {
		writeCreds(path.join(h.home, ".claude"));
		h.replies = [invalidGrant];
		const result = await tr.ensureValidToken(undefined);
		expect(result).toMatchObject({ token: null, errorCode: "invalid_grant" });
		expect(result).not.toHaveProperty("reauthHint");
	});

	it("still returns the new token when it cannot be saved", async () => {
		writeCreds(dir);
		h.replies = [granted()];
		// Something replaces the file by a folder while the refresh is in flight.
		h.onRequest = () => {
			rmSync(path.join(dir, ".credentials.json"));
			mkdirSync(path.join(dir, ".credentials.json"));
		};
		expect(await tr.ensureValidToken(dir)).toEqual({
			token: NEW,
			wasRefreshed: true,
			persistenceFailed: true,
		});
		expect(logs()).toContain("Failed to persist refreshed tokens");
	});

	it("waits for the refresh already running for the default profile", async () => {
		writeCreds(path.join(h.home, ".claude"));
		h.replies = [granted()];
		const first = tr.ensureValidToken("~/.claude");
		const second = tr.ensureValidToken("~/.claude");
		expect(await second).toBe(await first);
	});
});

describe("reactiveTokenRefresh", () => {
	it("refreshes a token the API refused, saves it and tells the caller", async () => {
		writeCreds(dir, { expiresAt: Date.now() + 5 * 3600_000 });
		h.replies = [granted()];
		const onRefreshed = vi.fn();
		expect(await tr.reactiveTokenRefresh("~/.claude-profiles/work", onRefreshed)).toEqual({
			token: NEW,
			wasRefreshed: true,
		});
		expect(stored().accessToken).toBe(NEW);
		expect(onRefreshed).toHaveBeenCalledWith(dir, NEW, NEW_REFRESH, expect.any(Number));
	});

	it("adopts a token saved by another process, else reports the failure", async () => {
		writeCreds(dir);
		h.replies = [invalidGrant];
		h.onRequest = () => writeCreds(dir, { accessToken: OTHER, expiresAt: Date.now() + 3600_000 });
		expect(await tr.reactiveTokenRefresh(dir)).toEqual({ token: OTHER, wasRefreshed: true });

		h.onRequest = undefined;
		h.replies = [invalidGrant];
		expect(await tr.reactiveTokenRefresh(dir)).toEqual({
			token: null,
			wasRefreshed: false,
			error: "Reactive refresh failed: Token refresh failed: Refresh token revoked",
			errorCode: "invalid_grant",
		});

		h.replies = [{ status: 200, body: {} }];
		expect((await tr.reactiveTokenRefresh(dir)).errorCode).toBe("invalid_response");
	});

	it("still returns the new token when it cannot be saved", async () => {
		writeCreds(dir);
		h.replies = [granted()];
		h.onRequest = () => {
			rmSync(path.join(dir, ".credentials.json"));
			mkdirSync(path.join(dir, ".credentials.json"));
		};
		expect(await tr.reactiveTokenRefresh(dir)).toEqual({
			token: NEW,
			wasRefreshed: true,
			persistenceFailed: true,
		});
	});
});
