/**
 * The board's screen-reader line: an announcement replaces the previous one,
 * clears itself after three seconds, and no timer outlives the board.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useKanbanAccessibility } from "../useKanbanAccessibility";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useKanbanAccessibility", () => {
	it("announces, replaces and clears the line three seconds after the last message", () => {
		const { result } = renderHook(() => useKanbanAccessibility());
		act(() => result.current.announce("Picked up"));
		expect(result.current.announcement).toBe("Picked up");
		act(() => vi.advanceTimersByTime(2000));
		act(() => result.current.announce("Over Done"));
		act(() => vi.advanceTimersByTime(2000));
		expect(result.current.announcement).toBe("Over Done");
		act(() => vi.advanceTimersByTime(1000));
		expect(result.current.announcement).toBe("");
	});

	it("leaves no pending timer once the board is gone", () => {
		const { result, unmount } = renderHook(() => useKanbanAccessibility());
		act(() => result.current.announce("Dropped"));
		unmount();
		expect(vi.getTimerCount()).toBe(0);
	});
});
