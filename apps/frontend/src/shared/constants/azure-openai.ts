/**
 * Azure OpenAI: OpenAI models deployed in the person's own Azure resource.
 *
 * The renderer and main side of `apps/backend/azure_openai_provider.py`. The
 * backend drives the resource's v1 API
 * (https://learn.microsoft.com/azure/foundry/openai/api-version-lifecycle):
 * `https://<resource>.openai.azure.com/openai/v1`, no `api-version`, and a
 * request's `model` names a deployment. An API key cannot list the
 * deployments, so the provider page asks for their names.
 */

export const AZURE_OPENAI_ID = "azure-openai";

/** The Settings fields of the provider page. The key is masked to the renderer. */
export const AZURE_OPENAI_SETTINGS = {
	apiKey: "globalAzureOpenAIApiKey",
	endpoint: "globalAzureOpenAIEndpoint",
	deployments: "globalAzureOpenAIDeployments",
} as const;

/** The environment variables the backend reads. */
export const AZURE_OPENAI_ENV = {
	apiKey: "AZURE_OPENAI_API_KEY",
	endpoint: "AZURE_OPENAI_BASE_URL",
	deployments: "AZURE_OPENAI_DEPLOYMENTS",
	deployment: "AZURE_OPENAI_DEPLOYMENT",
} as const;

/**
 * The hosts of an Azure OpenAI resource: public cloud (classic and Foundry),
 * Azure Government and Azure China. The key only ever travels to one of them.
 */
export const AZURE_OPENAI_HOST_SUFFIXES: readonly string[] = [
	".openai.azure.com",
	".services.ai.azure.com",
	".cognitiveservices.azure.com",
	".openai.azure.us",
	".cognitiveservices.azure.us",
	".openai.azure.cn",
	".cognitiveservices.azure.cn",
];

/** The domains `detectProvider` reads as Azure OpenAI (suffixes without the dot). */
export const AZURE_OPENAI_DOMAINS: readonly string[] = AZURE_OPENAI_HOST_SUFFIXES.map((suffix) =>
	suffix.slice(1),
);

const API_PATH = "/openai/v1";
// Azure's rule for a deployment name: letters, digits, `-`, `_`, `.`, up to 64.
const DEPLOYMENT = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

export function isAzureOpenAI(provider: string | undefined | null): boolean {
	return provider === AZURE_OPENAI_ID;
}

/**
 * The v1 API root of an Azure OpenAI resource URL, whatever part of it was
 * pasted (portal URL, Foundry project URL, legacy deployment URL), or
 * undefined for anything that is not https on an Azure OpenAI host.
 */
export function normalizeAzureOpenAIEndpoint(value: unknown): string | undefined {
	if (typeof value !== "string" || !value.trim()) return undefined;
	let url: URL;
	try {
		url = new URL(value.trim());
	} catch {
		return undefined;
	}
	const host = url.hostname.toLowerCase();
	if (url.protocol !== "https:" || url.username || url.password) return undefined;
	if (!AZURE_OPENAI_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix) && host.length > suffix.length)) {
		return undefined;
	}
	return `https://${host}${url.port ? `:${url.port}` : ""}${API_PATH}`;
}

/**
 * The deployment names of the list typed on the provider page, in order:
 * commas, semicolons, spaces and new lines separate them; a name Azure would
 * refuse and a repeat are dropped.
 */
export function parseAzureDeployments(value: unknown): string[] {
	const parts = typeof value === "string" ? value.split(/[\s,;]+/) : Array.isArray(value) ? value : [];
	const names: string[] = [];
	for (const name of parts) {
		if (isAzureDeployment(name) && !names.includes(name)) names.push(name);
	}
	return names;
}

/** A deployment name Azure would accept. */
export function isAzureDeployment(value: unknown): value is string {
	return typeof value === "string" && DEPLOYMENT.test(value);
}

/**
 * The variables of one Azure OpenAI target (the provider page's, or an AI
 * account's): its endpoint and its deployments, the first being the default.
 */
export function azureTargetEnv(
	endpoint: string | undefined,
	deployments: readonly string[],
): Record<string, string> {
	const env: Record<string, string> = {};
	if (endpoint) env[AZURE_OPENAI_ENV.endpoint] = endpoint;
	if (deployments.length) {
		env[AZURE_OPENAI_ENV.deployments] = deployments.join(",");
		env[AZURE_OPENAI_ENV.deployment] = deployments[0];
	}
	return env;
}

/**
 * What the provider page hands the backend: the endpoint and the
 * deployments, the first being the default. Empty for another provider, and
 * the endpoint left out when it is not an Azure OpenAI resource.
 */
export function azureOpenAIEnv(
	provider: string,
	settings: Readonly<Record<string, unknown>> | undefined,
): Record<string, string> {
	if (!isAzureOpenAI(provider) || !settings) return {};
	return azureTargetEnv(
		normalizeAzureOpenAIEndpoint(settings[AZURE_OPENAI_SETTINGS.endpoint]),
		parseAzureDeployments(settings[AZURE_OPENAI_SETTINGS.deployments]),
	);
}
