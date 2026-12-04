import {
	AlertTriangle,
	Check,
	ChevronDown,
	Code,
	Copy,
	Plus,
	RotateCcw,
	X,
	Zap,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { SNIPPET_TYPES } from "../../../shared/types/context-aware-snippets";
import type { ContextAwareSnippetResult } from "../../stores/context-aware-snippets-store";
import {
	cancelSnippetGeneration,
	resetSnippetRun,
	startSnippetGeneration,
	useContextAwareSnippetsStore,
} from "../../stores/context-aware-snippets-store";
import { useProjectStore } from "../../stores/project-store";
import { CharterButton, Notice, ScanLine } from "../charter";
import "../charter/charter.css";
import { Button } from "../ui/button";
import {
	Collapsible,
	CollapsibleContent,
	CollapsibleTrigger,
} from "../ui/collapsible";
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from "../ui/dialog";
import { Label } from "../ui/label";
import {
	Select,
	SelectContent,
	SelectItem,
	SelectTrigger,
	SelectValue,
} from "../ui/select";
import { Switch } from "../ui/switch";
import { Textarea } from "../ui/textarea";

/** The languages offered by hand, by their own names (never translated). */
const COMMON_LANGUAGES: ReadonlyArray<readonly [id: string, name: string]> = [
	["javascript", "JavaScript"],
	["typescript", "TypeScript"],
	["python", "Python"],
	["java", "Java"],
	["csharp", "C#"],
	["cpp", "C++"],
	["go", "Go"],
	["rust", "Rust"],
	["php", "PHP"],
	["ruby", "Ruby"],
];

/** Error codes with their own sentence; anything else reads as `generic`. */
const KNOWN_ERROR_CODES = new Set([
	"auth",
	"rate_limit",
	"quota",
	"network",
	"timeout",
	"provider_unavailable",
	"provider_error",
	"empty_response",
	"invalid_response",
	"empty_description",
	"invalid_input",
	"runner_missing",
	"python_missing",
	"project_not_found",
	"spawn_failed",
	"process_failed",
	"ipc_failed",
]);

/**
 * ContextAwareSnippetsDialog — AI-powered context-aware code snippet generator.
 *
 * Shows a dialog where users can describe a snippet, choose type and language,
 * and receive an AI-generated snippet adapted to their project's style and conventions.
 *
 * Usage:
 *   const { openDialog, closeDialog, isOpen } = useContextAwareSnippetsStore();
 *   <ContextAwareSnippetsDialog />
 */
interface ContextAwareSnippetsDialogProps {
	/** Called when the user clicks "Copy Snippet" with the generated code */
	readonly onCopySnippet?: (snippet: string) => void;
}

export function ContextAwareSnippetsDialog({
	onCopySnippet,
}: ContextAwareSnippetsDialogProps) {
	const { t } = useTranslation(["contextAwareSnippets", "common", "navigation"]);
	const [copied, setCopied] = useState(false);
	const streamOutputRef = useRef<HTMLPreElement>(null);

	const {
		isOpen,
		closeDialog,
		phase,
		status,
		streamingOutput,
		result,
		error,
		errorCode,
		snippetType,
		description,
		language,
		autoDetectLanguage,
		setSnippetType,
		setDescription,
		setLanguage,
		setAutoDetectLanguage,
	} = useContextAwareSnippetsStore(
		useShallow((s) => ({
			isOpen: s.isOpen,
			closeDialog: s.closeDialog,
			phase: s.phase,
			status: s.status,
			streamingOutput: s.streamingOutput,
			result: s.result,
			error: s.error,
			errorCode: s.errorCode,
			snippetType: s.snippetType,
			description: s.description,
			language: s.language,
			autoDetectLanguage: s.autoDetectLanguage,
			setSnippetType: s.setSnippetType,
			setDescription: s.setDescription,
			setLanguage: s.setLanguage,
			setAutoDetectLanguage: s.setAutoDetectLanguage,
		})),
	);

	const selectedProjectId = useProjectStore((s) => s.selectedProjectId);

	// Follow the text as it is written.
	// biome-ignore lint/correctness/useExhaustiveDependencies: scroll on each new chunk
	useEffect(() => {
		if (streamOutputRef.current) {
			streamOutputRef.current.scrollTop = streamOutputRef.current.scrollHeight;
		}
	}, [streamingOutput]);

	const handleGenerate = useCallback(() => {
		// Generate is disabled without both; this only narrows the type.
		if (!selectedProjectId || !description.trim()) return;

		// Failures are reported through the store; nothing to await here.
		void startSnippetGeneration(selectedProjectId);
	}, [selectedProjectId, description]);

	const handleCopy = useCallback(
		async (text: string) => {
			try {
				await navigator.clipboard.writeText(text);
				setCopied(true);
				setTimeout(() => setCopied(false), 2000);
				if (onCopySnippet) {
					onCopySnippet(text);
				}
			} catch {
				// Clipboard not available
			}
		},
		[onCopySnippet],
	);

	const handleCancel = useCallback(() => {
		cancelSnippetGeneration();
	}, []);

	// Back to the form, inputs kept, to adjust and generate again.
	const handleTryAgain = useCallback(() => {
		resetSnippetRun();
	}, []);

	// Closing does not stop a run: it goes on in the main process, the sidebar
	// badge reports it, and reopening the dialog shows it again.
	const handleClose = useCallback(() => {
		closeDialog();
	}, [closeDialog]);

	const isGenerating = phase === "generating";
	const isComplete = phase === "complete";
	const isError = phase === "error";
	const canGenerate =
		description.trim().length > 0 && selectedProjectId && !isGenerating;

	return (
		<Dialog open={isOpen} onOpenChange={(open) => !open && handleClose()}>
			<DialogContent className="wp-scope sm:max-w-[800px] max-h-[90vh] flex flex-col">
				<DialogHeader>
					<span className="wp-kicker">{t("navigation:groups.explore")}</span>
					<DialogTitle className="wp-title flex items-center gap-2">
						<Zap className="h-5 w-5 text-primary" />
						{t("contextAwareSnippets:title")}
					</DialogTitle>
					<DialogDescription>
						{t("contextAwareSnippets:description")}
					</DialogDescription>
				</DialogHeader>

				<div className="flex-1 overflow-y-auto space-y-4 py-2">
					{/* Snippet Type Selector */}
					<div className="space-y-2">
						<Label htmlFor="snippet-type-select">
							{t("contextAwareSnippets:snippetType.label")}
						</Label>
						<Select
							value={snippetType}
							onValueChange={(value) =>
								setSnippetType(value as typeof snippetType)
							}
							disabled={isGenerating}
						>
							<SelectTrigger
								id="snippet-type-select"
							>
								<SelectValue />
							</SelectTrigger>
							<SelectContent className="z-70">
								{SNIPPET_TYPES.map((type) => (
									<SelectItem key={type} value={type}>
										<div className="flex flex-col">
											<span>
												{t(`contextAwareSnippets:snippetType.options.${type}`)}
											</span>
										</div>
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<p className="text-xs text-muted-foreground">
							{t(
								`contextAwareSnippets:snippetType.descriptions.${snippetType}`,
							)}
						</p>
					</div>

					{/* Description */}
					<div className="space-y-2">
						<Label htmlFor="snippet-description">
							{t("contextAwareSnippets:snippetDescription.label")}
						</Label>
						<Textarea
							id="snippet-description"
							value={description}
							onChange={(e) => setDescription(e.target.value)}
							placeholder={t(
								"contextAwareSnippets:snippetDescription.placeholder",
							)}
							className="min-h-[100px]"
							disabled={isGenerating}
						/>
					</div>

					{/* Language Selection */}
					<div className="space-y-2">
						<div className="flex items-center justify-between">
							<Label htmlFor="language-select">
								{t("contextAwareSnippets:language.label")}
							</Label>
							<div className="flex items-center space-x-2">
								<Switch
									id="auto-detect"
									checked={autoDetectLanguage}
									onCheckedChange={setAutoDetectLanguage}
									disabled={isGenerating}
								/>
								<Label htmlFor="auto-detect" className="text-sm">
									{t("contextAwareSnippets:language.autoDetect")}
								</Label>
							</div>
						</div>
						<Select
							value={language}
							onValueChange={setLanguage}
							disabled={isGenerating || autoDetectLanguage}
						>
							<SelectTrigger
								id="language-select"
							>
								<SelectValue
									placeholder={t("contextAwareSnippets:language.placeholder")}
								/>
							</SelectTrigger>
							<SelectContent className="z-70">
								{COMMON_LANGUAGES.map(([id, name]) => (
									<SelectItem key={id} value={id}>
										{name}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						{autoDetectLanguage && (
							<p className="text-xs text-muted-foreground">
								{t("contextAwareSnippets:language.autoDetectDescription")}
							</p>
						)}
					</div>

					{/* No Project Warning */}
					{!selectedProjectId && (
						<Notice tone="amber" icon={AlertTriangle}>
							{t("contextAwareSnippets:errors.noProject")}
						</Notice>
					)}

					{/* Status / Streaming Output during generation */}
					{isGenerating && (
						<div className="space-y-3">
							<ScanLine
								label={t(`contextAwareSnippets:status.${status || "context"}`)}
							/>
							<p className="text-xs text-muted-foreground">
								{t("contextAwareSnippets:status.backgroundHint")}
							</p>
							{streamingOutput && (
								<div className="space-y-1">
									<Label className="text-xs text-muted-foreground">
										{t("contextAwareSnippets:result.streamingOutput")}
									</Label>
									<pre
										ref={streamOutputRef}
										className="wp-code max-h-[200px] overflow-y-auto whitespace-pre-wrap wrap-break-word p-3 text-xs"
									>
										{streamingOutput}
									</pre>
								</div>
							)}
						</div>
					)}

					{/* Error state */}
					{isError && <ErrorView code={errorCode} detail={error} t={t} />}

					{/* Result */}
					{isComplete && result && (
						<ResultView
							result={result}
							copied={copied}
							onCopy={handleCopy}
							t={t}
						/>
					)}
				</div>

				{/* Footer Buttons */}
				<DialogFooter className="gap-2 sm:gap-2">
					{phase === "idle" && (
						<>
							<CharterButton variant="ghost" onClick={handleClose}>
								{t("contextAwareSnippets:actions.close")}
							</CharterButton>
							<CharterButton
								variant="primary"
								icon={Code}
								onClick={handleGenerate}
								disabled={!canGenerate}
							>
								{t("contextAwareSnippets:actions.generate")}
							</CharterButton>
						</>
					)}

					{isGenerating && (
						<>
							<CharterButton variant="danger" icon={X} onClick={handleCancel}>
								{t("contextAwareSnippets:actions.cancel")}
							</CharterButton>
							<CharterButton onClick={handleClose}>
								{t("contextAwareSnippets:actions.runInBackground")}
							</CharterButton>
						</>
					)}

					{isError && (
						<>
							<CharterButton variant="ghost" onClick={handleClose}>
								{t("contextAwareSnippets:actions.close")}
							</CharterButton>
							<CharterButton
								variant="primary"
								icon={RotateCcw}
								onClick={handleTryAgain}
							>
								{t("contextAwareSnippets:actions.tryAgain")}
							</CharterButton>
						</>
					)}

					{isComplete && result && (
						<>
							<CharterButton variant="ghost" onClick={handleClose}>
								{t("contextAwareSnippets:actions.close")}
							</CharterButton>
							<CharterButton icon={Plus} onClick={handleTryAgain}>
								{t("contextAwareSnippets:actions.newSnippet")}
							</CharterButton>
							<CharterButton
								variant="primary"
								icon={copied ? Check : Copy}
								onClick={() => handleCopy(result.snippet)}
							>
								{copied
									? t("contextAwareSnippets:actions.copied")
									: t("contextAwareSnippets:actions.copy")}
							</CharterButton>
						</>
					)}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

/**
 * A failure, in the user's language, with the technical detail underneath.
 */
function ErrorView({
	code,
	detail,
	t,
}: {
	readonly code: string | null;
	readonly detail: string | null;
	readonly t: (key: string) => string;
}) {
	const key = code && KNOWN_ERROR_CODES.has(code) ? code : "generic";
	return (
		<div className="space-y-3 rounded-lg border border-destructive/30 bg-destructive/10 p-4">
			<div className="flex items-start gap-2">
				<AlertTriangle className="h-5 w-5 shrink-0 text-destructive" />
				<div className="space-y-1">
					<p className="text-sm font-medium text-destructive">
						{t("contextAwareSnippets:status.error")}
					</p>
					<p className="text-sm text-foreground/80">
						{t(`contextAwareSnippets:errors.codes.${key}`)}
					</p>
				</div>
			</div>
			{detail && (
				<Collapsible>
					<CollapsibleTrigger className="group flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground">
						<ChevronDown className="h-3.5 w-3.5 transition-transform group-data-[state=open]:rotate-180" />
						{t("contextAwareSnippets:errors.details")}
					</CollapsibleTrigger>
					<CollapsibleContent>
						<pre className="mt-2 max-h-[160px] overflow-auto rounded-md bg-background/60 p-2 text-xs font-mono whitespace-pre-wrap wrap-break-word">
							{detail}
						</pre>
					</CollapsibleContent>
				</Collapsible>
			)}
		</div>
	);
}

/**
 * Renders the generated snippet result with context information
 */
function ResultView({
	result,
	copied,
	onCopy,
	t,
}: {
	readonly result: ContextAwareSnippetResult;
	readonly copied: boolean;
	readonly onCopy: (text: string) => void;
	readonly t: (key: string) => string;
}) {
	return (
		<div className="space-y-4">
			{/* Generated Snippet */}
			<div className="space-y-2">
				<div className="flex items-center justify-between">
					<Label className="text-sm font-medium flex items-center gap-2">
						<Code className="h-4 w-4" />
						{t("contextAwareSnippets:result.snippet")}
						{result.language && ` (${result.language})`}
					</Label>
					<Button
						variant="ghost"
						size="sm"
						onClick={() => onCopy(result.snippet)}
						className="h-7 gap-1.5 text-xs"
					>
						{copied ? (
							<>
								<Check className="h-3 w-3" />
								{t("contextAwareSnippets:actions.copied")}
							</>
						) : (
							<>
								<Copy className="h-3 w-3" />
								{t("contextAwareSnippets:actions.copy")}
							</>
						)}
					</Button>
				</div>
				<div className="bg-primary/5 border border-primary/20 rounded-lg p-3">
					<pre className="text-sm whitespace-pre-wrap font-mono overflow-x-auto">
						{result.snippet}
					</pre>
				</div>
			</div>

			{/* Description */}
			<div className="space-y-2">
				<Label className="text-sm font-medium">
					{t("contextAwareSnippets:result.description")}
				</Label>
				<p className="text-sm text-muted-foreground">{result.description}</p>
			</div>

			{/* Context Used */}
			{result.context_used.length > 0 && (
				<div className="space-y-2">
					<Label className="text-sm font-medium">
						{t("contextAwareSnippets:result.contextUsed")}
					</Label>
					<div className="flex flex-wrap gap-1">
						{result.context_used.map((context) => (
							<span
								key={`context-${context}`}
								className="bg-secondary text-secondary-foreground px-2 py-1 rounded-md text-xs"
							>
								{context}
							</span>
						))}
					</div>
				</div>
			)}

			{/* Adaptations */}
			{result.adaptations.length > 0 && (
				<div className="space-y-2">
					<Label className="text-sm font-medium">
						{t("contextAwareSnippets:result.adaptations")}
					</Label>
					<ul className="space-y-1 pl-1">
						{result.adaptations.map((adaptation) => (
							<li
								key={`adaptation-${adaptation}`}
								className="flex items-start gap-2 text-sm text-muted-foreground"
							>
								<span className="text-primary mt-1.5 shrink-0">•</span>
								<span>{adaptation}</span>
							</li>
						))}
					</ul>
				</div>
			)}

			{/* Reasoning */}
			{result.reasoning && (
				<div className="space-y-2">
					<Label className="text-sm font-medium">
						{t("contextAwareSnippets:result.reasoning")}
					</Label>
					<div className="bg-muted/50 rounded-lg p-3">
						<p className="text-sm text-muted-foreground">{result.reasoning}</p>
					</div>
				</div>
			)}
		</div>
	);
}

export default ContextAwareSnippetsDialog;
