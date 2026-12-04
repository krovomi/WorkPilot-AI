// Types unifiés pour la gestion multi-connecteur
export type LLMProvider =
	| "claude"
	| "copilot"
	| "openai"
	| "mistral"
	| "grok"
	| "gemini"
	| "ollama"
	| "AWS"
	| "windsurf"
	| "cursor"
	| string;
