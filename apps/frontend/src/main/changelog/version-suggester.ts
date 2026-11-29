import type { GitCommit } from "../../shared/types";
import { runOneShotLLM } from "../oneshot-llm";

interface VersionSuggestion {
	version: string;
	reason: string;
	bumpType: "major" | "minor" | "patch";
}

/** How long the suggestion may take before the plain patch bump stands. */
const SUGGESTION_TIMEOUT_MS = 60_000;

/**
 * AI-powered version bump suggester: the commits, read by the active
 * provider's model, give the semantic version bump
 */
export class VersionSuggester {
	private readonly debugEnabled: boolean;

	constructor(
		private readonly pythonPath: string,
		private readonly autoBuildSourcePath: string,
		debugEnabled: boolean,
		/** The model call; tests stand in for it. */
		private readonly complete: typeof runOneShotLLM = runOneShotLLM,
	) {
		this.debugEnabled = debugEnabled;
	}

	private debug(...args: unknown[]): void {
		if (this.debugEnabled) {
			console.warn("[VersionSuggester]", ...args);
		}
	}

	/**
	 * Suggest version bump using AI analysis of commits
	 */
	async suggestVersionBump(
		commits: GitCommit[],
		currentVersion: string,
	): Promise<VersionSuggestion> {
		this.debug("suggestVersionBump called", {
			commitCount: commits.length,
			currentVersion,
		});

		const output = await this.complete({
			prompt: this.buildPrompt(commits, currentVersion),
			autoBuildSourcePath: this.autoBuildSourcePath,
			pythonPath: this.pythonPath,
			timeoutMs: SUGGESTION_TIMEOUT_MS,
			debugLabel: "VersionSuggester",
		});
		if (!output?.trim()) {
			this.debug("AI analysis failed");
			return this.fallbackSuggestion(currentVersion);
		}
		try {
			const result = this.parseAIResponse(output.trim(), currentVersion);
			this.debug("AI suggestion parsed", result);
			return result;
		} catch (error) {
			this.debug("Failed to parse AI response", error);
			return this.fallbackSuggestion(currentVersion);
		}
	}

	/**
	 * Build the prompt that asks the model and suggest version bump
	 */
	private buildPrompt(commits: GitCommit[], currentVersion: string): string {
		const commitSummary = commits
			.map((c, i) => `${i + 1}. ${c.hash} - ${c.subject}`)
			.join("\n");

		return `You are a semantic versioning expert analyzing git commits to suggest the appropriate version bump.

Current version: ${currentVersion}

Analyze these ${commits.length} commits and determine the appropriate semantic version bump:

${commitSummary}

Consider:
- MAJOR (X.0.0): Breaking changes, API changes, removed features, architectural changes
- MINOR (0.X.0): New features, enhancements, additions that maintain backward compatibility
- PATCH (0.0.X): Bug fixes, small tweaks, documentation updates, refactoring without new features

Respond with ONLY a JSON object in this exact format (no markdown, no extra text):
{
  "bumpType": "major|minor|patch",
  "reason": "Brief explanation of the decision"
}`;
	}

	/**
	 * Parse AI response to extract version suggestion
	 */
	private parseAIResponse(
		output: string,
		currentVersion: string,
	): VersionSuggestion {
		// Extract JSON from output (Claude might wrap it in markdown or other text)
		const jsonRegex = /\{[\s\S]*"bumpType"[\s\S]*"reason"[\s\S]*\}/;
		const jsonMatch = jsonRegex.exec(output);
		if (!jsonMatch) {
			throw new Error("No JSON found in AI response");
		}

		const parsed = JSON.parse(jsonMatch[0]);
		const bumpType = parsed.bumpType as "major" | "minor" | "patch";
		const reason = parsed.reason || "AI analysis of commits";

		// Calculate new version
		const [major, minor, patch] = currentVersion.split(".").map(Number);

		let newVersion: string;
		switch (bumpType) {
			case "major":
				newVersion = `${major + 1}.0.0`;
				break;
			case "minor":
				newVersion = `${major}.${minor + 1}.0`;
				break;
			default:
				newVersion = `${major}.${minor}.${patch + 1}`;
				break;
		}

		return {
			version: newVersion,
			reason,
			bumpType,
		};
	}

	/**
	 * Fallback suggestion if AI analysis fails
	 */
	private fallbackSuggestion(currentVersion: string): VersionSuggestion {
		const [major, minor, patch] = currentVersion.split(".").map(Number);
		return {
			version: `${major}.${minor}.${patch + 1}`,
			reason: "Patch version bump (default)",
			bumpType: "patch",
		};
	}
}
