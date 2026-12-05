/** Azure OpenAI's page: the resource endpoint and its deployments, with their own labels. */
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { ApiKeyConfigContent } from "../ApiKeyConfigContent";
import { getProviderFields } from "../providerConfig";

describe("ApiKeyConfigContent, Azure OpenAI", () => {
	it("asks for the key, the endpoint and the deployments, and saves what is typed", () => {
		const t = (key: string) => key;
		const onFormDataChange = vi.fn();
		render(
			<ApiKeyConfigContent
				providerConfig={getProviderFields(t)["azure-openai"]}
				providerId="azure-openai"
				formData={{ apiKey: "", apiUrl: "", model: "" }}
				showApiKey={false}
				testResult={null}
				t={t}
				onFormDataChange={onFormDataChange}
				onToggleShowApiKey={vi.fn()}
			/>,
		);
		expect(screen.getByText("settings:apiKeyConfig.azure.endpoint")).toBeInTheDocument();
		expect(screen.getByText("settings:apiKeyConfig.azure.deployments")).toBeInTheDocument();
		expect(screen.getByText("settings:apiKeyConfig.azure.deploymentsHelp")).toBeInTheDocument();
		const endpoint = screen.getByPlaceholderText("https://my-resource.openai.azure.com");
		fireEvent.change(endpoint, { target: { value: "https://res.openai.azure.com" } });
		expect(onFormDataChange).toHaveBeenLastCalledWith({
			apiKey: "",
			apiUrl: "https://res.openai.azure.com",
			model: "",
		});
		const deployments = screen.getByPlaceholderText("settings:apiKeyConfig.azure.deploymentsPlaceholder");
		expect(deployments).toHaveAttribute("aria-describedby", "model-help");
		fireEvent.change(deployments, { target: { value: "gpt-5, gpt-5-mini" } });
		expect(onFormDataChange).toHaveBeenLastCalledWith({
			apiKey: "",
			apiUrl: "",
			model: "gpt-5, gpt-5-mini",
		});
	});

	it("keeps the generic labels for another provider", () => {
		const t = (key: string) => key;
		render(
			<ApiKeyConfigContent
				providerConfig={getProviderFields(t).openai}
				providerId="openai"
				formData={{}}
				showApiKey={false}
				testResult={null}
				t={t}
				onFormDataChange={vi.fn()}
				onToggleShowApiKey={vi.fn()}
			/>,
		);
		expect(screen.getByText("settings:apiKeyConfig.apiUrl")).toBeInTheDocument();
		expect(screen.getByText("settings:apiKeyConfig.defaultModel")).toBeInTheDocument();
		expect(screen.getByPlaceholderText("settings:apiKeyConfig.modelPlaceholder")).not.toHaveAttribute(
			"aria-describedby",
		);
	});
});
