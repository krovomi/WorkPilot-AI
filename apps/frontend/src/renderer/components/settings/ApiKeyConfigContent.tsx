import { AlertCircle, CheckCircle, Globe, Key, X } from "lucide-react";
import { cn } from "@/lib/utils";
import { Alert, AlertDescription } from "../ui/alert";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { isGatewayProvider } from "../../../shared/constants/gateway-providers";
import { GatewayModelCatalog } from "./GatewayModelCatalog";
import { GatewayRoutingOptions } from "./GatewayRoutingOptions";
import { HubDiscoveryWithCloud } from "./HubDiscoveryWithCloud";
import { OllamaInstalledModels } from "./OllamaInstalledModels";
import type { ProviderConfig } from "./providerConfig";

interface ApiKeyConfigContentProps {
	readonly providerConfig: ProviderConfig;
	readonly providerId: string;
	readonly formData: Record<string, string>;
	readonly showApiKey: boolean;
	readonly testResult: { success: boolean; message: string } | null;
	// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
	readonly t: any;
	readonly onFormDataChange: (data: Record<string, string>) => void;
	readonly onToggleShowApiKey: () => void;
}

export function ApiKeyConfigContent({
	providerConfig,
	providerId,
	formData,
	showApiKey,
	testResult,
	t,
	onFormDataChange,
	onToggleShowApiKey,
}: ApiKeyConfigContentProps) {
	return (
		<div className="space-y-6">
			{providerConfig.requiresApiKey && (
				<ApiKeyInput
					value={formData.apiKey || ""}
					onChange={(value) => onFormDataChange({ ...formData, apiKey: value })}
					placeholder={providerConfig.placeholder}
					showApiKey={showApiKey}
					onToggleShow={onToggleShowApiKey}
					t={t}
				/>
			)}

			{providerConfig.apiUrl && (
				<ApiUrlInput
					value={formData.apiUrl || ""}
					onChange={(value) => onFormDataChange({ ...formData, apiUrl: value })}
					label={providerConfig.apiUrlLabel ?? t("settings:apiKeyConfig.apiUrl")}
					placeholder={providerConfig.apiUrlPlaceholder ?? providerConfig.placeholder}
				/>
			)}

			{providerConfig.model && (
				<ModelInput
					value={formData.model || ""}
					onChange={(value) => onFormDataChange({ ...formData, model: value })}
					label={providerConfig.modelLabel ?? t("settings:apiKeyConfig.defaultModel")}
					placeholder={
						providerConfig.modelPlaceholder ?? t("settings:apiKeyConfig.modelPlaceholder")
					}
					help={providerConfig.modelHelp}
				/>
			)}

			{/* Local LLM (Ollama / LM Studio / …): live Hub discovery to find a
			    model to pull. The model actually used still comes from the local
			    server; this panel only helps locate one. */}
			{providerId === "ollama" && (
				<>
					<OllamaInstalledModels
						className="pt-2 border-t border-border"
						baseUrl={formData.apiUrl}
						onSelectModel={(model) =>
							onFormDataChange({ ...formData, model })
						}
					/>
					<HubDiscoveryWithCloud
						className="pt-2 border-t border-border"
						hfToken={formData.apiKey}
						selectedModel={formData.model}
						baseUrl={formData.apiUrl}
						onSelectModel={(model) =>
							onFormDataChange({ ...formData, model })
						}
					/>
				</>
			)}

			{/* A gateway: its live catalogue, to pick the default model. */}
			{isGatewayProvider(providerId) && (
				<GatewayModelCatalog
					className="pt-2 border-t border-border"
					provider={providerId}
					selectedModel={formData.model}
					onSelectModel={(model) => onFormDataChange({ ...formData, model })}
				/>
			)}
			{isGatewayProvider(providerId) && (
				<GatewayRoutingOptions
					className="pt-2 border-t border-border"
					provider={providerId}
				/>
			)}

			{testResult && <TestResultAlert testResult={testResult} />}
		</div>
	);
}

function ApiKeyInput({
	value,
	onChange,
	placeholder,
	showApiKey,
	onToggleShow,
	t,
}: {
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly placeholder?: string;
	readonly showApiKey: boolean;
	readonly onToggleShow: () => void;
	// biome-ignore lint/suspicious/noExplicitAny: TODO: type this properly
	readonly t: any;
}) {
	return (
		<div className="space-y-2">
			<Label htmlFor="apiKey" className="flex items-center gap-2">
				<Key className="w-4 h-4" />
				{t("sections.accounts.form.apiKey")}
			</Label>
			<div className="relative">
				<Input
					id="apiKey"
					type={showApiKey ? "text" : "password"}
					placeholder={placeholder}
					value={value}
					onChange={(e) => onChange(e.target.value)}
					className="pr-10"
				/>
				<Button
					type="button"
					variant="ghost"
					size="sm"
					className="absolute right-1 top-1/2 transform -translate-y-1/2 h-6 w-6 p-0"
					onClick={onToggleShow}
				>
					{showApiKey ? <X className="w-3 h-3" /> : <Key className="w-3 h-3" />}
				</Button>
			</div>
		</div>
	);
}

function ApiUrlInput({
	value,
	onChange,
	label,
	placeholder,
}: {
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly label: string;
	readonly placeholder?: string;
}) {
	return (
		<div className="space-y-2">
			<Label htmlFor="apiUrl" className="flex items-center gap-2">
				<Globe className="w-4 h-4" />
				{label}
			</Label>
			<Input
				id="apiUrl"
				placeholder={placeholder}
				value={value}
				onChange={(e) => onChange(e.target.value)}
			/>
		</div>
	);
}

function ModelInput({
	value,
	onChange,
	label,
	placeholder,
	help,
}: {
	readonly value: string;
	readonly onChange: (value: string) => void;
	readonly label: string;
	readonly placeholder: string;
	readonly help?: string;
}) {
	return (
		<div className="space-y-2">
			<Label htmlFor="model">{label}</Label>
			<Input
				id="model"
				placeholder={placeholder}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				aria-describedby={help ? "model-help" : undefined}
			/>
			{help && (
				<p id="model-help" className="text-xs text-muted-foreground">
					{help}
				</p>
			)}
		</div>
	);
}

function TestResultAlert({
	testResult,
}: {
	readonly testResult: { success: boolean; message: string };
}) {
	return (
		<Alert
			className={cn(
				testResult.success
					? "border-success/30 bg-success/10 text-success"
					: "border-destructive/30 bg-destructive/10 text-destructive",
			)}
		>
			{testResult.success ? (
				<CheckCircle className="h-4 w-4" />
			) : (
				<AlertCircle className="h-4 w-4" />
			)}
			<AlertDescription>{testResult.message}</AlertDescription>
		</Alert>
	);
}
