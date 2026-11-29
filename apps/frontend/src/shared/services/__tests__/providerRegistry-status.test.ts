/**
 * Provider status as the registry reads it: Copilot through gh CLI, the
 * agent CLIs through their install check, the API-key providers through a
 * saved profile (its URL first, then its name), and an OAuth provider added
 * at run time.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import type { APIProfile } from "../../types/profile";
import { type Provider, providerRegistry } from "../providerRegistry";

const profile = (name: string, baseUrl = ""): APIProfile =>
	({ id: name, name, baseUrl, apiKey: "", createdAt: 0, updatedAt: 0 }) as unknown as APIProfile;

afterEach(() => {
	vi.unstubAllGlobals();
	providerRegistry.removeProvider("sso-only");
});

describe("Copilot", () => {
	it("is signed in only when gh CLI says so", async () => {
		const checkCopilotAuth = vi
			.fn()
			.mockResolvedValueOnce({ success: true, data: { authenticated: true } })
			.mockResolvedValueOnce({ success: true, data: { authenticated: false } })
			.mockResolvedValueOnce({ success: false });
		vi.stubGlobal("electronAPI", { checkCopilotAuth });
		const reads = [];
		for (let i = 0; i < 3; i++) reads.push((await providerRegistry.checkProviderStatus("copilot")).authenticated);
		expect(reads).toEqual([true, false, false]);
	});

	it("reports the gh CLI failure and counts as signed out", async () => {
		vi.stubGlobal("electronAPI", { checkCopilotAuth: vi.fn().mockRejectedValue(new Error("gh missing")) });
		expect(await providerRegistry.checkProviderStatus("copilot")).toMatchObject({
			available: true,
			authenticated: false,
			error: "gh missing",
		});
	});

	it("is taken as signed in outside the desktop app", async () => {
		vi.stubGlobal("electronAPI", undefined);
		expect((await providerRegistry.checkProviderStatus("copilot")).authenticated).toBe(true);
	});
});

describe("agent CLIs", () => {
	it("are available and signed in when their CLI is installed", async () => {
		const checkAgentCli = vi.fn().mockResolvedValueOnce({ installed: true }).mockResolvedValueOnce({ installed: false });
		vi.stubGlobal("electronAPI", { checkAgentCli });
		expect(await providerRegistry.checkProviderStatus("opencode")).toMatchObject({ available: true, authenticated: true });
		expect(await providerRegistry.checkProviderStatus("pi")).toMatchObject({ available: false, authenticated: false });
		expect(checkAgentCli.mock.calls).toEqual([["opencode"], ["pi"]]);
	});

	it("are taken as ready when the install cannot be checked", async () => {
		vi.stubGlobal("electronAPI", {});
		expect(await providerRegistry.checkProviderStatus("gemini-cli")).toMatchObject({ available: true, authenticated: true });
	});
});

describe("API-key providers", () => {
	it("are signed in by a profile whose name names them, when its URL says nothing", async () => {
		const cases: Array<[string, string]> = [
			["openai", "My OpenAI key"],
			["google", "Gemini pro"],
			["meta", "Llama box"],
			["mistral", "Mistral EU"],
			["deepseek", "DeepSeek"],
			["aws", "Bedrock prod"],
			["grok", "Grok"],
			["windsurf", "Windsurf seat"],
		];
		for (const [name, label] of cases) {
			const status = await providerRegistry.checkProviderStatus(name, [profile(label, "http://localhost:11434")]);
			expect([name, status.authenticated]).toEqual([name, true]);
		}
	});

	it("fall back to a custom provider when nothing names one", async () => {
		const others = [profile("OpenRouter"), profile("Hugging Face"), profile("Ollama"), profile("Claude")];
		expect((await providerRegistry.checkProviderStatus("custom", others)).authenticated).toBe(false);
		expect((await providerRegistry.checkProviderStatus("custom", [...others, profile("team proxy")])).authenticated).toBe(
			true,
		);
	});

	it("are signed out without a matching profile", async () => {
		expect((await providerRegistry.checkProviderStatus("mistral", [profile("Gemini")])).authenticated).toBe(false);
	});
});

describe("an OAuth provider added at run time", () => {
	it("is not signed in, having no sign-in the registry knows", async () => {
		providerRegistry.addProvider({
			...(providerRegistry.getProvider("custom") as Provider),
			name: "sso-only",
			requiresApiKey: false,
			requiresOAuth: true,
			requiresCLI: false,
		});
		expect(await providerRegistry.checkProviderStatus("sso-only")).toMatchObject({ available: true, authenticated: false });
	});
});
