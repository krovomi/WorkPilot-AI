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
});
