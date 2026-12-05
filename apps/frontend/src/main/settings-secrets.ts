/**
 * The app settings as the renderer may see and send them (rule S6). SETTINGS_GET
 * hands every set credential (isSecretSettingsKey) over as MASKED_SECRET, and
 * SETTINGS_SAVE reads the mask coming back as "keep the stored value": the
 * settings screens save the whole object on every edit.
 */
import {
	AZURE_OPENAI_SETTINGS,
	normalizeAzureOpenAIEndpoint,
} from "../shared/constants/azure-openai";
import { maskSecret, sameEndpoint, unmaskSecret } from "./utils/masked-secret";
import { isSecretSettingsKey } from "./settings-utils";

/** `settings` with every set secret replaced by the mask. */
export function maskSettingsSecrets<T extends object>(settings: T): T {
	const masked = { ...settings } as Record<string, unknown>;
	for (const [key, value] of Object.entries(masked)) {
		if (isSecretSettingsKey(key) && typeof value === "string") {
			masked[key] = maskSecret(value);
		}
	}
	return masked as T;
}

/**
 * `update` from the renderer, ready to merge over `current`: a masked secret is
 * dropped so it keeps its stored value, the text typed around a mask replaces it.
 * The custom provider key and the Azure OpenAI key follow their URL: kept
 * behind the mask, one is dropped when its URL changes, so a stored key never
 * goes to a host the renderer names.
 */
export function unmaskSettingsUpdate<T extends object>(
	update: Partial<T>,
	current: Partial<T>,
): Partial<T> {
	const result: Record<string, unknown> = { ...update };
	const stored = current as Record<string, unknown>;
	for (const [key, value] of Object.entries(result)) {
		if (!isSecretSettingsKey(key) || typeof value !== "string") continue;
		const typed = unmaskSecret(value);
		if (typed === undefined) delete result[key];
		else result[key] = typed;
	}
	for (const [urlKey, secretKey] of KEYS_BOUND_TO_THEIR_URL) {
		const url = result[urlKey];
		if (
			typeof url === "string" &&
			!(secretKey in result) &&
			typeof stored[secretKey] === "string" &&
			stored[secretKey] !== "" &&
			!sameEndpoint(endpointOf(url), endpointOf(stored[urlKey]))
		) {
			result[secretKey] = "";
		}
	}
	return result as Partial<T>;
}

/** Settings keys sent to the URL of another field: `[url field, key field]`. */
const KEYS_BOUND_TO_THEIR_URL: readonly (readonly [string, string])[] = [
	["customProviderUrl", "customProviderApiKey"],
	[AZURE_OPENAI_SETTINGS.endpoint, AZURE_OPENAI_SETTINGS.apiKey],
];

/** An Azure OpenAI resource URL as the key is sent to it (any pasted form), else the text. */
function endpointOf(value: unknown): string | undefined {
	if (typeof value !== "string") return undefined;
	return normalizeAzureOpenAIEndpoint(value) ?? value;
}
