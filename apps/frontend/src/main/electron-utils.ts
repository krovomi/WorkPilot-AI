/**
 * Centralized Electron utilities to reduce duplicate imports
 * All Electron API imports should go through this module
 */

// Core Electron imports
import { BrowserWindow, dialog } from "electron";

export type { IpcMainEvent, IpcMainInvokeEvent } from "electron";
// Re-export commonly used Electron APIs using export..from syntax
export {
	app,
	BrowserWindow,
	dialog,
	ipcMain,
	Menu,
	nativeImage,
	shell,
} from "electron";

// Re-export commonly used functions
export const getCurrentWindow = (): BrowserWindow | null => {
	return (
		BrowserWindow.getFocusedWindow() || BrowserWindow.getAllWindows()[0] || null
	);
};

export const showOpenDialog = async (
	options: Electron.OpenDialogOptions,
): Promise<Electron.OpenDialogReturnValue> => {
	const window = getCurrentWindow();
	if (window) {
		return dialog.showOpenDialog(window, options);
	} else {
		return dialog.showOpenDialog(options);
	}
};

export const showSaveDialog = async (
	options: Electron.SaveDialogOptions,
): Promise<Electron.SaveDialogReturnValue> => {
	const window = getCurrentWindow();
	if (window) {
		return dialog.showSaveDialog(window, options);
	} else {
		return dialog.showSaveDialog(options);
	}
};

