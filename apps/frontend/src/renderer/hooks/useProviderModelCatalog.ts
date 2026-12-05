/** Shared provider catalog. Every selector subscribes to the same snapshot.
 * Live discovery is refreshed while in use and on window focus. Without an API
 * key the backend answers from the public model registry (models.dev), so a
 * release reaches the dropdowns without a code change. Static entries are
 * generated from the backend registry and are only an offline fallback.
 */
import { useCallback, useEffect, useSyncExternalStore } from "react";
import {
	AZURE_OPENAI_ID,
	parseAzureDeployments,
} from "../../shared/constants/azure-openai";
import { useAiAccountsStore } from "../stores/ai-accounts-store";
import { useSettingsStore } from "../stores/settings-store";
import {
	dedupeModelCatalog,
	getModelsForProvider,
	sortClaudeCatalog,
} from "../../shared/constants/models";
import { dedupeLocalCatalog } from "../../shared/utils/local-models";
import { providerRegistry } from "../../shared/services/providerRegistry";
import { localBackendFetch } from "../lib/local-backend";

/**
 * `live`: the provider's own API (a key is configured).
 * `registry`: the public model registry — what the provider has released,
 * read without a key. `cache`: an earlier `live` answer. `static`: offline.
 */
export type CatalogSource = "live" | "cache" | "registry" | "static";

/** Subset of ProviderModel — `tier` and `supportsThinking` are optional. */
export interface CatalogModel {
	value: string;
	label: string;
	tier?: "flagship" | "standard" | "fast" | "local";
	supportsThinking?: boolean;
	/**
	 * For local providers (Ollama/LM Studio) only: whether this model is
	 * actually pulled on the server (came from the live /api/tags listing) vs
	 * merely a catalog suggestion the user could download.
	 */
	installed?: boolean;
	/**
	 * For local providers only: whether the model supports native tool-calling.
	 * `false` means the backend confirmed it CANNOT drive agentic phases, so the
	 * picker hides it. `undefined` = unknown (kept).
	 */
	supports_tools?: boolean;
	/** For local providers only: parameter count in billions (e.g. 8, 70). Used
	 * to warn that a small model is weak for planning. null/undefined = unknown. */
	param_b?: number | null;
	/** For gateways (OpenRouter, Hugging Face): USD per million tokens, as the
	 * gateway reports it. null/undefined = unknown. */
	inputPrice?: number | null;
	outputPrice?: number | null;
	contextWindow?: number | null;
	/** For Hugging Face: how many inference providers serve it with tools. */
	providerCount?: number;
}

export interface ProviderModelCatalog {
	models: readonly CatalogModel[];
	source: CatalogSource;
	fetchedAt: number | null;
	error: string | null;
	loading: boolean;
	refresh: () => void;
}

interface CatalogResponse {
	provider: string;
	models: CatalogModel[];
	source: CatalogSource;
	fetchedAt: number | null;
	error: string | null;
}

interface CatalogState {
	snapshot: Omit<ProviderModelCatalog, "refresh">;
	listeners: Set<() => void>;
	pending?: Promise<void>;
	refreshAfterPending?: boolean;
	checkedAt: number;
	timer?: ReturnType<typeof setInterval>;
}
const catalogs = new Map<string, CatalogState>();
const isLocal = (provider: string) =>
	["ollama", "local", "lm-studio", "llama-cpp"].includes(provider);
const normalize = (provider: string) =>
	({
		local: "ollama",
		claude: "anthropic",
		gemini: "google",
		lmstudio: "lm-studio",
		llamacpp: "llama-cpp",
	})[provider] ?? provider;
const ttl = (provider: string) => (isLocal(provider) ? 30_000 : 15 * 60_000);
/** Coding-agent CLIs: the CLI lists the models of the providers signed in to it. */
const AGENT_CLIS = new Set(["opencode", "pi", "antigravity", "gemini-cli"]);
/**
 * Providers whose live answer is this account's own list. Adding the shipped
 * list to it would offer models the account cannot call (Copilot answers
 * `model_not_available_for_integrator`, a CLI `unknown model`).
 */
const ACCOUNT_SCOPED = new Set(["copilot", ...AGENT_CLIS]);
/** The list each CLI ships with, offered when the CLI cannot be asked. */
const CLI_SHIPPED = new Map(
	providerRegistry
		.getAllProviders()
		.filter((p) => AGENT_CLIS.has(p.name))
		.map((p) => [p.name, p.models]),
);

