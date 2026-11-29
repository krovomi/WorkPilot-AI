/**
 * The server-mode connection against a scripted server: signing in, the
 * token pair kept in the main process, the refresh shared by concurrent
 * callers, the organization header, and the state persisted across restarts.
 */

import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ userData: "", encryption: true }));

vi.mock("electron", () => ({
	app: { getPath: () => h.userData },
	safeStorage: {
		encryptStringAsync: async (text: string) => Buffer.from(`sealed:${text}`),
		decryptStringAsync: async (buffer: Buffer) => ({ result: buffer.toString().replace(/^sealed:/, "") }),
	},
}));
vi.mock("../secret-storage", () => ({ asyncEncryptionUsable: async () => h.encryption }));

type Connection = typeof import("../server-connection");

interface Call {
	url: string;
	method: string;
	headers: Record<string, string>;
	body: unknown;
}

type Reply = { status?: number; body?: unknown; text?: string; throws?: string };

const USER = { id: "u1", email: "dev@example.test", display_name: "Dev", role: "member" };
const tokens = (n: number, expires = 3600) => ({
	access_token: `access-test-${n}`,
	refresh_token: `refresh-test-${n}`,
	expires_in: expires,
	user: USER,
});

/** A server answering each path from its route, or from a queue of answers. */
function server(routes: Record<string, Reply | Reply[] | ((call: Call) => Reply)>): Call[] {
	const calls: Call[] = [];
	vi.stubGlobal(
		"fetch",
		vi.fn(async (url: string, init: RequestInit = {}) => {
			const call: Call = {
				url,
				method: init.method ?? "GET",
				headers: (init.headers ?? {}) as Record<string, string>,
				body: init.body ? JSON.parse(String(init.body)) : undefined,
			};
			calls.push(call);
			const key = Object.keys(routes).find((route) => new URL(url).pathname + new URL(url).search === route)
				?? Object.keys(routes).find((route) => new URL(url).pathname === route);
			let reply: Reply = { status: 404, text: "" };
			if (key) {
				const route = routes[key];
				reply = typeof route === "function" ? route(call) : Array.isArray(route) ? (route.length > 1 ? (route.shift() as Reply) : route[0]) : route;
			}
			if (reply.throws) throw new Error(reply.throws);
			const status = reply.status ?? 200;
			const text = reply.text ?? (reply.body === undefined ? "" : JSON.stringify(reply.body));
			return {
				ok: status >= 200 && status < 300,
				status,
				text: async () => text,
				json: async () => JSON.parse(text),
			};
		}),
	);
	return calls;
}

let conn: Connection;
const statePath = () => path.join(h.userData, "server-connection.json");
const persisted = async () => {
	await conn.flushPersistedState();
	return JSON.parse(readFileSync(statePath(), "utf-8"));
};

async function fresh(): Promise<Connection> {
	vi.resetModules();
	conn = await import("../server-connection");
	return conn;
}

async function signedIn(): Promise<Connection> {
	await fresh();
	conn.setMode("server", "https://wp.example.test/");
	server({ "/auth/login": { body: tokens(1) } });
	expect(await conn.loginLocal("dev@example.test", "pw-test")).toEqual({ ok: true, user: USER });
	return conn;
}

