/**
 * The connection mode and the server URL come from the renderer. Only the two
 * modes and an http(s) URL are kept, and the session stays with the server
 * that opened it.
 */

import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
	app: { getPath: () => path.join(os.tmpdir(), "workpilot-mode-switch-test") },
	safeStorage: { isEncryptionAvailable: () => false },
}));
vi.mock("../secret-storage", () => ({ asyncEncryptionUsable: async () => false }));

import {
	adminApi,
	getAccessToken,
	getAuthState,
	getServerUrl,
	loginLocal,
	logout,
	setMode,
} from "../server-connection";

const BASE = "https://server.example.test";
const OTHER = "https://other.example.test";
const ACCESS = "test-access-1111"; // pragma: allowlist secret

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
	ok: true,
	status: 200,
	text: async () =>
		JSON.stringify({
			access_token: ACCESS,
			refresh_token: "test-refresh-1111", // pragma: allowlist secret
			expires_in: 3600,
			user: { id: "u1", email: "dev@example.test" },
		}),
	json: async () => ({}),
}));

function authorizationsSentTo(origin: string): string[] {
	return fetchMock.mock.calls
		.filter(([url]) => String(url).startsWith(origin))
		.map(([, init]) => new Headers(init?.headers).get("Authorization") ?? "")
		.filter(Boolean);
}

beforeEach(async () => {
	vi.stubGlobal("fetch", fetchMock);
	expect(setMode("server", BASE)).toBe(true);
	expect((await loginLocal("dev@example.test", "test-password-1111")).ok).toBe(true); // pragma: allowlist secret
	expect(getAccessToken()).toBe(ACCESS);
	fetchMock.mockClear();
});

afterEach(async () => {
	await logout();
	setMode("local");
	vi.unstubAllGlobals();
});

describe("switching the server", () => {
	it("ends the session when the server URL changes", async () => {
		expect(setMode("server", OTHER)).toBe(true);

		expect(getServerUrl()).toBe(OTHER);
		expect(getAccessToken()).toBeNull();
		expect(getAuthState().isAuthenticated).toBe(false);
		await adminApi.listRoles();
		expect(authorizationsSentTo(OTHER)).toEqual([]);
	});

	it("keeps the session for the same server", () => {
		expect(setMode("server", `${BASE}/`)).toBe(true);
		expect(setMode("server")).toBe(true);
		expect(getAccessToken()).toBe(ACCESS);
	});

	it("ends the session in local mode", () => {
		expect(setMode("local")).toBe(true);
		expect(getAccessToken()).toBeNull();
	});

	it.each([
		"javascript:alert(1)",
		"file:///etc/passwd",
		"ftp://server.example.test",
		"https://user:pw@other.example.test", // pragma: allowlist secret
		"not a url",
		42,
		{},
	])("refuses the server URL %p and changes nothing", (url) => {
		expect(setMode("server", url)).toBe(false);
		expect(getServerUrl()).toBe(BASE);
		expect(getAccessToken()).toBe(ACCESS);
	});

	it.each(["remote", "", null, 1, "Server"])("refuses the mode %p and changes nothing", (mode) => {
		expect(setMode(mode, OTHER)).toBe(false);
		expect(getAuthState().mode).toBe("server");
		expect(getServerUrl()).toBe(BASE);
		expect(getAccessToken()).toBe(ACCESS);
	});
});