function prepareModels(
	provider: string,
	live: readonly CatalogModel[],
	source: CatalogSource,
): CatalogModel[] {
	if (provider === "openai-codex") {
		return live.length
			? [...live]
			: [
					{
						value: "gpt-5.5",
						label: "GPT-5.5",
						tier: "flagship",
						supportsThinking: true,
					},
				];
	}
	const fallback = CLI_SHIPPED.get(provider) ?? getModelsForProvider(provider);
	if (
		ACCOUNT_SCOPED.has(provider) &&
		live.length &&
		(source === "live" || source === "cache")
	) {
		// A CLI's ids are `provider/model` as the CLI wrote them: two spellings
		// are two ids it accepts, never collapsed onto one.
		return AGENT_CLIS.has(provider)
			? [...live]
			: dedupeModelCatalog<CatalogModel>([...live]);
	}
	const merged = dedupeModelCatalog<CatalogModel>([...live, ...fallback]);
	if (provider === "anthropic") return sortClaudeCatalog(merged);
	if (isLocal(provider)) {
		return dedupeLocalCatalog(
			merged,
			source === "static" ? [] : live.map((m) => m.value),
		).filter((m) => m.supports_tools !== false);
	}
	return merged;
}

function stateFor(provider: string): CatalogState {
	let state = catalogs.get(provider);
	if (!state) {
		state = {
			snapshot: {
				models: prepareModels(provider, [], "static"),
				source: "static",
				fetchedAt: null,
				error: null,
				// Do not migrate a saved Codex choice against the offline fallback
				// before its account inventory has been read for the first time.
				loading: provider === "openai-codex",
			},
			listeners: new Set(),
			checkedAt: 0,
		};
		catalogs.set(provider, state);
	}
	return state;
}
function publish(
	state: CatalogState,
	patch: Partial<CatalogState["snapshot"]>,
) {
	state.snapshot = { ...state.snapshot, ...patch };
	for (const listener of state.listeners) listener();
}
/**
 * Azure OpenAI's models: the deployments named on its provider page, read
 * from the settings (an API key cannot list them, so nothing is fetched).
 */
/**
 * Azure OpenAI's deployments, the default first: the default account's (Settings
 * → AI accounts) when it has one, else the provider page's, then those of the
 * other accounts, so a task pinned to one of them finds its own.
 */
