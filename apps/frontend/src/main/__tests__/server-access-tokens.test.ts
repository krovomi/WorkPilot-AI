/**
 * The person's access tokens for the team server's MCP endpoint: listed and
 * read defensively, made only from checked arguments for the server in use
 * (the secret comes back once, with the /mcp address), revoked by a real id.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	server: "https://team.example.org/" as string | null,
	answer: { ok: true, data: undefined } as { ok: boolean; data?: unknown; error?: unknown },
	calls: [] as unknown[][],
}));

vi.mock("../server-connection", () => ({
	getServerUrl: () => h.server,
	authedFetch: async (...args: unknown[]) => {
		h.calls.push(args);
		return h.answer;
	},
}));

import { createAccessToken, listAccessTokens, mcpUrl, revokeAccessToken } from "../server-access-tokens";

const ID = "0f8fad5b-d9cb-469f-a165-70867728950e";

beforeEach(() => {
	h.server = "https://team.example.org/";
	h.answer = { ok: true, data: undefined };
	h.calls = [];
});

describe("the token list", () => {
	it("is read field by field, whatever the server sends", async () => {
		h.answer = {
			ok: true,
			data: [
				{ id: ID, name: "Claude Desktop", prefix: "wpt_ab", scope: "write", created_at: "2026-12-01", expires_at: "2027-12-01", last_used_at: "2026-12-03" },
				{ id: 4, scope: "admin", token: "wpt_secret-should-not-be-kept" },
			],
		};
		expect(await listAccessTokens()).toEqual({
			success: true,
			data: [
				{ id: ID, name: "Claude Desktop", prefix: "wpt_ab", scope: "write", createdAt: "2026-12-01", expiresAt: "2027-12-01", lastUsedAt: "2026-12-03" },
				{ id: "", name: "", prefix: "", scope: "read", createdAt: "", expiresAt: "", lastUsedAt: null },
			],
		});
		expect(h.calls).toEqual([["/users/me/access-tokens", "GET"]]);

		h.answer = { ok: true, data: { not: "a list" } };
		expect(await listAccessTokens()).toEqual({ success: true, data: [] });
	});

	it("says why it is missing, keeping only a short server reason", async () => {
		h.answer = { ok: false, error: "Forbidden" };
		expect(await listAccessTokens()).toEqual({ success: false, error: "Forbidden" });
		h.answer = { ok: false, error: "x".repeat(301) };
		expect(await listAccessTokens()).toEqual({ success: false, error: "Server unavailable" });
		h.answer = { ok: false, error: { detail: "object" } };
		expect(await listAccessTokens()).toEqual({ success: false, error: "Server unavailable" });
	});
});

describe("a new token", () => {
	it("is refused before any request when an argument is off", async () => {
		expect(await createAccessToken(42, "read", 30)).toEqual({ success: false, error: "Invalid name" });
		expect(await createAccessToken("   ", "read", 30)).toEqual({ success: false, error: "Invalid name" });
		expect(await createAccessToken("n".repeat(81), "read", 30)).toEqual({ success: false, error: "Invalid name" });
		expect(await createAccessToken("CI", "admin", 30)).toEqual({ success: false, error: "Invalid scope" });
		expect(await createAccessToken("CI", ["read"], 30)).toEqual({ success: false, error: "Invalid scope" });
		for (const ttl of [0, 366, 1.5, "30"]) {
			expect(await createAccessToken("CI", "read", ttl)).toEqual({ success: false, error: "Invalid duration" });
		}
		h.server = null;
		expect(await createAccessToken("CI", "read", 30)).toEqual({ success: false, error: "No server URL configured" });
		expect(h.calls).toEqual([]);
	});

	it("comes back once with what to paste in an AI app", async () => {
		h.answer = { ok: true, data: { id: ID, name: "CI", prefix: "wpt_cd", scope: "read", token: "wpt_test-0000" } };
		expect(await createAccessToken("  CI  ", "read", 365)).toEqual({
			success: true,
			data: {
				id: ID,
				name: "CI",
				prefix: "wpt_cd",
				scope: "read",
				createdAt: "",
				expiresAt: "",
				lastUsedAt: null,
				token: "wpt_test-0000",
				mcpUrl: "https://team.example.org/mcp",
			},
		});
		expect(h.calls).toEqual([["/users/me/access-tokens", "POST", { name: "CI", scope: "read", ttl_days: 365 }]]);
	});

	it("is an error when the server refuses it or sends no secret", async () => {
		h.answer = { ok: false, error: "Quota reached" };
		expect(await createAccessToken("CI", "write", 1)).toEqual({ success: false, error: "Quota reached" });
		h.answer = { ok: false };
		expect(await createAccessToken("CI", "write", 1)).toEqual({ success: false, error: "The server refused the token" });
		h.answer = { ok: true, data: { id: ID } };
		expect(await createAccessToken("CI", "write", 1)).toEqual({ success: false, error: "The server sent no token" });
		h.answer = { ok: true };
		expect(await createAccessToken("CI", "write", 1)).toEqual({ success: false, error: "The server sent no token" });
	});
});

describe("revoking a token", () => {
	it("takes only a token id, and passes on the server's answer", async () => {
		for (const id of [undefined, "../users/me", `${ID}/x`, ID.toUpperCase()]) {
			expect(await revokeAccessToken(id)).toEqual({ success: false, error: "Unknown token" });
		}
		expect(h.calls).toEqual([]);

		expect(await revokeAccessToken(ID)).toEqual({ success: true });
		expect(h.calls).toEqual([[`/users/me/access-tokens/${ID}`, "DELETE"]]);
		h.answer = { ok: false, error: "Not found" };
		expect(await revokeAccessToken(ID)).toEqual({ success: false, error: "Not found" });
		h.answer = { ok: false };
		expect(await revokeAccessToken(ID)).toEqual({ success: false, error: "Server unavailable" });
	});
});

it("the MCP address is the server's /mcp, without a doubled slash", () => {
	expect(mcpUrl("https://team.example.org")).toBe("https://team.example.org/mcp");
	expect(mcpUrl("https://team.example.org///")).toBe("https://team.example.org/mcp");
});
