/**
 * Platform Abstraction Types
 *
 * Defines the contract for platform-specific operations.
 * All platform differences should be expressed through these types.
 */

/**
 * Supported operating systems
 */
export enum OS {
	Windows = "win32",
	macOS = "darwin",
	Linux = "linux",
}

/**
 * Path configuration for a platform
 */
export interface PathConfig {
	readonly separator: string;
	readonly delimiter: string;
	readonly executableExtensions: readonly string[];
}

/**
 * Common binary directories for each platform
 */
export interface BinaryDirectories {
	readonly user: string[];
	readonly system: string[];
}

/**
 * Tool detection result
 */
export interface ToolDetectionResult {
	readonly found: boolean;
	readonly path?: string;
	readonly error?: string;
}
