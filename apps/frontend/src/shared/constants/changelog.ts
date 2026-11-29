/**
 * Changelog-related constants
 * Format options, audience types, and generation configuration
 */

// ============================================
// Changelog Formats
// ============================================

export const CHANGELOG_FORMAT_LABELS: Record<string, string> = {
	"keep-a-changelog": "Keep a Changelog",
	"simple-list": "Simple List",
	"github-release": "GitHub Release",
};

export const CHANGELOG_FORMAT_DESCRIPTIONS: Record<string, string> = {
	"keep-a-changelog":
		"Structured format with Added/Changed/Fixed/Removed sections",
	"simple-list": "Clean bulleted list with categories",
	"github-release": "GitHub-style release notes",
};

// ============================================
// Changelog Audience
// ============================================

export const CHANGELOG_AUDIENCE_LABELS: Record<string, string> = {
	technical: "Technical",
	"user-facing": "User-Facing",
	marketing: "Marketing",
};

export const CHANGELOG_AUDIENCE_DESCRIPTIONS: Record<string, string> = {
	technical: "Detailed technical changes for developers",
	"user-facing": "Clear, non-technical descriptions for end users",
	marketing: "Value-focused copy emphasizing benefits",
};

// ============================================
// Changelog Emoji Level
// ============================================

export const CHANGELOG_EMOJI_LEVEL_LABELS: Record<string, string> = {
	none: "None",
	little: "Headings Only",
	medium: "Headings + Highlights",
	high: "Everything",
};

export const CHANGELOG_EMOJI_LEVEL_DESCRIPTIONS: Record<string, string> = {
	none: "No emojis",
	little: "Emojis on section headings only",
	medium: "Emojis on headings and key items",
	high: "Emojis on headings and every line",
};

// ============================================
// Changelog Source Mode
// ============================================

// ============================================
// Git History Types
// ============================================

// ============================================
// Changelog Generation Stages
// ============================================

export const CHANGELOG_STAGE_LABELS: Record<string, string> = {
	loading_specs: "Loading spec files...",
	loading_commits: "Loading commits...",
	generating: "Generating changelog...",
	formatting: "Formatting output...",
	complete: "Complete",
	error: "Error",
};

// ============================================
// Default Configuration
// ============================================

// Default changelog file path
export const DEFAULT_CHANGELOG_PATH = "CHANGELOG.md";
