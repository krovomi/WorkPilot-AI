/**
 * The administration requests about one record (role, member, organization,
 * user, sessions) put the id the renderer sent in the URL path only when it
 * is a server id, and send a member's new role only when it is a role slug.
 */

import * as os from "node:os";
import * as path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("electron", () => ({
	app: { getPath: () => path.join(os.tmpdir(), "workpilot-admin-ids-test") },
	safeStorage: { isEncryptionAvailable: () => false },
}));
vi.mock("../secret-storage", () => ({ asyncEncryptionUsable: async () => false }));

import { adminApi, loginLocal, logout, setMode } from "../server-connection";

const BASE = "https://server.example.test";
const USER_ID = "3f2c9a4e-1b7d-4c8e-9a6f-0d1e2f3a4b5c";

const fetchMock = vi.fn(async (_url: string, _init?: RequestInit) => ({
	ok: true,
	status: 200,
	text: async () =>
		JSON.stringify({
			access_token: "test-access-0000", // pragma: allowlist secret
			refresh_token: "test-refresh-0000", // pragma: allowlist secret
			expires_in: 3600,
			user: { id: USER_ID, email: "admin@example.test" },
		}),
}));

beforeAll(async () => {
	vi.stubGlobal("fetch", fetchMock);
	setMode("server", BASE);
	const login = await loginLocal("admin@example.test", "test-password-0000"); // pragma: allowlist secret
	expect(login.ok).toBe(true);
});

afterAll(async () => {
	await logout();
	vi.unstubAllGlobals();
});

beforeEach(() => {
	fetchMock.mockClear();
});

const CALLS: Array<[string, (id: string) => Promise<{ ok: boolean }>, string]> = [
	["updateRole", (id) => adminApi.updateRole(id, { name: "R" }), "/admin/roles/"],
	["deleteRole", (id) => adminApi.deleteRole(id), "/admin/roles/"],
	["updateMemberRole", (id) => adminApi.updateMemberRole(id, "viewer"), "/admin/members/"],
	["removeMember", (id) => adminApi.removeMember(id), "/admin/members/"],
	["updateOrg", (id) => adminApi.updateOrg(id, { name: "O" }), "/admin/orgs/"],
	["deleteOrg", (id) => adminApi.deleteOrg(id), "/admin/orgs/"],
	["deactivateUser", (id) => adminApi.deactivateUser(id), "/admin/users/"],
	["activateUser", (id) => adminApi.activateUser(id), "/admin/users/"],
	["revokeSessions", (id) => adminApi.revokeSessions(id), "/admin/sessions/"],
];

describe("admin record requests", () => {
	it.each(CALLS)("%s sends a server id in the path", async (_name, call, prefix) => {
		const result = await call(USER_ID);

		expect(result.ok).toBe(true);
		expect(fetchMock).toHaveBeenCalledTimes(1);
		expect(fetchMock.mock.calls[0][0]).toContain(`${BASE}${prefix}${USER_ID}`);
	});

	it.each(
		CALLS.flatMap(([name, call]) =>
			["../users/x/deactivate", "a/b", "a?b=1", "", "-x", 42, null].map(
				(id) => [name, call, id] as const,
			),
		),
	)("%s refuses the id %j before any request", async (_name, call, id) => {
		const result = await call(id as string);

		expect(result).toEqual({ ok: false, error: "Invalid id" });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it.each(["Owner", "a", "viewer/../x", "r".repeat(61), 7])(
		"updateMemberRole refuses the role %j",
		async (role) => {
			const result = await adminApi.updateMemberRole(USER_ID, role as string);

			expect(result).toEqual({ ok: false, error: "Invalid role" });
			expect(fetchMock).not.toHaveBeenCalled();
		},
	);
});
