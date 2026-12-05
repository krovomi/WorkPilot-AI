/** A gateway's settings: the model picked in its live catalogue becomes the default model, the key kept. */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiKeyConfigContent } from "../ApiKeyConfigContent";
import type { ProviderConfig } from "../providerConfig";

vi.mock("../GatewayModelCatalog", () => ({
	GatewayModelCatalog: ({ onSelectModel }: { onSelectModel: (model: string) => void }) => (
		<button type="button" onClick={() => onSelectModel("anthropic/claude-sonnet")}>
			pick
		</button>
	),
}));
vi.mock("../GatewayRoutingOptions", () => ({ GatewayRoutingOptions: () => null }));

describe("ApiKeyConfigContent, gateway", () => {
	it("saves the model picked in the catalogue next to the typed key", () => {
		const onFormDataChange = vi.fn();
		render(
			<ApiKeyConfigContent
				providerConfig={{ requiresApiKey: false } as ProviderConfig}
				providerId="openrouter"
				formData={{ apiKey: "sk-or-1", model: "" }}
				showApiKey={false}
				testResult={null}
				t={(key: string) => key}
				onFormDataChange={onFormDataChange}
				onToggleShowApiKey={vi.fn()}
			/>,
		);
		fireEvent.click(screen.getByRole("button", { name: "pick" }));
		expect(onFormDataChange).toHaveBeenCalledWith({ apiKey: "sk-or-1", model: "anthropic/claude-sonnet" });
	});
});
