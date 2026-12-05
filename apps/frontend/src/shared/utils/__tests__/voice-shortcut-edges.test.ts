/**
 * The dictation shortcut on its edges: Control and Super written on their
 * own, the Windows spelling, the keys a press can name, and an accelerator
 * that does not parse.
 */
import { describe, expect, it } from "vitest";
import {
	acceleratorFromEvent,
	eventKeyName,
	formatShortcut,
	matchesShortcut,
	parseAccelerator,
	shortcutConflict,
	toAccelerator,
} from "../voice-shortcut";

const press = (key: string, code = "", mods: Partial<Record<"ctrlKey" | "altKey" | "shiftKey" | "metaKey", boolean>> = {}) => ({
	key,
	code,
	ctrlKey: false,
	altKey: false,
	shiftKey: false,
	metaKey: false,
	...mods,
});

describe("voice shortcut", () => {
	it("reads Control and Super apart from CommandOrControl, and writes them back", () => {
		const parsed = parseAccelerator("Ctrl+Super+Alt+K");
		expect(parsed).toMatchObject({ ctrl: true, meta: true, alt: true, mod: false, key: "K" });
		expect(toAccelerator(parsed as NonNullable<typeof parsed>)).toBe("Control+Alt+Super+K");
		expect(parseAccelerator("Control+Meta+K")).toMatchObject({ ctrl: true, meta: true });
	});

	it("shows Super as Win off macOS, and an unreadable accelerator as written", () => {
		expect(formatShortcut("Control+Super+K", false)).toBe("Ctrl+Win+K");
		expect(formatShortcut("Control+Super+K", true)).toBe("⌃⌘K");
		expect(formatShortcut("Nope+", false)).toBe("Nope+");
	});

	it("names Enter, punctuation and a key a modifier changed, but not an unknown key", () => {
		expect(eventKeyName(press("Enter"))).toBe("Enter");
		expect(eventKeyName(press(";"))).toBe(";");
		expect(eventKeyName(press("√", "KeyV"))).toBe("V");
		expect(eventKeyName(press("à", "Digit0"))).toBe("0");
		expect(eventKeyName(press("Dead", "Quote"))).toBeNull();
		expect(acceleratorFromEvent(press("Shift", "ShiftLeft", { shiftKey: true }), false)).toBeNull();
	});

	it("matches nothing and conflicts as invalid for an accelerator that does not parse", () => {
		expect(matchesShortcut(press("K", "KeyK", { ctrlKey: true }), "", false)).toBe(false);
		expect(shortcutConflict("")).toBe("invalid");
	});
});
