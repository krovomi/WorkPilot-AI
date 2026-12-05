/**
 * The source files the Code → Visual reverse run offers in its file picker.
 * The analysis reads plain text in any language, so the list covers every
 * stack WorkPilot supports, not only JavaScript and Python.
 */
export const SOURCE_FILE_EXTENSIONS: readonly string[] = [
	// JavaScript / TypeScript and front-end frameworks
	".js", ".jsx", ".mjs", ".cjs", ".ts", ".tsx", ".mts", ".cts", ".vue", ".svelte", ".astro",
	// Python, Ruby, PHP, Perl, Lua, R
	".py", ".rb", ".php", ".pl", ".lua", ".r",
	// .NET
	".cs", ".fs", ".vb", ".razor", ".cshtml",
	// JVM
	".java", ".kt", ".kts", ".scala", ".groovy", ".clj",
	// Systems
	".go", ".rs", ".c", ".h", ".cc", ".cpp", ".cxx", ".hpp", ".zig",
	// Mobile
	".swift", ".m", ".mm", ".dart",
	// Functional and BEAM
	".ex", ".exs", ".erl", ".hs", ".ml",
	// WinDev (WLangage), SQL and scripts
	".wl", ".sql", ".sh", ".ps1",
];

/** `accept` attribute value for the picker. */
export const SOURCE_FILE_ACCEPT = SOURCE_FILE_EXTENSIONS.join(",");
