/**
 * The live preview: one terminal created with the settings, fitted only when its
 * panel has a size, updated in place 300 ms after a change, refitted on resize,
 * and torn down on unmount.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TerminalFontSettings } from "../../../../stores/terminal-font-settings-store";
import { LivePreviewTerminal } from "../LivePreviewTerminal";

const { terminals, fits, FakeTerminal, FakeFitAddon } = vi.hoisted(() => {
	const terminals: InstanceType<typeof FakeTerminal>[] = [];
	const fits: ReturnType<typeof vi.fn>[] = [];
	class FakeTerminal {
		options: Record<string, unknown>;
		rows = 24;
		open = vi.fn();
		write = vi.fn();
		loadAddon = vi.fn();
		refresh = vi.fn();
		scrollToTop = vi.fn();
		dispose = vi.fn();
		constructor(options: Record<string, unknown>) {
			this.options = { ...options };
			terminals.push(this);
		}
	}
	class FakeFitAddon {
		fit = vi.fn();
		constructor() {
			fits.push(this.fit);
		}
	}
	return { terminals, fits, FakeTerminal, FakeFitAddon };
});
vi.mock("@xterm/xterm", () => ({ Terminal: FakeTerminal }));
vi.mock("@xterm/addon-fit", () => ({ FitAddon: FakeFitAddon }));

let observed: (() => void) | null = null;
const disconnect = vi.fn();
class FakeResizeObserver {
	constructor(callback: () => void) {
		observed = callback;
	}
	observe = vi.fn();
	disconnect = disconnect;
}

const settings: TerminalFontSettings = {
	fontFamily: ["Fira Code", "monospace"],
	fontSize: 13,
	fontWeight: 400,
	lineHeight: 1.2,
	letterSpacing: 0,
	cursorStyle: "block",
	cursorBlink: true,
	cursorAccentColor: "#112233",
	scrollback: 10000,
};
let size = { width: 600, height: 400 };

beforeEach(() => {
	terminals.length = 0;
	fits.length = 0;
	observed = null;
	disconnect.mockReset();
	size = { width: 600, height: 400 };
	vi.useFakeTimers({ shouldAdvanceTime: true });
	vi.stubGlobal("ResizeObserver", FakeResizeObserver);
	vi.stubGlobal("requestAnimationFrame", (cb: FrameRequestCallback) => setTimeout(() => cb(0), 16));
	vi.stubGlobal("cancelAnimationFrame", (id: number) => clearTimeout(id));
	vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
		() => ({ ...size, top: 0, left: 0, right: 0, bottom: 0, x: 0, y: 0, toJSON: () => ({}) }) as DOMRect,
	);
});
afterEach(() => {
	vi.useRealTimers();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

const wait = (ms: number) => act(async () => vi.advanceTimersByTimeAsync(ms));

describe("LivePreviewTerminal", () => {
	it("opens one read-only terminal with the settings and the sample, fitted from the top", async () => {
		render(<LivePreviewTerminal settings={settings} />);
		expect(terminals).toHaveLength(1);
		const [term] = terminals;
		expect(term.options).toMatchObject({
			fontFamily: "Fira Code, monospace",
			fontSize: 13,
			cursorStyle: "block",
			disableStdin: true,
			theme: expect.objectContaining({ cursorAccent: "#112233" }),
		});
		expect(term.open).toHaveBeenCalledWith(screen.getByRole("region"));
		expect(term.write).toHaveBeenCalledWith(expect.stringContaining("git status"));
		await wait(20);
		expect(fits[0]).toHaveBeenCalledTimes(1);
		expect(term.scrollToTop).toHaveBeenCalled();
	});

	it("does not fit a hidden panel", async () => {
		size = { width: 0, height: 400 };
		const view = render(<LivePreviewTerminal settings={settings} />);
		await wait(20);
		size = { width: 600, height: 0 };
		view.rerender(<LivePreviewTerminal settings={{ ...settings, fontSize: 14 }} />);
		await wait(400);
		expect(fits[0]).not.toHaveBeenCalled();
		expect(terminals[0].scrollToTop).not.toHaveBeenCalled();
	});

	it("updates the same terminal 300 ms after the last change", async () => {
		const view = render(<LivePreviewTerminal settings={settings} />);
		await wait(20);
		view.rerender(<LivePreviewTerminal settings={{ ...settings, fontSize: 15 }} />);
		await wait(100);
		view.rerender(
			<LivePreviewTerminal
				settings={{ ...settings, fontSize: 18, cursorStyle: "bar", cursorAccentColor: "#abcdef" }}
			/>,
		);
		await wait(200);
		const [term] = terminals;
		expect(term.refresh).not.toHaveBeenCalled();
		await wait(150);
		expect(terminals).toHaveLength(1);
		expect(term.options).toMatchObject({ fontSize: 18, cursorStyle: "bar" });
		expect(term.options.theme).toMatchObject({ cursorAccent: "#abcdef" });
		expect(term.refresh).toHaveBeenCalledWith(0, 23);
		expect(fits[0]).toHaveBeenCalledTimes(2);
	});

	it("refits when the panel is resized", async () => {
		render(<LivePreviewTerminal settings={settings} />);
		await wait(400);
		fits[0].mockClear();
		observed?.();
		await wait(120);
		expect(fits[0]).toHaveBeenCalledTimes(1);
	});

	it("disposes the terminal and drops pending work on unmount", async () => {
		const view = render(<LivePreviewTerminal settings={settings} />);
		view.rerender(<LivePreviewTerminal settings={{ ...settings, fontSize: 20 }} />);
		observed?.();
		view.unmount();
		await wait(400);
		const [term] = terminals;
		expect(term.dispose).toHaveBeenCalled();
		expect(disconnect).toHaveBeenCalled();
		expect(term.refresh).not.toHaveBeenCalled();
		expect(fits[0]).not.toHaveBeenCalled();
	});
});
