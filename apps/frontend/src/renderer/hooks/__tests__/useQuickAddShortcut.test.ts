/**
 * @vitest-environment jsdom
 */
/** The board's N key stays text where the person types, editable text included. */
import { describe, expect, it } from "vitest";
import { isTypingTarget } from "../useQuickAddShortcut";

describe("isTypingTarget", () => {
	it("is text in a field and in editable content, never on the window or a plain element", () => {
		expect(isTypingTarget(null)).toBe(false);
		expect(isTypingTarget(window)).toBe(false);
		expect(isTypingTarget(document.createElement("div"))).toBe(false);
		expect(isTypingTarget(document.createElement("textarea"))).toBe(true);
		const editable = document.createElement("div");
		Object.defineProperty(editable, "isContentEditable", { value: true });
		expect(isTypingTarget(editable)).toBe(true);
	});
});
