/** Board ask: an empty question or one asked while another runs is not sent; a cleared conversation stays cleared. */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { useBoardAskStore } from "../board-ask-store";

const askBoard = vi.fn();

beforeEach(() => {
	askBoard.mockReset();
	(globalThis as { electronAPI?: unknown }).electronAPI = { askBoard };
	useBoardAskStore.setState({ conversations: {}, ideas: {} });
});

describe("board ask store", () => {
	it("sends neither an empty question nor a second one while the first runs", async () => {
		let answer: (value: unknown) => void = () => undefined;
		askBoard.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		await useBoardAskStore.getState().ask("p1", "   ");
		expect(askBoard).not.toHaveBeenCalled();

		const first = useBoardAskStore.getState().ask("p1", "What is left for the release?");
		await useBoardAskStore.getState().ask("p1", "And the bugs?");
		expect(askBoard).toHaveBeenCalledTimes(1);
		answer({ success: false });
		await first;
		expect(useBoardAskStore.getState().conversations.p1).toEqual([
			expect.objectContaining({ question: "What is left for the release?", status: "error", error: "unknown" }),
		]);
	});

	it("does not bring back a conversation cleared while its answer was on the way", async () => {
		let fail: (error: unknown) => void = () => undefined;
		askBoard.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)));
		const asked = useBoardAskStore.getState().ask("p1", "Who works on checkout?");
		useBoardAskStore.getState().clear("p1");
		fail(new Error("socket closed"));
		await asked;
		expect(useBoardAskStore.getState().conversations).toEqual({});
	});
});
