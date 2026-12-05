/**
 * Server mode: the group calls not covered elsewhere. The list and a removal
 * go straight to the server, a project list the server cannot give (or gives
 * as something else) is an error, and a role that is not text is refused
 * before any request.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

const connection = vi.hoisted(() => ({ authedFetch: vi.fn() }));

vi.mock("../server-connection", () => ({ authedFetch: connection.authedFetch }));

import { groupsApi } from "../server-admin-groups";

const GROUP = "0b1c2d3e-4f50-4a6b-8c7d-9e0f1a2b3c4d";

beforeEach(() => {
	connection.authedFetch.mockReset();
	connection.authedFetch.mockResolvedValue({ ok: true, data: [] });
});

describe("groupsApi", () => {
	it("lists the groups and removes one by its id", async () => {
		await groupsApi.list();
		expect(connection.authedFetch).toHaveBeenLastCalledWith("/admin/groups", "GET");
		connection.authedFetch.mockResolvedValue({ ok: true, data: { deleted: true } });
		expect(await groupsApi.remove(GROUP)).toEqual({ ok: true, data: { deleted: true } });
		expect(connection.authedFetch).toHaveBeenLastCalledWith(`/admin/groups/${GROUP}`, "DELETE");
	});

	it("refuses to remove a group named by something that is not an id", async () => {
		expect(await groupsApi.remove("../users")).toEqual({ ok: false, error: "Invalid group" });
		expect(connection.authedFetch).not.toHaveBeenCalled();
	});

	it("passes on the server's refusal of the project list, and an answer that is not a list is an error", async () => {
		connection.authedFetch.mockResolvedValue({ ok: false, error: "Forbidden" });
		expect(await groupsApi.projects()).toEqual({ ok: false, error: "Forbidden" });
		connection.authedFetch.mockResolvedValue({ ok: true, data: { projects: [] } });
		expect(await groupsApi.projects()).toEqual({ ok: false, error: "Unexpected answer from the server" });
	});

	it("refuses a role that is not text", async () => {
		expect(await groupsApi.create({ name: "Front", role_slug: 3 })).toEqual({ ok: false, error: "Invalid role" });
		expect(connection.authedFetch).not.toHaveBeenCalled();
	});
});
