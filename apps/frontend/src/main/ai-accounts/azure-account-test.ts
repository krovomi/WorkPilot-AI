/**
 * The connection test of a saved Azure OpenAI account: its key against its
 * own resource, and its first deployment probed (`azureOpenAIKeyCheck`). The
 * resource's model list counts Azure's base models, not the account's
 * deployments, so no model count is given.
 */

import { azureOpenAIKeyCheck } from "../services/azure-openai-key-check";

const TIMEOUT_MS = 10_000;

export interface AzureAccountTarget {
	endpoint: string;
	deployments: readonly string[];
}

export async function testAzureAccount(
	apiKey: string,
	target: AzureAccountTarget,
): Promise<{ success: boolean; message: string }> {
	try {
		const response = await azureOpenAIKeyCheck(
			apiKey,
			AbortSignal.timeout(TIMEOUT_MS),
			target.endpoint,
			target.deployments,
		);
		return response.ok
			? { success: true, message: "Azure OpenAI connection successful" }
			: {
					success: false,
					message: `Azure OpenAI returned HTTP ${response.status}${response.statusText ? `: ${response.statusText}` : ""}`,
				};
	} catch (error) {
		return { success: false, message: error instanceof Error ? error.message : "Azure OpenAI test failed" };
	}
}
