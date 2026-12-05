/**
 * @vitest-environment node
 *
 * Azure OpenAI accounts (ENDPOINT_PROVIDERS): each names its resource and its
 * deployments; the endpoint must be an Azure OpenAI host and the key is bound
 * to it. A task gets the account's endpoint and deployments, as the default
 * account or as a pin, and the connection test runs on that resource only.
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const settings = vi.hoisted(() => ({ value: {} as Record<string, unknown> }));

vi.mock("electron", () => ({ app: { getPath: () => "/unused" } }));
vi.mock("../../secret-storage", () => ({
	encryptSecret: (value: string) => `enc:${Buffer.from(value).toString("base64")}`,
	decryptSecret: (stored: string) =>
		stored.startsWith("enc:") ? Buffer.from(stored.slice(4), "base64").toString("utf-8") : stored,
}));
const warn = vi.fn();
vi.mock("../../app-logger", () => ({ appLog: { warn: (...args: unknown[]) => warn(...args) } }));
vi.mock("../../settings-utils", () => ({ readSettingsFile: () => settings.value }));

import { defaultAccountEnv } from "../account-env";
import { defaultAccountBaseUrl } from "../ai-account-key";
import { AiAccountStore, setAiAccountStoreForTests } from "../ai-accounts";
import { azureAccountEnv } from "../azure-account-env";
import { testAzureAccount } from "../azure-account-test";
import { applyPinnedAccount } from "../pinned-account-env";

const KEY = "azure-test-0000";
const OTHER_KEY = "azure-test-1111";
const AZURE = "azure-openai";
const RES = "https://res.openai.azure.com/openai/v1";
const GOV = "https://gov.openai.azure.us/openai/v1";

let dir: string;
let file: string;
let store: AiAccountStore;

beforeEach(() => {
	warn.mockClear();
	settings.value = {};
	dir = mkdtempSync(path.join(tmpdir(), "ai-azure-"));
	file = path.join(dir, "config", "ai-accounts.json");
	store = new AiAccountStore(file);
	setAiAccountStoreForTests(store);
});

afterEach(() => {
	setAiAccountStoreForTests(null);
	vi.unstubAllGlobals();
	rmSync(dir, { recursive: true, force: true });
});

function save(overrides: Record<string, unknown> = {}) {
	return store.save({
		provider: AZURE,
		name: "Prod",
		apiKey: KEY,
		endpoint: "https://res.openai.azure.com/openai/deployments/x?api-version=2024-10-21",
		deployments: "gpt-5, gpt-5-mini, gpt-5",
		...overrides,
	});
}

describe("an Azure OpenAI account", () => {
	it("keeps its resource's v1 root and its deployments, never its key", () => {
		const view = save();
		expect(view).toMatchObject({
			provider: AZURE,
			hasKey: true,
			kind: "key",
			endpoint: RES,
			deployments: ["gpt-5", "gpt-5-mini"],
		});
		expect(JSON.stringify(view)).not.toContain(KEY);
		expect(store.targetOf(view.id)).toEqual({ endpoint: RES, deployments: ["gpt-5", "gpt-5-mini"] });
	});

	it("needs an endpoint on an Azure OpenAI host", () => {
		expect(() => save({ endpoint: undefined })).toThrow("An endpoint is required");
		expect(() => save({ endpoint: "   " })).toThrow("An endpoint is required");
		expect(() => save({ endpoint: "https://evil.example.com" })).toThrow("Invalid endpoint");
		expect(() => save({ endpoint: "http://res.openai.azure.com" })).toThrow("Invalid endpoint");
	});

	it("takes no deployment, and then names none", () => {
		const view = save({ deployments: undefined });
		expect(view.deployments).toEqual([]);
		expect(store.targetOf(view.id)?.deployments).toEqual([]);
	});

	it("binds its key to its endpoint: another resource takes a new key", () => {
		const view = save();
		expect(() => store.save({ id: view.id, provider: AZURE, name: "Prod", endpoint: GOV })).toThrow(
			"A new key is required for a new endpoint",
		);
		expect(store.targetOf(view.id)?.endpoint).toBe(RES);

		// The same resource, pasted another way, keeps the key.
		const same = store.save({ id: view.id, provider: AZURE, name: "Prod", endpoint: `${RES}/`, deployments: "o4-mini" });
		expect(same).toMatchObject({ endpoint: RES, deployments: ["o4-mini"], hasKey: true });

		const moved = store.save({ id: view.id, provider: AZURE, name: "Gov", endpoint: GOV, apiKey: OTHER_KEY });
		expect(moved).toMatchObject({ name: "Gov", endpoint: GOV, deployments: ["o4-mini"] });
		expect(store.keyOf(view.id)).toBe(OTHER_KEY);

		// Renaming alone keeps the resource and the deployments.
		expect(store.save({ id: view.id, provider: AZURE, name: "Gov 2" })).toMatchObject({
			endpoint: GOV,
			deployments: ["o4-mini"],
		});
	});

	it("drops from the file an endpoint or a deployment edited by hand", () => {
		const view = save();
		const stored = JSON.parse(readFileSync(file, "utf-8"));
		const [account] = stored.accounts;
		const bad = [
			{ ...account, id: "a", endpoint: "https://evil.example.com/openai/v1" },
			{ ...account, id: "b", deployments: ["ok", "not ok"] },
			{ ...account, id: "c", deployments: "gpt-5" },
		];
		writeFileSync(file, JSON.stringify({ ...stored, accounts: [account, ...bad] }));
		expect(store.list().map((a) => a.id)).toEqual([view.id]);
		expect(store.targetOf("missing")).toBeUndefined();
	});

	it("without its endpoint (an older file) has no usable key", () => {
		save();
		const stored = JSON.parse(readFileSync(file, "utf-8"));
		delete stored.accounts[0].endpoint;
		writeFileSync(file, JSON.stringify(stored));
		const [view] = store.list();
		expect(view).toMatchObject({ hasKey: false, deployments: ["gpt-5", "gpt-5-mini"] });
		expect(view).not.toHaveProperty("endpoint");
		expect(store.targetOf(view.id)).toBeUndefined();
		expect(azureAccountEnv(view.id, KEY)).toBeUndefined();
	});
});

describe("an Azure OpenAI account of an older file", () => {
	it("without deployments names none", () => {
		const view = save();
		const stored = JSON.parse(readFileSync(file, "utf-8"));
		delete stored.accounts[0].deployments;
		writeFileSync(file, JSON.stringify(stored));
		expect(store.get(view.id)?.deployments).toEqual([]);
		expect(store.targetOf(view.id)).toEqual({ endpoint: RES, deployments: [] });
	});

	it("as the default without an endpoint, adds nothing to a task", () => {
		const view = save();
		store.setDefault(AZURE, view.id);
		const stored = JSON.parse(readFileSync(file, "utf-8"));
		delete stored.accounts[0].endpoint;
		writeFileSync(file, JSON.stringify(stored));
		expect(defaultAccountEnv(AZURE)).toEqual({});
	});
});

describe("a task on an Azure OpenAI account", () => {
	it("gets the default account's key, endpoint and deployments", () => {
		const view = save();
		expect(defaultAccountEnv(AZURE)).toEqual({});
		expect(defaultAccountBaseUrl(AZURE)).toBeUndefined();
		store.setDefault(AZURE, view.id);
		expect(defaultAccountEnv("azure-openai")).toEqual({
			AZURE_OPENAI_API_KEY: KEY,
			AZURE_OPENAI_BASE_URL: RES,
			AZURE_OPENAI_DEPLOYMENTS: "gpt-5,gpt-5-mini",
			AZURE_OPENAI_DEPLOYMENT: "gpt-5",
		});
		expect(defaultAccountBaseUrl(AZURE)).toBe(RES);
		expect(defaultAccountBaseUrl("openai")).toBeUndefined();
		expect(defaultAccountBaseUrl(undefined)).toBeUndefined();
	});

	it("keeps the provider page's deployments when its account names none", () => {
		const view = save({ deployments: "" });
		expect(azureAccountEnv(view.id, KEY)).toEqual({ AZURE_OPENAI_API_KEY: KEY, AZURE_OPENAI_BASE_URL: RES });
	});

	it("says nothing of the default account when the store cannot be read", () => {
		setAiAccountStoreForTests({
			defaultOf: () => {
				throw new Error("disk");
			},
		} as unknown as AiAccountStore);
		expect(defaultAccountBaseUrl(AZURE)).toBeUndefined();
		expect(warn).toHaveBeenCalled();
	});

	it("pinned, replaces the page's resource with the account's", () => {
		const view = save();
		const env: Record<string, string> = {
			AZURE_OPENAI_API_KEY: "azure-test-page",
			AZURE_OPENAI_BASE_URL: "https://page.openai.azure.com/openai/v1",
			AZURE_OPENAI_DEPLOYMENTS: "page",
		};
		expect(applyPinnedAccount(env, AZURE, view.id)).toBe(true);
		expect(env).toEqual({
			AZURE_OPENAI_API_KEY: KEY,
			AZURE_OPENAI_BASE_URL: RES,
			AZURE_OPENAI_DEPLOYMENTS: "gpt-5,gpt-5-mini",
			AZURE_OPENAI_DEPLOYMENT: "gpt-5",
		});
	});

	it("pinned without an endpoint, leaves the environment as it was", () => {
		const view = save();
		const stored = JSON.parse(readFileSync(file, "utf-8"));
		delete stored.accounts[0].endpoint;
		writeFileSync(file, JSON.stringify(stored));
		const env = { AZURE_OPENAI_BASE_URL: "https://page.openai.azure.com/openai/v1" };
		expect(applyPinnedAccount(env, AZURE, view.id)).toBe(false);
		expect(env).toEqual({ AZURE_OPENAI_BASE_URL: "https://page.openai.azure.com/openai/v1" });
	});
});

describe("the connection test of an Azure OpenAI account", () => {
	function fake(answers: Record<string, number>) {
		const calls: { url: string; init?: RequestInit }[] = [];
		vi.stubGlobal(
			"fetch",
			vi.fn(async (url: string, init?: RequestInit) => {
				calls.push({ url, init });
				const status = answers[url.endsWith("/models") ? "models" : "probe"];
				return new Response(status === 200 ? JSON.stringify({ data: [] }) : null, { status });
			}),
		);
		return calls;
	}

	it("tries the key on the account's resource and probes its first deployment", async () => {
		settings.value = { globalAzureOpenAIEndpoint: "https://page.openai.azure.com", globalAzureOpenAIDeployments: "page" };
		const calls = fake({ models: 200, probe: 200 });
		const result = await testAzureAccount(KEY, { endpoint: RES, deployments: ["gpt-5"] });
		expect(result).toEqual({ success: true, message: "Azure OpenAI connection successful" });
		expect(calls.map((c) => c.url)).toEqual([`${RES}/models`, `${RES}/chat/completions`]);
		expect(JSON.parse(String(calls[1].init?.body)).model).toBe("gpt-5");
		expect(calls[0].init?.headers).toEqual({ "api-key": KEY });
	});

	it("names a deployment the resource does not have, and a refused key", async () => {
		fake({ models: 200, probe: 404 });
		expect(await testAzureAccount(KEY, { endpoint: RES, deployments: ["typo"] })).toEqual({
			success: false,
			message: 'Azure OpenAI returned HTTP 404: No deployment named "typo" on this Azure OpenAI resource',
		});
		fake({ models: 401, probe: 200 });
		expect(await testAzureAccount(KEY, { endpoint: RES, deployments: [] })).toEqual({
			success: false,
			message: "Azure OpenAI returned HTTP 401",
		});
	});

	it("does not probe the page's deployments on another resource", async () => {
		settings.value = { globalAzureOpenAIEndpoint: "https://page.openai.azure.com", globalAzureOpenAIDeployments: "page" };
		const calls = fake({ models: 200, probe: 404 });
		const { azureOpenAIKeyCheck } = await import("../../services/azure-openai-key-check");
		expect((await azureOpenAIKeyCheck(KEY, undefined, RES)).status).toBe(200);
		expect(calls).toHaveLength(1);
	});

	it("answers a short reason when the resource cannot be reached", async () => {
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw new Error("getaddrinfo ENOTFOUND");
			}),
		);
		expect(await testAzureAccount(KEY, { endpoint: RES, deployments: [] })).toEqual({
			success: false,
			message: "getaddrinfo ENOTFOUND",
		});
		vi.stubGlobal(
			"fetch",
			vi.fn(async () => {
				throw "down";
			}),
		);
		expect((await testAzureAccount(KEY, { endpoint: RES, deployments: [] })).message).toBe(
			"Azure OpenAI test failed",
		);
	});
});
