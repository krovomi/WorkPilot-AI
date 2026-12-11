

/**
 * Common monospace font families organized by platform.
 * Used as fallback lists for OS-specific defaults.
 */
export const COMMON_MONOSPACE_FONTS = {
	windows: [
		"Cascadia Code",
		"Cascadia Mono",
		"Consolas",
		"Courier New",
		"Lucida Console",
		"monospace",
	],
	macos: ["SF Mono", "Menlo", "Monaco", "Courier New", "monospace"],
	linux: [
		"Ubuntu Mono",
		"Source Code Pro",
		"Liberation Mono",
		"DejaVu Sans Mono",
		"Courier New",
		"monospace",
	],
	// Popular cross-platform coding fonts
	popular: [
		"JetBrains Mono",
		"Fira Code",
		"Fira Mono",
		"Roboto Mono",
		"Inconsolata",
		"Source Code Pro",
		"Anonymous Pro",
		"Ubuntu Mono",
		"Hack",
		"monospace",
	],
} as const;
