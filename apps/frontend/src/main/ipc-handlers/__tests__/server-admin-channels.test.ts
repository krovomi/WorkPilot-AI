/**
 * Administration console channels: each one hands its arguments to the
 * server connection (which holds the token and lets the server decide) or to
 * the groups module (which checks them), and answers what they answer.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (event: unknown, ...args: unknown[]) => Promise<unknown>;
const h = vi.hoisted(() => {
	const api = (names: string[]) =>
		Object.fromEntries(names.map((name) => [name, vi.fn(async (...args: unknown[]) => ({ [name]: args }))]));
	return {
		handlers: new Map<string, Handler>(),
		conn: api(["fetchMyPermissions", "switchOrg"]),
		admin: api([
			"permissions",
			"listRoles",
			"createRole",
			"updateRole",
			"deleteRole",
			"listMembers",
			"addMember",
			"updateMemberRole",
			"removeMember",
			"listOrgs",
			"createOrg",
			"updateOrg",
			"deactivateUser",
			"activateUser",
			"listSessions",
			"revokeSessions",
			"getQuotas",
			"setQuotas",
			"listAudit",
			"overview",
		]),
		groups: api(["list", "projects", "create", "update", "remove", "setMember", "setProjectRole"]),
	};
});
vi.mock("electron", () => ({
	ipcMain: { handle: (channel: string, fn: Handler) => h.handlers.set(channel, fn) },
}));
vi.mock("../../server-connection", () => ({ ...h.conn, adminApi: h.admin }));
vi.mock("../../server-admin-groups", () => ({ groupsApi: h.groups }));

import { IPC_CHANNELS } from "../../../shared/constants/ipc";
import { registerServerAdminHandlers } from "../server-admin-handlers";

const C = IPC_CHANNELS;
const call = (channel: string, ...args: unknown[]) => h.handlers.get(channel)?.({}, ...args);

beforeEach(() => {
	h.handlers.clear();
	registerServerAdminHandlers();
});

describe("administration channels", () => {
	it("hand each request to the server connection or the groups module", async () => {
		const role = { slug: "qa", name: "QA", permissions: ["tasks.read"] };
		const forwarded: [string, unknown[], Record<string, unknown>, string][] = [
			[C.SERVER_ADMIN_MY_PERMISSIONS, [], h.conn, "fetchMyPermissions"],
			[C.SERVER_ADMIN_SWITCH_ORG, ["org-1"], h.conn, "switchOrg"],
			[C.SERVER_ADMIN_PERMISSIONS, [], h.admin, "permissions"],
			[C.SERVER_ADMIN_LIST_ROLES, [], h.admin, "listRoles"],
			[C.SERVER_ADMIN_CREATE_ROLE, [role], h.admin, "createRole"],
			[C.SERVER_ADMIN_UPDATE_ROLE, ["r1", { name: "Testers" }], h.admin, "updateRole"],
			[C.SERVER_ADMIN_DELETE_ROLE, ["r1"], h.admin, "deleteRole"],
			[C.SERVER_ADMIN_LIST_MEMBERS, [], h.admin, "listMembers"],
			[C.SERVER_ADMIN_UPDATE_MEMBER_ROLE, ["u1", "admin"], h.admin, "updateMemberRole"],
			[C.SERVER_ADMIN_REMOVE_MEMBER, ["u1"], h.admin, "removeMember"],
			[C.SERVER_ADMIN_GROUPS_LIST, [], h.groups, "list"],
			[C.SERVER_ADMIN_GROUPS_PROJECTS, [], h.groups, "projects"],
			[C.SERVER_ADMIN_GROUP_CREATE, [{ name: "Front" }], h.groups, "create"],
			[C.SERVER_ADMIN_GROUP_UPDATE, ["g1", { name: "Back" }], h.groups, "update"],
			[C.SERVER_ADMIN_GROUP_DELETE, ["g1"], h.groups, "remove"],
			[C.SERVER_ADMIN_GROUP_SET_MEMBER, ["g1", "u1", true], h.groups, "setMember"],
			[C.SERVER_ADMIN_GROUP_SET_PROJECT_ROLE, ["g1", "p1", "viewer"], h.groups, "setProjectRole"],
			[C.SERVER_ADMIN_LIST_ORGS, [], h.admin, "listOrgs"],
			[C.SERVER_ADMIN_CREATE_ORG, [{ name: "Acme", slug: "acme" }], h.admin, "createOrg"],
			[C.SERVER_ADMIN_UPDATE_ORG, ["org-1", { is_active: false }], h.admin, "updateOrg"],
			[C.SERVER_ADMIN_DEACTIVATE_USER, ["u1"], h.admin, "deactivateUser"],
			[C.SERVER_ADMIN_ACTIVATE_USER, ["u1"], h.admin, "activateUser"],
			[C.SERVER_ADMIN_LIST_SESSIONS, [], h.admin, "listSessions"],
			[C.SERVER_ADMIN_REVOKE_SESSIONS, ["u1"], h.admin, "revokeSessions"],
			[C.SERVER_ADMIN_GET_QUOTAS, [], h.admin, "getQuotas"],
			[C.SERVER_ADMIN_SET_QUOTAS, [{ max_users: 10 }], h.admin, "setQuotas"],
			[C.SERVER_ADMIN_LIST_AUDIT, [{ limit: 50 }], h.admin, "listAudit"],
			[C.SERVER_ADMIN_OVERVIEW, [], h.admin, "overview"],
		];
		for (const [channel, args, module, name] of forwarded) {
			await expect(call(channel, ...args)).resolves.toEqual({ [name]: args });
			expect(module[name]).toHaveBeenCalledWith(...args);
		}
	});

	it("add a member by id or email with only the fields the server reads, and refuse the rest", async () => {
		await expect(call(C.SERVER_ADMIN_ADD_MEMBER, { email: " ana@example.org ", extra: 1 })).resolves.toEqual({
			addMember: [{ email: "ana@example.org", role_slug: "contributor" }],
		});
		await expect(call(C.SERVER_ADMIN_ADD_MEMBER, { user_id: "u1", role_slug: "admin" })).resolves.toEqual({
			addMember: [{ user_id: "u1", role_slug: "admin" }],
		});
		await expect(call(C.SERVER_ADMIN_ADD_MEMBER, { user_id: "u1", email: "a@b.example" })).resolves.toEqual({
			ok: false,
			error: "Invalid member",
		});
		expect(h.admin.addMember).toHaveBeenCalledTimes(2);
	});
});
