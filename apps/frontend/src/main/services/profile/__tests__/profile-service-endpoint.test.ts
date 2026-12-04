/**
 * @vitest-environment node
 *
 * The API profile service against a real Anthropic SDK talking to a local
 * HTTP server that answers what the test sets (401, 404, 400, 500…), plus
 * profile deletion and the active profile's environment on a real
 * profiles.json in a temporary folder.
 */

import { mkdtempSync, rmSync } from "node:fs";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import path from "node:path";
import type { APIProfile } from "@shared/types/profile";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

const paths = vi.hoisted(() => ({ userData: "" }));

vi.mock("electron", async () => {
	const { sharedFakeSafeStorage } = await import("../../../../__tests__/helpers/fake-safe-storage");
	return {
		app: { getPath: () => paths.userData },
		safeStorage: sharedFakeSafeStorage().safeStorage,
	};
});

import { loadProfilesFile, saveProfilesFile } from "../profile-manager";
import { deleteProfile, discoverModels, getAPIProfileEnv, testConnection } from "../profile-service";

const KEY = "sk-ant-test-0000";

type Answer = { status: number; body?: unknown } | "hang";

/** What the server answers, by path; every request it saw. */
const answers: Record<string, Answer> = {};
const seen: string[] = [];
let server: Server;
let base = "";

function answer(req: IncomingMessage, res: ServerResponse): void {
	const route = (req.url ?? "").split("?")[0];
	seen.push(`${req.method} ${route}`);
	const reply = answers[route] ?? { status: 500, body: { type: "error", error: { type: "api_error", message: "boom" } } };
	if (reply === "hang") return;
	res.writeHead(reply.status, { "content-type": "application/json" });
	res.end(JSON.stringify(reply.body ?? { type: "error", error: { type: "error", message: String(reply.status) } }));
}

/** A port nothing listens on. */
async function closedPort(): Promise<number> {
	const probe = createServer();
	await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
	const { port } = probe.address() as AddressInfo;
	await new Promise((resolve) => probe.close(resolve));
	return port;
}

function profile(id: string, extra: Partial<APIProfile> = {}): APIProfile {
	return { id, name: id, baseUrl: "https://api.example.test", apiKey: KEY, createdAt: 1, updatedAt: 1, ...extra };
}

beforeAll(async () => {
	server = createServer(answer);
	await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
	server.closeAllConnections();
	await new Promise((resolve) => server.close(resolve));
});

beforeEach(() => {
	paths.userData = mkdtempSync(path.join(tmpdir(), "profile-service-"));
	for (const key of Object.keys(answers)) delete answers[key];
	seen.length = 0;
});

afterEach(() => {
	vi.useRealTimers();
	rmSync(paths.userData, { recursive: true, force: true });
});

describe("testConnection", () => {
	it("succeeds when the models list answers", async () => {
		answers["/v1/models"] = { status: 200, body: { data: [], has_more: false, first_id: null, last_id: null } };
		expect(await testConnection(`${base}/`, KEY)).toEqual({ success: true, message: "Connection successful" });
		expect(seen).toEqual(["GET /v1/models"]);
	});

	it.each([
		[400, { type: "error", error: { type: "invalid_request_error", message: "model: test" } }],
		[422, { type: "error", error: { type: "invalid_request_error", message: "unprocessable" } }],
	])("reads a %i from the messages endpoint as a reachable API without a models list", async (status, body) => {
		answers["/v1/models"] = { status: 404 };
		answers["/v1/messages"] = { status, body };
		expect(await testConnection(base, KEY)).toEqual({ success: true, message: "Connection successful" });
		expect(seen).toEqual(["GET /v1/models", "POST /v1/messages"]);
	});

	it("succeeds when the test message itself is answered", async () => {
		answers["/v1/models"] = { status: 404 };
		answers["/v1/messages"] = {
			status: 200,
			body: {
				id: "msg_1",
				type: "message",
				role: "assistant",
				model: "test",
				content: [],
				stop_reason: "max_tokens",
				stop_sequence: null,
				usage: { input_tokens: 1, output_tokens: 1 },
			},
		};
		expect((await testConnection(base, KEY)).success).toBe(true);
	});

	it("names a bad key when the messages endpoint refuses it", async () => {
		answers["/v1/models"] = { status: 404 };
		answers["/v1/messages"] = { status: 401 };
		expect(await testConnection(base, KEY)).toEqual({
			success: false,
			errorType: "auth",
			message: "Authentication failed. Please check your API key.",
		});
	});

	it("names the endpoint when neither route exists, with the trailing slash to remove", async () => {
		answers["/v1/models"] = { status: 404 };
		answers["/v1/messages"] = { status: 404 };
		expect(await testConnection(`${base}/`, KEY)).toEqual({
			success: false,
			errorType: "endpoint",
			message: "Invalid endpoint. Please check the Base URL. Remove trailing slashes from URL",
		});
		expect((await testConnection(base, KEY)).message).toBe("Invalid endpoint. Please check the Base URL.");
	});

	it("reads a server error as an unknown failure", async () => {
		expect(await testConnection(base, KEY)).toEqual({
			success: false,
			errorType: "unknown",
			message: "Connection test failed. Please try again.",
		});
	});

	it("names the network when nothing listens", async () => {
		expect(await testConnection(`http://127.0.0.1:${await closedPort()}`, KEY)).toEqual({
			success: false,
			errorType: "network",
			message: "Network error. Please check your internet connection.",
		});
	});

	it("answers a timeout for a request already stopped, without asking", async () => {
		const controller = new AbortController();
		controller.abort();
		expect(await testConnection(base, KEY, controller.signal)).toEqual({
			success: false,
			errorType: "timeout",
			message: "Connection timeout. The endpoint did not respond.",
		});
		expect(seen).toEqual([]);
	});

	it.each([
		["a host with a space and a trailing slash", "bad host/", " Ensure URL starts with https:// Remove trailing slashes from URL"],
		["a misspelt domain on another protocol", "ftp://api.anthropiic.com/", " Remove trailing slashes from URL Check for typos in domain name"],
		["a short domain", "ftp://a.io", " Check for typos in domain name"],
		["a misspelling the other way", "ftp://api.anthhropic.com", " Check for typos in domain name"],
		["a third misspelling", "ftp://api.anhtropic.com", " Check for typos in domain name"],
		["a long domain on another protocol", "ftp://files.example.test", ""],
	])("refuses %s with what to fix", async (_label, url, hints) => {
		expect(await testConnection(url, KEY)).toEqual({
			success: false,
			errorType: "endpoint",
			message: `Invalid endpoint. Please check the Base URL.${hints}`,
		});
	});
});

