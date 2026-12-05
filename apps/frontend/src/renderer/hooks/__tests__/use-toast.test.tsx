/**
 * The toast queue: the newest toast shows, it can be updated, a closed one is
 * hidden at once and removed later, and dismissing without an id closes all.
 */
import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reducer, toast, useToast } from "../use-toast";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("useToast", () => {
	it("shows a toast, updates it, closes it and removes it later", () => {
		const { result } = renderHook(() => useToast());
		let shown: ReturnType<typeof toast> | undefined;
		act(() => {
			shown = toast({ title: "Saved" });
		});
		expect(result.current.toasts[0]).toMatchObject({ id: shown?.id, title: "Saved", open: true });
		act(() => shown?.update({ id: "ignored", title: "Saved again" } as never));
		expect(result.current.toasts[0]).toMatchObject({ id: shown?.id, title: "Saved again" });
		act(() => result.current.toasts[0].onOpenChange?.(false));
		expect(result.current.toasts[0].open).toBe(false);
		act(() => result.current.dismiss(shown?.id));
		act(() => vi.runAllTimers());
		expect(result.current.toasts).toEqual([]);
	});

	it("closes every toast when no id is given", () => {
		const { result, unmount } = renderHook(() => useToast());
		act(() => {
			toast({ title: "One" });
		});
		act(() => result.current.dismiss());
		expect(result.current.toasts.every((t) => t.open === false)).toBe(true);
		act(() => vi.runAllTimers());
		expect(result.current.toasts).toEqual([]);
		unmount();
	});

	it("empties the queue on a remove without an id, and leaves other toasts on an update", () => {
		const state = { toasts: [{ id: "a", title: "A" }, { id: "b", title: "B" }] } as never;
		expect(reducer(state, { type: "REMOVE_TOAST" }).toasts).toEqual([]);
		expect(reducer(state, { type: "UPDATE_TOAST", toast: { id: "b", title: "B2" } }).toasts).toEqual([
			{ id: "a", title: "A" },
			{ id: "b", title: "B2" },
		]);
	});
});
