import { Key, Server } from "lucide-react";
import React from "react";
import { AZURE_OPENAI_ID, AZURE_OPENAI_SETTINGS } from "@shared/constants/azure-openai";
import { gatewayMap } from "@shared/constants/gateway-providers";

export interface ProviderConfig {
	apiKey?: string;
	apiUrl?: string;
	model?: string;
	description: string;
	requiresApiKey: boolean;
	placeholder?: string;
	/** The URL field's own label and placeholder, when not a generic API URL. */
	apiUrlLabel?: string;
	apiUrlPlaceholder?: string;
	/** The model field's own label, placeholder and help, when it is not one model id. */
	modelLabel?: string;
	modelPlaceholder?: string;
	modelHelp?: string;
	icon: React.ReactNode;
}

// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
export const getProviderFields = (t: any): Record<string, ProviderConfig> => ({
	openai: {
		apiKey: "globalOpenAIApiKey",
		apiUrl: "globalOpenAIApiBaseUrl",
		model: "globalOpenAIModel",
		description: t("sections.accounts.providers.openai"),
		requiresApiKey: true,
		placeholder: "sk-...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	anthropic: {
		apiKey: "globalAnthropicApiKey",
		description: t("sections.accounts.providers.anthropic"),
		requiresApiKey: true,
		placeholder: "sk-ant...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	claude: {
		apiKey: "globalAnthropicApiKey",
		description: t("sections.accounts.providers.anthropic"),
		requiresApiKey: true,
		placeholder: "sk-ant...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	gemini: {
		apiKey: "globalGoogleDeepMindApiKey",
		description: t("sections.accounts.providers.google"),
		requiresApiKey: true,
		placeholder: "AIza...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	google: {
		apiKey: "globalGoogleDeepMindApiKey",
		description: t("sections.accounts.providers.google"),
		requiresApiKey: true,
		placeholder: "AIza...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	"meta-llama": {
		apiKey: "globalMetaApiKey",
		description: t("sections.accounts.providers.meta"),
		requiresApiKey: true,
		placeholder: "META-...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	meta: {
		apiKey: "globalMetaApiKey",
		description: t("sections.accounts.providers.meta"),
		requiresApiKey: true,
		placeholder: "META-...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	mistral: {
		apiKey: "globalMistralApiKey",
		description: t("sections.accounts.providers.mistral"),
		requiresApiKey: true,
		placeholder: "MISTRAL-...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	deepseek: {
		apiKey: "globalDeepSeekApiKey",
		description: t("sections.accounts.providers.deepseek"),
		requiresApiKey: true,
		placeholder: "sk-...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	grok: {
		apiKey: "globalGrokApiKey",
		description: t("sections.accounts.providers.grok"),
		requiresApiKey: true,
		placeholder: "xai-...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	...gatewayMap((gateway) => ({
		apiKey: gateway.settingsKey,
		model: gateway.modelSettingsKey,
		description: t(`sections.accounts.providers.${gateway.id}`),
		requiresApiKey: true,
		placeholder: gateway.keyPlaceholder,
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	})),
	windsurf: {
		apiKey: "globalWindsurfApiKey",
		description: t("sections.accounts.providers.windsurf"),
		requiresApiKey: true,
		placeholder: "windsurf-...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	cursor: {
		apiKey: "globalCursorApiKey",
		description: t("sections.accounts.providers.cursor"),
		requiresApiKey: true,
		placeholder: "crsr-...",
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
	// The resource's URL and its deployment names (an API key cannot list them).
	[AZURE_OPENAI_ID]: {
		apiKey: AZURE_OPENAI_SETTINGS.apiKey,
		apiUrl: AZURE_OPENAI_SETTINGS.endpoint,
		model: AZURE_OPENAI_SETTINGS.deployments,
		description: t("sections.accounts.providers.azure-openai"),
		requiresApiKey: true,
		placeholder: t("settings:apiKeyConfig.azure.keyPlaceholder"),
		apiUrlLabel: t("settings:apiKeyConfig.azure.endpoint"),
		apiUrlPlaceholder: "https://my-resource.openai.azure.com",
		modelLabel: t("settings:apiKeyConfig.azure.deployments"),
		modelPlaceholder: t("settings:apiKeyConfig.azure.deploymentsPlaceholder"),
		modelHelp: t("settings:apiKeyConfig.azure.deploymentsHelp"),
		icon: React.createElement(Server, { className: "w-4 h-4" }),
	},
	ollama: {
		apiUrl: "globalOllamaApiUrl",
		model: "globalOllamaModel",
		description: t("sections.accounts.providers.ollama"),
		requiresApiKey: false,
		placeholder: "http://localhost:11434",
		icon: React.createElement(Server, { className: "w-4 h-4" }),
	},
	copilot: {
		description: t("sections.accounts.providers.copilot"),
		requiresApiKey: false,
		icon: React.createElement(Key, { className: "w-4 h-4" }),
	},
});