describe("discoverModels", () => {
	it("lists the models with their names, without the ones that have no id", async () => {
		answers["/v1/models"] = {
			status: 200,
			body: {
				data: [
					{ type: "model", id: "claude-a", display_name: "Claude A", created_at: "2026-01-01T00:00:00Z" },
					{ type: "model", id: "claude-b", display_name: "", created_at: "2026-01-01T00:00:00Z" },
					{ type: "model", id: "", display_name: "nameless", created_at: "2026-01-01T00:00:00Z" },
				],
				has_more: false,
				first_id: "claude-a",
				last_id: "claude-b",
			},
		};
		expect(await discoverModels(base, KEY)).toEqual({
			models: [
				{ id: "claude-a", display_name: "Claude A" },
				{ id: "claude-b", display_name: "claude-b" },
			],
		});
	});

	it.each([
		["a key too short", () => base, "sk-1", "auth"],
		["no address", () => "  ", KEY, "endpoint"],
		["an address that is not http", () => "ftp://files.example.test", KEY, "endpoint"],
	])("refuses %s before asking", async (_label, url, key, errorType) => {
		await expect(discoverModels(url(), key)).rejects.toMatchObject({ errorType });
		expect(seen).toEqual([]);
	});

	it("refuses a request already stopped", async () => {
		const controller = new AbortController();
		controller.abort();
		await expect(discoverModels(base, KEY, controller.signal)).rejects.toMatchObject({ errorType: "timeout" });
	});

	it.each([
		[401, "auth", "Authentication failed. Please check your API key."],
		[404, "not_supported", "This API endpoint does not support model listing. Please enter the model name manually."],
		[500, "unknown", "Connection test failed. Please try again."],
	])("reads a %i as %s", async (status, errorType, message) => {
		answers["/v1/models"] = { status };
		await expect(discoverModels(base, KEY)).rejects.toMatchObject({ errorType, message });
	});

	it("names the network when nothing listens", async () => {
		await expect(discoverModels(`http://127.0.0.1:${await closedPort()}`, KEY)).rejects.toMatchObject({
			errorType: "network",
		});
	});

	it("names a timeout when the endpoint never answers", async () => {
		answers["/v1/models"] = "hang";
		vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
		const asked = discoverModels(base, KEY);
		const outcome = expect(asked).rejects.toMatchObject({ errorType: "timeout" });
		await vi.waitFor(() => expect(seen).toEqual(["GET /v1/models"]));
		await vi.advanceTimersByTimeAsync(10_001);
		await outcome;
	});
});

describe("deleteProfile", () => {
	it("removes a profile that is not active", async () => {
		await saveProfilesFile({ profiles: [profile("a"), profile("b")], activeProfileId: "b", version: 1 });
		await deleteProfile("a");
		expect(await loadProfilesFile()).toMatchObject({ profiles: [{ id: "b" }], activeProfileId: "b" });
	});

	it("clears a dangling active id once the last profile is gone", async () => {
		await saveProfilesFile({ profiles: [profile("a")], activeProfileId: "gone", version: 1 });
		await deleteProfile("a");
		expect(await loadProfilesFile()).toEqual({ profiles: [], activeProfileId: null, version: 1 });
	});

	it("refuses an unknown profile and the active one", async () => {
		await saveProfilesFile({ profiles: [profile("a")], activeProfileId: "a", version: 1 });
		await expect(deleteProfile("zzz")).rejects.toThrow("Profile not found");
		await expect(deleteProfile("a")).rejects.toThrow("Cannot delete active profile");
		expect((await loadProfilesFile()).profiles).toHaveLength(1);
	});
});

describe("getAPIProfileEnv", () => {
	it("answers nothing when the active id names no profile", async () => {
		await saveProfilesFile({ profiles: [profile("a")], activeProfileId: "gone", version: 1 });
		expect(await getAPIProfileEnv()).toEqual({});
	});

	it("gives the active profile's address, key and models, trimmed", async () => {
		await saveProfilesFile({
			profiles: [profile("a", { baseUrl: " https://proxy.example.test ", models: { default: "m", opus: "  " } })],
			activeProfileId: "a",
			version: 1,
		});
		expect(await getAPIProfileEnv()).toEqual({
			ANTHROPIC_BASE_URL: "https://proxy.example.test",
			ANTHROPIC_AUTH_TOKEN: KEY,
			ANTHROPIC_MODEL: "m",
		});
	});
});
