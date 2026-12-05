/**
 * The variables an Azure OpenAI account (`ENDPOINT_PROVIDERS`) hands a task:
 * its key, its resource's endpoint and its deployments, the first being the
 * default. An account that names no deployment keeps those of the provider
 * page (the same names are often deployed on several resources).
 */

import { AZURE_OPENAI_ENV, azureTargetEnv } from "../../shared/constants/azure-openai";
import { aiAccountStore } from "./ai-accounts";

/** The variables of account `id` with `apiKey`, or undefined when it names no endpoint. */
export function azureAccountEnv(id: string, apiKey: string): Record<string, string> | undefined {
	const target = aiAccountStore().targetOf(id);
	if (!target) return undefined;
	return { [AZURE_OPENAI_ENV.apiKey]: apiKey, ...azureTargetEnv(target.endpoint, target.deployments) };
}
