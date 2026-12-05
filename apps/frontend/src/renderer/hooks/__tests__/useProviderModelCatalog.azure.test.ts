/** @vitest-environment jsdom */
/**
 * Azure OpenAI's model lists are the deployments named on its provider page:
 * read from the settings, never fetched (an API key cannot list them).
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const backend = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock("../../lib/local-backend", () => ({ localBackendFetch: backend.fetch }));

import type { AppSettings } from "../../../shared/types";
import { useAiAccountsStore } from "../../stores/ai-accounts-store";
import { useSettingsStore } from "../../stores/settings-store";
import {
	fetchProviderModelCatalog,
	refreshProviderModelCatalog,
	useProviderModelCatalog,
} from "../useProviderModelCatalog";

function setDeployments(value: string | undefined): void {
	const settings = useSettingsStore.getState().settings;
	useSettingsStore.setState({
		settings: { ...settings, globalAzureOpenAIDeployments: value } as AppSettings,
	});
}

describe("Azure OpenAI catalog", () => {
	beforeEach(() => {
		backend.fetch.mockReset();
		useAiAccountsStore.setState({ accounts: [], defaults: {} });
	});

	it("offers the named deployments, the default first, without asking the backend", async () => {
		setDeployments("gpt-5, gpt-5-mini");
		const { result } = renderHook(() => useProviderModelCatalog("azure-openai"));
		await waitFor(() =>
			expect(result.current.models.map((m) => m.value)).toEqual(["gpt-5", "gpt-5-mini"]),
		);
		expect(result.current.source).toBe("live");
		expect(backend.fetch).not.toHaveBeenCalled();

		act(() => setDeployments("o4-mini"));
		await waitFor(() => expect(result.current.models.map((m) => m.value)).toEqual(["o4-mini"]));
	});

	it("is empty, from no source, until a deployment is named", async () => {
		setDeployments("");
		refreshProviderModelCatalog("azure-openai");
		const snapshot = await fetchProviderModelCatalog("azure-openai", true);
		expect(snapshot.models).toEqual([]);
		expect(snapshot.source).toBe("static");
		expect(backend.fetch).not.toHaveBeenCalled();
	});

	it("offers the accounts' deployments when the page names none", async () => {
		setDeployments(undefined);
		const { result } = renderHook(() => useProviderModelCatalog("azure-openai"));
		act(() =>
			useAiAccountsStore.setState({
				accounts: [
					{ id: "a", provider: "azure-openai", name: "a", hasKey: true, createdAt: "", deployments: ["o3"] },
				],
			}),
		);
		await waitFor(() => expect(result.current.models.map((m) => m.value)).toEqual(["o3"]));
	});

	it("offers the default account's deployments first, then the page's and the other accounts'", async () => {
		setDeployments("page-model");
		const account = (id: string, deployments?: string[]) => ({
			id,
			provider: "azure-openai",
			name: id,
			hasKey: true,
			createdAt: "2026-12-05T10:00:00.000Z",
			...(deployments ? { deployments } : {}),
		});
		const { result } = renderHook(() => useProviderModelCatalog("azure-openai"));
		act(() =>
			useAiAccountsStore.setState({
				accounts: [account("other", ["o4-mini", "gpt-5"]), account("prod", ["gpt-5"]), account("bare")],
				defaults: { "azure-openai": "prod" },
			}),
		);
		await waitFor(() =>
			expect(result.current.models.map((m) => m.value)).toEqual(["gpt-5", "page-model", "o4-mini"]),
		);
		act(() => useAiAccountsStore.setState({ defaults: {} }));
		await waitFor(() =>
			expect(result.current.models.map((m) => m.value)).toEqual(["page-model", "o4-mini", "gpt-5"]),
		);
	});
});
