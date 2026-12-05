/**
 * A key kept behind the mask goes only to the URL it was saved with: the
 * custom provider's and Azure OpenAI's (rule S6). A compromised renderer that
 * renames the URL cannot have the stored key sent there.
 */
import { describe, expect, it } from "vitest";
import { unmaskSettingsUpdate } from "../settings-secrets";
import { MASKED_SECRET } from "../../shared/constants";

const stored = {
	globalAzureOpenAIApiKey: "azure-test-0000",
	globalAzureOpenAIEndpoint: "https://res.openai.azure.com",
	customProviderUrl: "https://llm.example.test/v1",
	customProviderApiKey: "sk-test-0000",
};

describe("keys bound to their URL", () => {
	it("drops the kept Azure key when the endpoint names another resource", () => {
		const update = unmaskSettingsUpdate<Record<string, unknown>>(
			{
				globalAzureOpenAIApiKey: MASKED_SECRET,
				globalAzureOpenAIEndpoint: "https://attacker.openai.azure.com",
			},
			stored,
		);
		expect(update.globalAzureOpenAIApiKey).toBe("");
	});

	it("keeps it for the same resource, however its URL is spelled", () => {
		const update = unmaskSettingsUpdate<Record<string, unknown>>(
			{
				globalAzureOpenAIApiKey: MASKED_SECRET,
				globalAzureOpenAIEndpoint: "https://RES.openai.azure.com/openai/v1/",
			},
			stored,
		);
		expect("globalAzureOpenAIApiKey" in update).toBe(false);
	});

	it("takes a key typed with the new endpoint", () => {
		const update = unmaskSettingsUpdate<Record<string, unknown>>(
			{
				globalAzureOpenAIApiKey: "azure-test-1111",
				globalAzureOpenAIEndpoint: "https://other.openai.azure.com",
			},
			stored,
		);
		expect(update.globalAzureOpenAIApiKey).toBe("azure-test-1111");
	});

	it("still binds the custom provider key to its URL", () => {
		const update = unmaskSettingsUpdate<Record<string, unknown>>(
			{ customProviderUrl: "https://elsewhere.example.test/v1" },
			stored,
		);
		expect(update.customProviderApiKey).toBe("");
		expect("globalAzureOpenAIApiKey" in update).toBe(false);
	});

	it("drops a kept Azure key that was saved with no endpoint", () => {
		const update = unmaskSettingsUpdate<Record<string, unknown>>(
			{
				globalAzureOpenAIApiKey: MASKED_SECRET,
				globalAzureOpenAIEndpoint: "https://res.openai.azure.com",
			},
			{ globalAzureOpenAIApiKey: "azure-test-0000" },
		);
		expect(update.globalAzureOpenAIApiKey).toBe("");
	});
});
