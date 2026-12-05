/** A card the app interrupted reads so, unless it was archived or abandoned since. */
import { describe, expect, it } from "vitest";
import type { Task } from "../../../shared/types";
import { cardInterruption, countInterrupted } from "../interrupted-task";

const card = (metadata: Record<string, unknown>) => ({ id: "t", metadata }) as unknown as Task;
const shutdown = { enabled: true, reason: "app_shutdown" };

describe("cardInterruption", () => {
	it("tells an app exit from a crash", () => {
		expect(cardInterruption(card({ paused: shutdown }))).toBe("app_exit");
		expect(cardInterruption(card({ paused: { ...shutdown, crashed: true } }))).toBe("crash");
	});

	it("leaves out the person's own pause and the cards archived or abandoned since", () => {
		expect(cardInterruption(card({ paused: { enabled: true, reason: "user" } }))).toBeNull();
		expect(cardInterruption(card({ paused: shutdown, archivedAt: "2026-11-28T10:00:00Z" }))).toBeNull();
		expect(cardInterruption(card({ paused: shutdown, abandoned: true }))).toBeNull();
		expect(
			countInterrupted([card({ paused: shutdown }), card({ paused: shutdown, abandoned: true }), card({})]),
		).toBe(1);
	});
});