function azureDeploymentNames(): string[] {
	const page = parseAzureDeployments(useSettingsStore.getState().settings.globalAzureOpenAIDeployments);
	const { accounts, defaults } = useAiAccountsStore.getState();
	const azure = accounts.filter((account) => account.provider === AZURE_OPENAI_ID);
	const chosen = azure.find((account) => account.id === defaults[AZURE_OPENAI_ID])?.deployments ?? [];
	const others = azure.flatMap((account) => account.deployments ?? []);
	return parseAzureDeployments([...chosen, ...page, ...others]);
}
function azureDeploymentModels(): CatalogModel[] {
	return azureDeploymentNames().map((name) => ({ value: name, label: name, tier: "standard" }));
}
/** What the Azure list depends on in the accounts store, as one comparable value. */
function azureAccountsKey(state: ReturnType<typeof useAiAccountsStore.getState>): string {
	const azure = state.accounts.filter((account) => account.provider === AZURE_OPENAI_ID);
	return `${state.defaults[AZURE_OPENAI_ID] ?? ""}|${azure.map((a) => a.deployments?.join(",") ?? "").join(";")}`;
}
async function load(provider: string, force = false): Promise<void> {
	const state = stateFor(provider);
	if (!provider) return;
	if (provider === AZURE_OPENAI_ID) {
		state.checkedAt = Date.now();
		const models = azureDeploymentModels();
		publish(state, { models, source: models.length ? "live" : "static", fetchedAt: Date.now(), error: null });
		return;
	}
	if (state.pending) {
		if (force) state.refreshAfterPending = true;
		return state.pending;
	}
	if (!force && Date.now() - state.checkedAt < ttl(provider)) return;
	const controller = new AbortController();
	const timeout = setTimeout(() => controller.abort(), 20_000);
	publish(state, { loading: true });
	state.pending = (async () => {
		try {
			const res = await localBackendFetch(
				`/providers/models/${encodeURIComponent(provider)}/catalog${force ? "?refresh=true" : ""}`,
				{ signal: controller.signal },
			);
			if (!res.ok) throw new Error(`HTTP ${res.status}`);
			if (!res.headers.get("content-type")?.includes("application/json"))
				throw new Error("non-json");
			const data = (await res.json()) as CatalogResponse;
			if (controller.signal.aborted) return;
			if (
				!Array.isArray(data.models) ||
				data.models.some(
					(m) =>
						!m ||
						typeof m.value !== "string" ||
						!m.value ||
						typeof m.label !== "string",
				)
			)
				throw new Error("invalid-catalog");
			publish(state, {
				models: prepareModels(provider, data.models, data.source),
				source: data.source,
				fetchedAt: data.fetchedAt ?? null,
				error: data.error ?? null,
			});
		} catch (err) {
			publish(state, {
				error: err instanceof Error ? err.message : "fetch_failed",
				...(isLocal(provider)
					? {
							models: prepareModels(provider, [], "static"),
							source: "static" as const,
							fetchedAt: null,
						}
					: {}),
			});
		} finally {
			clearTimeout(timeout);
			state.checkedAt = Date.now();
			state.pending = undefined;
			publish(state, { loading: false });
			if (state.refreshAfterPending) {
				state.refreshAfterPending = false;
				queueMicrotask(() => {
					void load(provider, true);
				});
			}
		}
	})();
	return state.pending;
}
function subscribe(provider: string, listener: () => void) {
	const state = stateFor(provider);
	state.listeners.add(listener);
	const onFocus = () => {
		void load(provider);
	};
	window.addEventListener("focus", onFocus);
	if (state.listeners.size === 1) {
		state.timer = setInterval(onFocus, ttl(provider));
	}
	void load(provider);
	return () => {
		state.listeners.delete(listener);
		// Remove the exact callback registered by this subscription, even if another
		// screen is still subscribed. Each active screen also revalidates on focus.
		window.removeEventListener("focus", onFocus);
		if (!state.listeners.size) {
			clearInterval(state.timer);
		}
	};
}
export function useProviderModelCatalog(
	provider: string,
): ProviderModelCatalog {
	const authMode = useSettingsStore((s) => s.settings.globalOpenAIAuthMode);
	const azureDeployments = useSettingsStore((s) => s.settings.globalAzureOpenAIDeployments);
	const azureAccounts = useAiAccountsStore(azureAccountsKey);
	const key = catalogKey(provider, authMode);
	useEffect(() => {
		// A change of the deployments on the provider page or of an Azure account.
		if (key === AZURE_OPENAI_ID) void load(key, azureDeployments !== undefined || azureAccounts !== "|");
	}, [key, azureDeployments, azureAccounts]);
	const snapshot = useSyncExternalStore(
		useCallback((listener) => subscribe(key, listener), [key]),
		useCallback(() => stateFor(key).snapshot, [key]),
	);
	const refresh = useCallback(() => {
		void load(key, true);
	}, [key]);
	return { ...snapshot, refresh };
}

/**
 * The same catalog, awaited once, for callers that are not a component.
 *
 * The Arena needs every configured provider's catalog at once, which a hook
 * cannot express (one hook per provider, and the set is only known at runtime).
 * It goes through the same cache, the same TTL and the same in-flight
 * deduplication as the hook — a second fetcher would be a second answer to
 * "what models does this provider have".
 */
export async function fetchProviderModelCatalog(
	provider: string,
	force = false,
): Promise<Omit<ProviderModelCatalog, "refresh">> {
	const key = catalogKeyFromSettings(provider);
	await load(key, force);
	return stateFor(key).snapshot;
}

/** Invalidate after a provider configuration or local inventory changes. */
export function refreshProviderModelCatalog(provider: string): void {
	const key = catalogKeyFromSettings(provider);
	const state = stateFor(key);
	state.checkedAt = 0;
	if (state.listeners.size) void load(key, true);
}

function catalogKey(provider: string, authMode: string | undefined): string {
	const key = normalize(provider.trim().toLowerCase());
	if (key === "openai" && authMode === "codex-cli") return "openai-codex";
	return key;
}

function catalogKeyFromSettings(provider: string): string {
	const key = normalize(provider.trim().toLowerCase());
	return key === "openai"
		? catalogKey(key, useSettingsStore.getState().settings.globalOpenAIAuthMode)
		: key;
}
