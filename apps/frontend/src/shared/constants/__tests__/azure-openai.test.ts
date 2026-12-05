import { describe, expect, it } from "vitest";
import { detectProvider, getProviderBadgeColor, getProviderLabel } from "../../utils/provider-detection";
import {
	AZURE_OPENAI_DOMAINS,
	azureOpenAIEnv,
	isAzureOpenAI,
	normalizeAzureOpenAIEndpoint,
	parseAzureDeployments,
} from "../azure-openai";

describe("Azure OpenAI endpoint", () => {
	it.each([
		["https://res.openai.azure.com", "https://res.openai.azure.com/openai/v1"],
		["https://res.openai.azure.com/", "https://res.openai.azure.com/openai/v1"],
		["  https://RES.openai.azure.com/openai/v1/  ", "https://res.openai.azure.com/openai/v1"],
		[
			"https://res.openai.azure.com/openai/deployments/gpt-5/chat/completions?api-version=2025-01-01-preview",
			"https://res.openai.azure.com/openai/v1",
		],
		["https://res.services.ai.azure.com/api/projects/p1", "https://res.services.ai.azure.com/openai/v1"],
		["https://res.cognitiveservices.azure.com", "https://res.cognitiveservices.azure.com/openai/v1"],
		["https://res.openai.azure.us", "https://res.openai.azure.us/openai/v1"],
		["https://res.openai.azure.cn:8443/x", "https://res.openai.azure.cn:8443/openai/v1"],
	])("reads %s as the resource's v1 API", (typed, root) => {
		expect(normalizeAzureOpenAIEndpoint(typed)).toBe(root);
	});

	it.each([
		["http://res.openai.azure.com"],
		["https://evil.example.com"],
		["https://res.openai.azure.com.evil.example"],
		["https://openai.azure.com"],
		["https://user:pw@res.openai.azure.com"],
		["not a url"],
		[""],
		[undefined],
		[42],
	])("sends no key to %s", (typed) => {
		expect(normalizeAzureOpenAIEndpoint(typed)).toBeUndefined();
	});
});

describe("Azure OpenAI deployments", () => {
	it("splits the typed list, keeps Azure's names once and in order", () => {
		expect(parseAzureDeployments("gpt-5, gpt-5-mini;o4.mini\nbad name! gpt-5 _x")).toEqual([
			"gpt-5",
			"gpt-5-mini",
			"o4.mini",
			"bad",
		]);
		expect(parseAzureDeployments(undefined)).toEqual([]);
		expect(parseAzureDeployments("a".repeat(65))).toEqual([]);
	});
});

describe("Azure OpenAI environment", () => {
	it("hands the backend the endpoint and the deployments, the first as default", () => {
		expect(
			azureOpenAIEnv("azure-openai", {
				globalAzureOpenAIEndpoint: "https://res.openai.azure.com",
				globalAzureOpenAIDeployments: "gpt-5, gpt-5-mini",
			}),
		).toEqual({
			AZURE_OPENAI_BASE_URL: "https://res.openai.azure.com/openai/v1",
			AZURE_OPENAI_DEPLOYMENTS: "gpt-5,gpt-5-mini",
			AZURE_OPENAI_DEPLOYMENT: "gpt-5",
		});
	});

	it("leaves out an endpoint that is not an Azure OpenAI resource, and other providers", () => {
		expect(
			azureOpenAIEnv("azure-openai", { globalAzureOpenAIEndpoint: "https://evil.example.com" }),
		).toEqual({});
		expect(azureOpenAIEnv("azure-openai", undefined)).toEqual({});
		expect(azureOpenAIEnv("openai", { globalAzureOpenAIDeployments: "gpt-5" })).toEqual({});
		expect(isAzureOpenAI("azure-openai")).toBe(true);
		expect(isAzureOpenAI("openai")).toBe(false);
	});

	it("detects an API profile on a resource as Azure OpenAI", () => {
		for (const domain of AZURE_OPENAI_DOMAINS) {
			expect(detectProvider(`https://res.${domain}/openai/v1`)).toBe("azure-openai");
		}
		expect(detectProvider("https://api.openai.com/v1")).toBe("openai");
		expect(getProviderLabel("azure-openai")).toBe("Azure OpenAI");
		expect(getProviderBadgeColor("azure-openai")).toContain("sky-600");
	});
});
