/**
 * The connection test of Azure OpenAI, run in the main process.
 *
 * The endpoint is read from the Settings (or the API profile the key came
 * from), never from the renderer, and the key only travels to an Azure
 * OpenAI host (`normalizeAzureOpenAIEndpoint`). The model list refuses a bad
 * key; a one-token request then tells a deployment name that does not exist
 * (404) from one that answers, so a typo is said at test time and not at the
 * first task. Mirrors `check_key` of `apps/backend/azure_openai_provider.py`.
 */
import {
	AZURE_OPENAI_SETTINGS,
	normalizeAzureOpenAIEndpoint,
	parseAzureDeployments,
} from "../../shared/constants/azure-openai";
import { readSettingsFile } from "../settings-utils";

/** Statuses of the deployment probe that prove the deployment exists. */
const DEPLOYMENT_ANSWERS = new Set([200, 400, 429]);

export async function azureOpenAIKeyCheck(
	apiKey: string,
	signal?: AbortSignal,
	baseUrl?: string,
): Promise<Response> {
	const settings = readSettingsFile() ?? {};
	const endpoint =
		normalizeAzureOpenAIEndpoint(baseUrl) ??
		normalizeAzureOpenAIEndpoint(settings[AZURE_OPENAI_SETTINGS.endpoint]);
	if (!endpoint) {
		throw new Error(
			"Azure OpenAI endpoint missing or not an Azure OpenAI resource (https://<resource>.openai.azure.com)",
		);
	}
	const headers = { "api-key": apiKey };
	const models = await fetch(`${endpoint}/models`, { headers, signal });
	const [deployment] = parseAzureDeployments(settings[AZURE_OPENAI_SETTINGS.deployments]);
	if (!models.ok || !deployment) return models;
	const probe = await fetch(`${endpoint}/chat/completions`, {
		method: "POST",
		headers: { ...headers, "Content-Type": "application/json" },
		body: JSON.stringify({
			model: deployment,
			messages: [{ role: "user", content: "ping" }],
			max_completion_tokens: 1,
		}),
		signal,
	});
	if (DEPLOYMENT_ANSWERS.has(probe.status)) return models;
	if (probe.status === 404) {
		return new Response(null, {
			status: 404,
			statusText: `No deployment named "${deployment}" on this Azure OpenAI resource`,
		});
	}
	return probe;
}