beforeEach(() => {
	h.userData = mkdtempSync(path.join(tmpdir(), "wp-server-conn-"));
	h.encryption = true;
	vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(async () => {
	await conn?.logout();
	await conn?.flushPersistedState();
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	rmSync(h.userData, { recursive: true, force: true });
});

describe("modes", () => {
	it("starts in local mode, unconfigured, and remembers a server choice without its trailing slash", async () => {
		await fresh();
		expect(conn.getAuthState()).toEqual({ mode: "local", serverUrl: null, user: null, isAuthenticated: false, configured: false });
		expect(conn.isServerMode()).toBe(false);
		conn.setMode("server", "https://wp.example.test///");
		expect(conn.isServerMode()).toBe(true);
		expect(conn.getServerUrl()).toBe("https://wp.example.test");
		expect(conn.getAuthState().configured).toBe(true);
		expect(await persisted()).toEqual({ mode: "server", serverUrl: "https://wp.example.test", encryptedRefreshToken: null });

		conn.setMode("server");
		expect(conn.getServerUrl()).toBe("https://wp.example.test");
	});

	it("drops the session when going back to local mode", async () => {
		await signedIn();
		conn.setActiveOrg("org-1");
		conn.setMode("local");
		expect(conn.getAuthState()).toMatchObject({ mode: "local", isAuthenticated: false, user: null });
		expect(conn.getActiveOrgId()).toBeNull();
		expect(conn.getAccessToken()).toBeNull();
	});
});

describe("signing in", () => {
	it("keeps the access token in memory and only the sealed refresh token on disk", async () => {
		await signedIn();
		expect(conn.getAccessToken()).toBe("access-test-1");
		expect(conn.getAuthState()).toMatchObject({ isAuthenticated: true, user: USER });
		const saved = await persisted();
		expect(Buffer.from(saved.encryptedRefreshToken, "base64").toString()).toBe("sealed:refresh-test-1");
		expect(readFileSync(statePath(), "utf-8")).not.toContain("access-test-1");
	});

	it("persists no refresh token when the OS cannot encrypt it", async () => {
		h.encryption = false;
		await signedIn();
		expect((await persisted()).encryptedRefreshToken).toBeNull();
	});

	it("tells listeners once per session, not on a refresh, even when one of them fails", async () => {
		await fresh();
		conn.setMode("server", "https://wp.example.test");
		const heard = vi.fn();
		const off = conn.onServerSignedIn(() => {
			throw new Error("listener broke");
		});
		conn.onServerSignedIn(heard);
		server({ "/auth/login": { body: tokens(1) }, "/auth/refresh": { body: tokens(2) } });
		await conn.loginLocal("dev@example.test", "pw-test");
		await conn.refreshSession();
		expect(heard).toHaveBeenCalledTimes(1);
		expect(console.warn).toHaveBeenCalledWith("[server-connection] A sign-in listener failed:", expect.any(Error));
		off();
	});

	it("signs in with an Entra or OpenID Connect id token, and accepts an invitation", async () => {
		await fresh();
		conn.setMode("server", "https://wp.example.test");
		const calls = server({
			"/auth/oidc/exchange": { body: tokens(1) },
			"/auth/sso/exchange": { body: tokens(2) },
			"/auth/invitations/accept": { body: tokens(3) },
		});
		expect(await conn.loginWithEntraIdToken("id-test-1")).toEqual({ ok: true, user: USER });
		expect(await conn.loginWithSsoIdToken("id-test-2")).toEqual({ ok: true, user: USER });
		expect(await conn.acceptInvite("inv-test", "Dev", "pw-test")).toEqual({ ok: true, user: USER });
		expect(calls.map((c) => [c.url, c.body])).toEqual([
			["https://wp.example.test/auth/oidc/exchange", { id_token: "id-test-1" }],
			["https://wp.example.test/auth/sso/exchange", { id_token: "id-test-2" }],
			["https://wp.example.test/auth/invitations/accept", { token: "inv-test", display_name: "Dev", password: "pw-test" }],
		]);
		expect(conn.getAccessToken()).toBe("access-test-3");
	});

	it("passes on the server's refusal, its raw text, its status, or the network error", async () => {
		await fresh();
		expect(await conn.loginLocal("a", "b")).toEqual({ ok: false, error: "No server URL configured" });
		conn.setMode("server", "https://wp.example.test");
		server({ "/auth/login": [{ status: 401, body: { detail: "Bad password" } }, { status: 500, body: {} }, { status: 502, text: "Bad gateway" }, { status: 503, text: "" }, { throws: "ECONNREFUSED" }] });
		expect(await conn.loginLocal("a", "b")).toEqual({ ok: false, error: "Bad password" });
		expect(await conn.loginLocal("a", "b")).toEqual({ ok: false, error: "HTTP 500" });
		expect(await conn.loginLocal("a", "b")).toEqual({ ok: false, error: "Bad gateway" });
		expect(await conn.loginLocal("a", "b")).toEqual({ ok: false, error: "HTTP 503" });
		expect(await conn.loginLocal("a", "b")).toEqual({ ok: false, error: "ECONNREFUSED" });
		for (const fn of [conn.loginWithEntraIdToken, conn.loginWithSsoIdToken]) {
			server({});
			expect(await fn("x")).toEqual({ ok: false, error: "HTTP 404" });
		}
		server({});
		expect(await conn.acceptInvite("x", "y", "z")).toEqual({ ok: false, error: "HTTP 404" });
	});
});

describe("public endpoints", () => {
	it("reads a server's sign-in options", async () => {
		await fresh();
		const calls = server({ "/auth/config": [{ body: { local_enabled: true, entra_enabled: false } }, { status: 500 }, { throws: "offline" }] });
		expect(await conn.getServerAuthConfig("https://wp.example.test/")).toEqual({
			ok: true,
			data: { local_enabled: true, entra_enabled: false },
		});
		expect(calls[0].url).toBe("https://wp.example.test/auth/config");
		expect(await conn.getServerAuthConfig("https://wp.example.test")).toEqual({ ok: false, error: "HTTP 500" });
		expect(await conn.getServerAuthConfig("https://wp.example.test")).toEqual({ ok: false, error: "offline" });
	});

	it("looks an invitation up with its token in the body, never the URL", async () => {
		await fresh();
		const calls = server({
			"/auth/invitations/lookup": [
				{ body: { email: "new@example.test", role: "member" } },
				{ status: 404, body: { detail: "Unknown invitation" } },
				{ status: 410, body: {} },
				{ status: 400, text: "nope" },
				{ throws: "offline" },
			],
		});
		expect(await conn.lookupInvite("https://wp.example.test/", "inv-test")).toEqual({
			ok: true,
			data: { email: "new@example.test", role: "member" },
		});
		expect(calls[0]).toMatchObject({ method: "POST", url: "https://wp.example.test/auth/invitations/lookup", body: { token: "inv-test" } });
		expect(await conn.lookupInvite("https://wp.example.test", "x")).toEqual({ ok: false, error: "Unknown invitation" });
		expect(await conn.lookupInvite("https://wp.example.test", "x")).toEqual({ ok: false, error: "HTTP 410" });
		expect(await conn.lookupInvite("https://wp.example.test", "x")).toEqual({ ok: false, error: "HTTP 400" });
		expect(await conn.lookupInvite("https://wp.example.test", "x")).toEqual({ ok: false, error: "offline" });
	});
});

describe("authenticated requests", () => {
	it("refuses without a server or a session", async () => {
		await fresh();
		expect(await conn.authedFetch("/x", "GET")).toEqual({ ok: false, error: "No server URL configured" });
		conn.setMode("server", "https://wp.example.test");
		expect(await conn.authedFetch("/x", "GET")).toEqual({ ok: false, error: "Not authenticated" });
	});

	it("sends the token and the chosen organization, as JSON or as text", async () => {
		await signedIn();
		const calls = server({
			"/things": [{ body: { n: 1 } }, { text: "" }, { text: "a,b\n1,2" }],
		});
		expect(await conn.authedFetch("/things", "POST", { q: 1 })).toEqual({ ok: true, data: { n: 1 } });
		expect(calls[0].headers).toEqual({ "Content-Type": "application/json", Authorization: "Bearer access-test-1" });
		expect(calls[0].body).toEqual({ q: 1 });
		conn.setActiveOrg("org-9");
		expect(await conn.authedFetch("/things", "GET")).toEqual({ ok: true, data: null });
		expect(calls[1].headers["X-WorkPilot-Org"]).toBe("org-9");
		expect(calls[1].body).toBeUndefined();
		expect(await conn.authedFetch("/things", "GET", undefined, "text")).toEqual({ ok: true, data: "a,b\n1,2" });
	});

	it("refreshes an expired token once for every request that met it, then sends them again", async () => {
		await signedIn();
		let refreshes = 0;
		const calls = server({
			"/auth/refresh": () => {
				refreshes++;
				return { body: tokens(2) };
			},
			"/data": (call) => (call.headers.Authorization === "Bearer access-test-1" ? { status: 401, body: { detail: "expired" } } : { body: { fine: true } }),
		});
		const [a, b] = await Promise.all([conn.authedFetch("/data", "GET"), conn.authedFetch("/data", "GET")]);
		expect(a).toEqual({ ok: true, data: { fine: true } });
		expect(b).toEqual({ ok: true, data: { fine: true } });
		expect(refreshes).toBe(1);
		expect(calls.find((c) => c.url.endsWith("/auth/refresh"))?.body).toEqual({ refresh_token: "refresh-test-1" });
	});

	it("passes on a refusal that a refresh cannot fix, and a network failure", async () => {
		await signedIn();
		server({
			"/auth/refresh": { status: 401, body: { detail: "revoked" } },
			"/data": [{ status: 401, body: { detail: "expired" } }],
		});
		expect(await conn.authedFetch("/data", "GET")).toEqual({ ok: false, error: "expired" });
		expect(conn.getAuthState().isAuthenticated).toBe(false);
		expect(console.warn).toHaveBeenCalledWith("[server-connection] Refresh failed:", "revoked");

		await signedIn();
		server({ "/data": [{ status: 403, body: {} }, { status: 500, text: "boom" }, { status: 500, text: "" }, { throws: "reset" }] });
		expect(await conn.authedFetch("/data", "GET")).toEqual({ ok: false, error: "HTTP 403" });
		expect(await conn.authedFetch("/data", "GET")).toEqual({ ok: false, error: "boom" });
		expect(await conn.authedFetch("/data", "GET")).toEqual({ ok: false, error: "HTTP 500" });
		expect(await conn.authedFetch("/data", "GET")).toEqual({ ok: false, error: "reset" });
	});
});

describe("refresh, logout and restore", () => {
	it("refreshes a minute before the token expires, and logs a scheduled refresh that fails", async () => {
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		await fresh();
		conn.setMode("server", "https://wp.example.test");
		server({ "/auth/login": { body: tokens(1, 120) }, "/auth/refresh": [{ body: tokens(2, 10) }, { status: 401 }] });
		await conn.loginLocal("a", "b");
		await vi.advanceTimersByTimeAsync(59_000);
		expect(conn.getAccessToken()).toBe("access-test-1");
		await vi.advanceTimersByTimeAsync(1_000);
		expect(conn.getAccessToken()).toBe("access-test-2");
		await vi.advanceTimersByTimeAsync(30_000);
		expect(conn.getAccessToken()).toBeNull();

		server({ "/auth/login": { body: tokens(3, 3600) } });
		await conn.loginLocal("a", "b");
		vi.stubGlobal("fetch", () => {
			throw new Error("unreachable");
		});
		await vi.advanceTimersByTimeAsync(3_540_000);
		expect(conn.getAccessToken()).toBeNull();
	});

	it("does not refresh without a refresh token", async () => {
		await fresh();
		expect(await conn.refreshSession()).toBe(false);
	});

	it("tells the server on logout, and signs out even when it cannot be reached", async () => {
		await signedIn();
		const calls = server({ "/auth/logout": { throws: "offline" } });
		await conn.logout();
		expect(calls[0].body).toEqual({ refresh_token: "refresh-test-1" });
		expect(conn.getAuthState().isAuthenticated).toBe(false);
		expect((await persisted()).encryptedRefreshToken).toBeNull();
		server({});
		await conn.logout();
	});

	it("restores the session saved by a previous run, once even when asked twice", async () => {
		await signedIn();
		await conn.flushPersistedState();
		await fresh();
		await conn.loadPersistedState();
		expect(conn.getAuthState()).toMatchObject({ mode: "server", serverUrl: "https://wp.example.test", configured: true, isAuthenticated: false });
		const calls = server({ "/auth/refresh": { body: tokens(2) } });
		const [a, b] = await Promise.all([conn.restoreSession(), conn.restoreSession()]);
		expect([a, b]).toEqual([true, true]);
		expect(calls).toHaveLength(1);
		expect(await conn.restoreSession()).toBe(true);
		expect(calls).toHaveLength(1);
	});

	it("restores nothing in local mode, without a saved token, or from a damaged file", async () => {
		await fresh();
		await conn.loadPersistedState();
		expect(conn.getAuthState().configured).toBe(false);
		expect(await conn.restoreSession()).toBe(false);

		writeFileSync(statePath(), JSON.stringify({ mode: "elsewhere", serverUrl: "", encryptedRefreshToken: Buffer.from("sealed:r").toString("base64") }));
		h.encryption = false;
		await fresh();
		await conn.loadPersistedState();
		expect(conn.getAuthState()).toMatchObject({ mode: "local", serverUrl: null, configured: true });
		expect(await conn.restoreSession()).toBe(false);

		writeFileSync(statePath(), "{broken");
		await fresh();
		await conn.loadPersistedState();
		expect(console.error).toHaveBeenCalledWith("[server-connection] Failed to load persisted state:", expect.any(Error));
	});

	it("reports a state it could not write", async () => {
		await fresh();
		rmSync(h.userData, { recursive: true, force: true });
		conn.setMode("server", "https://wp.example.test");
		await conn.flushPersistedState();
		expect(existsSync(statePath())).toBe(false);
		expect(console.error).toHaveBeenCalledWith("[server-connection] Failed to persist state:", expect.any(Error));
	});
});

describe("organizations and administration", () => {
	it("adopts the organization the server resolved, unless one was chosen", async () => {
		await signedIn();
		server({ "/auth/me/permissions": [{ body: { org_id: "org-1", permissions: [] } }, { body: { org_id: "org-2" } }, { body: { org_id: null } }] });
		await conn.fetchMyPermissions();
		expect(conn.getActiveOrgId()).toBe("org-1");
		await conn.fetchMyPermissions();
		expect(conn.getActiveOrgId()).toBe("org-1");
		conn.setActiveOrg(null);
		await conn.fetchMyPermissions();
		expect(conn.getActiveOrgId()).toBeNull();
	});

	it("switches organization with the pair the server binds to it", async () => {
		await signedIn();
		server({ "/auth/switch-org": [{ body: tokens(5) }, { status: 403, body: { detail: "Not a member" } }] });
		expect(await conn.switchOrg("org-5")).toEqual({ ok: true, data: true });
		expect(conn.getAccessToken()).toBe("access-test-5");
		expect(conn.getActiveOrgId()).toBe("org-5");
		expect(await conn.switchOrg("org-6")).toEqual({ ok: false, error: "Not a member" });
		expect(conn.getActiveOrgId()).toBe("org-5");
	});

	it("manages invitations", async () => {
		await signedIn();
		const calls = server({ "/auth/invitations": { body: [] }, "/auth/invitations/a%2Fb": { body: { revoked: true } } });
		await conn.createInvite({ email: "new@example.test", role: "member" });
		await conn.listInvites();
		expect(await conn.revokeInvite("a/b")).toEqual({ ok: true, data: { revoked: true } });
		expect(calls.map((c) => [c.method, new URL(c.url).pathname])).toEqual([
			["POST", "/auth/invitations"],
			["GET", "/auth/invitations"],
			["DELETE", "/auth/invitations/a%2Fb"],
		]);
	});

	it("maps each administration call to its route", async () => {
		await signedIn();
		const calls: Call[] = [];
		vi.stubGlobal("fetch", async (url: string, init: RequestInit = {}) => {
			calls.push({ url, method: init.method ?? "GET", headers: {}, body: init.body ? JSON.parse(String(init.body)) : undefined });
			return { ok: true, status: 200, text: async () => "{}" };
		});
		const api = conn.adminApi;
		await api.permissions();
		await api.listRoles();
		await api.createRole({ slug: "qa", name: "QA", permissions: [] });
		await api.updateRole("r1", { name: "QA+" });
		await api.deleteRole("r1");
		await api.listMembers();
		await api.addMember({ email: "x@example.test", role_slug: "qa" });
		await api.updateMemberRole("u2", "qa");
		await api.removeMember("u2");
		await api.listOrgs();
		await api.createOrg({ name: "Acme", slug: "acme" });
		await api.updateOrg("o1", { is_active: false });
		await api.deleteOrg("o1");
		await api.listUsers();
		await api.deactivateUser("u3");
		await api.activateUser("u3");
		await api.listSessions();
		await api.revokeSessions("u3");
		await api.getQuotas();
		await api.setQuotas({ max_users: 10 });
		await api.listAudit();
		await api.listAudit({ action: "login", limit: 20, offset: 40 });
		await api.overview();
		expect(calls.map((c) => `${c.method} ${new URL(c.url).pathname}${new URL(c.url).search}`)).toEqual([
			"GET /admin/permissions",
			"GET /admin/roles",
			"POST /admin/roles",
			"PATCH /admin/roles/r1",
			"DELETE /admin/roles/r1",
			"GET /admin/members",
			"POST /admin/members",
			"PATCH /admin/members/u2",
			"DELETE /admin/members/u2",
			"GET /admin/orgs",
			"POST /admin/orgs",
			"PATCH /admin/orgs/o1",
			"DELETE /admin/orgs/o1",
			"GET /admin/users",
			"POST /admin/users/u3/deactivate",
			"POST /admin/users/u3/activate",
			"GET /admin/sessions",
			"DELETE /admin/sessions/u3",
			"GET /admin/quotas",
			"PUT /admin/quotas",
			"GET /admin/audit",
			"GET /admin/audit?action=login&limit=20&offset=40",
			"GET /admin/overview",
		]);
		expect(calls[7].body).toEqual({ role_slug: "qa" });
	});
});
