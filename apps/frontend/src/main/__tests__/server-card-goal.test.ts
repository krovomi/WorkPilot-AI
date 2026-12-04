/**
 * The goal of a server card (server mode): read from the card's settings as
 * the server validated it, set or removed with a PATCH, and a goal the server
 * refused shown with its reason instead of a goal.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({
	answer: { ok: true, data: {} } as { ok: boolean; data?: unknown; error?: string },
	calls: [] as unknown[][],
}));

vi.mock("../server-connection", () => ({
	authedFetch: async (...args: unknown[]) => {
		h.calls.push(args);
		return h.answer;
	},
}));

import { getServerCardGoal, setServerCardGoal } from "../server-card-settings";

const card = { project: { id: "p 1" }, cardId: "001-login/x" };
const goal = { command: "pnpm test", maxIterations: 3 };

beforeEach(() => {
	h.answer = { ok: true, data: {} };
	h.calls = [];
});

describe("a server card's goal", () => {
	it("is read from the card's settings, and only a goal with a command counts", async () => {
		h.answer = { ok: true, data: { settings: { goal } } };
		expect(await getServerCardGoal(card)).toEqual({ success: true, data: { goal } });
		expect(h.calls).toEqual([["/api/board/cards/001-login%2Fx?project_id=p%201", "GET"]]);

		h.answer = { ok: true, data: { settings: { goal: { command: 4 } } } };
		expect(await getServerCardGoal(card)).toEqual({ success: true, data: { goal: null } });
		h.answer = { ok: true, data: { settings: "none" } };
		expect(await getServerCardGoal(card)).toEqual({ success: true, data: { goal: null } });
		h.answer = { ok: true };
		expect(await getServerCardGoal(card)).toEqual({ success: true, data: { goal: null } });
	});

	it("that the server refused comes with its reason", async () => {
		h.answer = { ok: true, data: { settings: { goal, goalError: "The command is not allowed" } } };
		expect(await getServerCardGoal(card)).toEqual({ success: true, data: { goal: null, error: "The command is not allowed" } });
	});

	it("is an error when the server cannot be read", async () => {
		h.answer = { ok: false, error: "Forbidden" };
		expect(await getServerCardGoal(card)).toEqual({ success: false, error: "Forbidden" });
	});

	it("is set or removed with a PATCH, and comes back as the server now has it", async () => {
		h.answer = { ok: true, data: { goal } };
		expect(await setServerCardGoal(card, goal)).toEqual({ success: true, data: { goal } });
		expect(h.calls).toEqual([["/api/board/cards/001-login%2Fx/settings?project_id=p%201", "PATCH", { goal }]]);

		h.answer = { ok: true, data: { goal: null } };
		expect(await setServerCardGoal(card, null)).toEqual({ success: true, data: { goal: null } });
		expect(h.calls[1][2]).toEqual({ goal: null });

		h.answer = { ok: false, error: "Only an owner can change the goal" };
		expect(await setServerCardGoal(card, goal)).toEqual({ success: false, error: "Only an owner can change the goal" });
	});
});

it("a card's engine without a provider goes back to the server's default", async () => {
	const { settingsFromMetadata } = await import("../server-card-settings");
	expect(settingsFromMetadata({ provider: "  " } as never)).toEqual({ engine: null });
	expect(settingsFromMetadata({ provider: "anthropic", model: "", thinkingLevel: null } as never)).toEqual({
		engine: { provider: "anthropic" },
	});
});
