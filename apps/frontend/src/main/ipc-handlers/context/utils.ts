import { existsSync } from "node:fs";
import { readSettingsFile } from "../../settings-utils";

interface GlobalSettings {
	autoBuildPath?: string;
	globalOpenAIApiKey?: string;
}

/**
 * Get the auto-build source path from settings
 */
export function getAutoBuildSourcePath(): string | null {
	const { autoBuildPath } = loadGlobalSettings();
	return autoBuildPath && existsSync(autoBuildPath) ? autoBuildPath : null;
}

/**
 * Load global settings from user data directory (secret fields decrypted)
 */
function loadGlobalSettings(): GlobalSettings {
	return (readSettingsFile() as GlobalSettings | undefined) ?? {};
}
