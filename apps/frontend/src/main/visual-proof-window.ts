/**
 * The hidden window a visual proof captures a web application in.
 *
 * The application is the project's own code, served by the emulator: its
 * pages are content, not the app. Like the device matrix
 * (`device-matrix/device-capture.ts`), the window runs sandboxed without
 * Node, opens no other window, and stays on the application's origin, a
 * redirect included (security.md, S6: a new window gets the navigation
 * guards).
 */
import { BrowserWindow } from "electron";
import { sameOrigin } from "./device-matrix/device-capture";

/** A hidden, locked-down window that stays on the origin of `url`. */
export function createProofWindow(
	url: string,
	viewport: { width: number; height: number },
): BrowserWindow {
	let origin = "";
	try {
		origin = new URL(url).origin;
	} catch {
		// Not a URL: no navigation is let through.
	}
	const window = new BrowserWindow({
		show: false,
		width: viewport.width,
		height: viewport.height,
		webPreferences: {
			contextIsolation: true,
			nodeIntegration: false,
			sandbox: true,
			webviewTag: false,
		},
	});
	const contents = window.webContents;
	contents.setWindowOpenHandler(() => ({ action: "deny" }));
	const stayOnOrigin = (event: { preventDefault: () => void }, target: string) => {
		if (!sameOrigin(target, origin)) event.preventDefault();
	};
	contents.on("will-navigate", stayOnOrigin);
	contents.on("will-redirect", stayOnOrigin);
	return window;
}
