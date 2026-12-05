/**
 * The path on disk of a file the user picked in an `<input type="file">` or
 * dropped on the window, or `null` when there is none.
 *
 * Electron 32 removed the non-standard `File.path`: reading it now gives
 * `undefined`, and the `file.name` fallback that went with it handed the
 * main process a bare file name it could not find. The preload asks
 * `webUtils.getPathForFile`, the API Electron provides instead. Outside the
 * app (browser preview, tests without the bridge) there is no path.
 */
export function localFilePath(file: File): string | null {
	const path = globalThis.electronAPI?.getPathForFile?.(file);
	return typeof path === "string" && path.length > 0 ? path : null;
}
