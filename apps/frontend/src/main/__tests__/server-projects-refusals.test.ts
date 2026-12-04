/**
 * Server mode: the server's projects when the server says no or says
 * something else. A failed listing keeps the last one, creating or deleting
 * passes the refusal on, an answer that is not a project is an error, and a
 * project whose forge the server cleared has none.
 */
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ dir: "", serverMode: true, authedFetch: vi.fn() }));

vi.mock("electron", () => ({ app: { getPath: () => h.dir } }));
vi.mock("../server-connection", () => ({
	authedFetch: h.authedFetch,
	getServerUrl: () => (h.serverMode ? "https://wp.example" : null),
	isServerMode: () => h.serverMode,
}));

import { createServerProject, deleteServerProject, listServerProjects, toProject } from "../server-projects";

const ID = "6f1c2b9e-0d4a-4c1e-9a7b-1f2e3d4c5b6a";
const shop = { id: ID, name: "Shop", repo_url: "https://git.example/shop.git", my_role: "owner" };

beforeEach(() => {
	h.dir = mkdtempSync(path.join(tmpdir(), "server-projects-"));
	h.serverMode = true;
	h.authedFetch.mockReset();
});

afterEach(() => {
	rmSync(h.dir, { recursive: true, force: true });
});

describe("a server project", () => {
	it("has no forge when the server cleared it, and is no project when the entry is not an object", () => {
		expect(toProject({ ...shop, forge: null }, "https://wp.example")?.remote?.forge).toBeNull();
		expect(toProject("Shop", "https://wp.example")).toBeNull();
		expect(toProject(null, "https://wp.example")).toBeNull();
	});
});

describe("the server's projects", () => {
	it("keep the last listing when the next one fails or is not a list", async () => {
		h.authedFetch.mockResolvedValue({ ok: true, data: [shop] });
		expect((await listServerProjects()).map((p) => p.id)).toEqual([ID]);
		h.authedFetch.mockResolvedValue({ ok: false, error: "Offline" });
		expect((await listServerProjects()).map((p) => p.id)).toEqual([ID]);
		h.authedFetch.mockResolvedValue({ ok: true, data: { projects: [] } });
		expect((await listServerProjects()).map((p) => p.id)).toEqual([ID]);
	});

	it("are not created without a server, and the server's refusal or odd answer is said", async () => {
		h.serverMode = false;
		expect(await createServerProject({ name: "Shop", repoUrl: shop.repo_url })).toEqual({
			success: false,
			error: "Not connected to a WorkPilot server",
		});
		expect(h.authedFetch).not.toHaveBeenCalled();

		h.serverMode = true;
		h.authedFetch.mockResolvedValue({ ok: false, error: "Quota reached" });
		expect(await createServerProject({ name: "Shop", repoUrl: shop.repo_url })).toEqual({ success: false, error: "Quota reached" });
		h.authedFetch.mockResolvedValue({ ok: true, data: { id: "not a project" } });
		expect(await createServerProject({ name: "Shop", repoUrl: shop.repo_url })).toEqual({
			success: false,
			error: "Unexpected server answer",
		});
	});

	it("are kept when the server refuses the deletion", async () => {
		h.authedFetch.mockResolvedValue({ ok: true, data: [shop] });
		await listServerProjects();
		h.authedFetch.mockResolvedValue({ ok: false, error: "Only an owner can delete" });
		expect(await deleteServerProject(ID)).toEqual({ success: false, error: "Only an owner can delete" });
		h.authedFetch.mockResolvedValue({ ok: false, error: "Offline" });
		expect((await listServerProjects()).map((p) => p.id)).toEqual([ID]);
	});
});
