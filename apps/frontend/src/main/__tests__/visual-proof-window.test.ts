/**
 * @vitest-environment node
 *
 * The hidden window a visual proof captures a web application in runs
 * sandboxed, opens no other window and stays on the application's origin
 * (security.md, S6).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

type Listener = (event: { preventDefault: () => void }, target: string) => void;

interface Opened {
	options: Record<string, unknown>;
	openHandler?: (details: { url: string }) => unknown;
	listeners: Record<string, Listener>;
}

const opened: Opened[] = [];

vi.mock("electron", () => {
	class BrowserWindow {
		webContents: Record<string, unknown>;
		constructor(options: Record<string, unknown>) {
			const record: Opened = { options, listeners: {} };
			opened.push(record);
			this.webContents = {
				setWindowOpenHandler: (handler: Opened["openHandler"]) => {
					record.openHandler = handler;
				},
				on: (name: string, listener: Listener) => {
					record.listeners[name] = listener;
				},
			};
		}
	}
	return { BrowserWindow, session: {} };
});

const { createProofWindow } = await import("../visual-proof-window");

function navigate(record: Opened, event: string, target: string): boolean {
	const preventDefault = vi.fn();
	record.listeners[event]({ preventDefault }, target);
	return preventDefault.mock.calls.length === 0;
}

describe("createProofWindow", () => {
	beforeEach(() => {
		opened.length = 0;
	});

	it("opens a hidden sandboxed window without Node at the given size", () => {
		createProofWindow("http://localhost:5173/", { width: 800, height: 600 });

		expect(opened[0].options).toEqual({
			show: false,
			width: 800,
			height: 600,
			webPreferences: {
				contextIsolation: true,
				nodeIntegration: false,
				sandbox: true,
				webviewTag: false,
			},
		});
	});

	it("opens no other window", () => {
		createProofWindow("http://localhost:5173/", { width: 800, height: 600 });

		expect(opened[0].openHandler?.({ url: "http://localhost:5173/popup" })).toEqual({
			action: "deny",
		});
	});

	it.each(["will-navigate", "will-redirect"])(
		"lets %s through on the application's origin only",
		(event) => {
			createProofWindow("http://localhost:5173/app", { width: 800, height: 600 });
			const [record] = opened;

			expect(navigate(record, event, "http://localhost:5173/settings")).toBe(true);
			expect(navigate(record, event, "http://localhost:5174/")).toBe(false);
			expect(navigate(record, event, "https://example.com/")).toBe(false);
			expect(navigate(record, event, "not a url")).toBe(false);
		},
	);

	it("lets no navigation through when the address is not a URL", () => {
		createProofWindow("localhost:5173", { width: 800, height: 600 });
		const [record] = opened;

		expect(navigate(record, "will-navigate", "http://localhost:5173/")).toBe(false);
		expect(navigate(record, "will-redirect", "null")).toBe(false);
	});
});
