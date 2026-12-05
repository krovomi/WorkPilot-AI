/** @vitest-environment jsdom */
/**
 * useLogMatchNavigation, on a real list of marked entries: the count, the
 * first match selected by a text search, moving forward and back (wrapping),
 * the current match kept by its key across re-renders, a match that leaves
 * the list, and the jump scrolling the viewport to the match.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render } from "@testing-library/react";
import { useRef } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { LOG_VIEWPORT_DETACH_EVENT } from "../../../../lib/follow-log-viewport";
import { LOG_MATCH_ACTIVE_ATTR, type LogMatchNavigation, useLogMatchNavigation } from "../useLogMatchNavigation";

let nav: LogMatchNavigation;

function List({
	keys,
	enabled = true,
	resetKey = "q",
	selectFirstOnReset = false,
	mounted = true,
}: {
	keys: string[];
	enabled?: boolean;
	resetKey?: string;
	selectFirstOnReset?: boolean;
	mounted?: boolean;
}) {
	const containerRef = useRef<HTMLDivElement>(null);
	nav = useLogMatchNavigation({ containerRef, enabled, resetKey, selectFirstOnReset });
	if (!mounted) return null;
	return (
		<div ref={containerRef} data-testid="viewport">
			{keys.map((key) => (
				<p key={key} data-log-match={key}>
					{key}
				</p>
			))}
		</div>
	);
}

const active = () => document.querySelector(`[${LOG_MATCH_ACTIVE_ATTR}]`)?.textContent ?? null;

let scrollTo: ReturnType<typeof vi.fn>;
beforeEach(() => {
	scrollTo = vi.fn();
	HTMLElement.prototype.scrollTo = scrollTo as never;
});
afterEach(cleanup);

describe("useLogMatchNavigation", () => {
	it("counts the matches and selects none for a filter alone", () => {
		render(<List keys={["a", "b", "c"]} />);
		expect(nav.total).toBe(3);
		expect(nav.current).toBe(-1);
		expect(active()).toBeNull();
	});

	it("starts at the last match going back, and at the first going forward, wrapping around", () => {
		render(<List keys={["a", "b", "c"]} />);
		act(() => nav.previous());
		expect(active()).toBe("c");
		expect(nav.current).toBe(2);
		act(() => nav.next());
		expect(active()).toBe("a");
		act(() => nav.previous());
		expect(active()).toBe("c");
		act(() => nav.previous());
		expect(active()).toBe("b");
		cleanup();
		render(<List keys={["a", "b"]} />);
		act(() => nav.next());
		expect(active()).toBe("a");
	});

	it("selects and scrolls to the first match of a text search, centring it", () => {
		const detached = vi.fn();
		const view = render(<List keys={["a", "b"]} selectFirstOnReset />);
		expect(active()).toBe("a");
		expect(nav.current).toBe(0);
		expect(scrollTo).toHaveBeenCalledWith({ top: 0, behavior: "smooth" });
		const viewport = view.getByTestId("viewport");
		viewport.addEventListener(LOG_VIEWPORT_DETACH_EVENT, detached);
		Object.defineProperty(viewport, "clientHeight", { value: 100 });
		viewport.getBoundingClientRect = () => ({ top: 0 }) as DOMRect;
		const b = view.getByText("b");
		b.getBoundingClientRect = () => ({ top: 300, height: 20 }) as DOMRect;
		act(() => nav.next());
		expect(detached).toHaveBeenCalled();
		expect(scrollTo).toHaveBeenLastCalledWith({ top: 260, behavior: "smooth" });
		// Taller than the viewport: top-aligned.
		b.getBoundingClientRect = () => ({ top: 300, height: 400 }) as DOMRect;
		act(() => nav.previous());
		act(() => nav.next());
		expect(scrollTo).toHaveBeenLastCalledWith({ top: 292, behavior: "smooth" });
	});

	it("keeps the current match by its key when the list grows, and its place when it leaves", () => {
		const view = render(<List keys={["a", "b", "c"]} />);
		act(() => nav.next());
		act(() => nav.next());
		expect(active()).toBe("b");
		view.rerender(<List keys={["new", "a", "b", "c"]} />);
		expect(active()).toBe("b");
		expect(nav.current).toBe(2);
		view.rerender(<List keys={["new", "a", "c"]} />);
		expect(active()).toBe("c");
		view.rerender(<List keys={["x"]} />);
		expect(active()).toBe("x");
	});

	it("starts over when the search changes", () => {
		const view = render(<List keys={["a", "b"]} />);
		act(() => nav.next());
		view.rerender(<List keys={["a", "b"]} resetKey="other" />);
		expect(nav.current).toBe(-1);
		expect(active()).toBeNull();
	});

	it("does nothing while disabled, without matches, or without a list", () => {
		const view = render(<List keys={["a"]} enabled={false} />);
		act(() => nav.next());
		expect(nav.total).toBe(0);
		expect(nav.current).toBe(-1);
		expect(active()).toBeNull();
		view.rerender(<List keys={[]} />);
		act(() => nav.next());
		expect(nav.current).toBe(-1);
		view.rerender(<List keys={["a"]} mounted={false} />);
		act(() => nav.next());
		expect(nav.total).toBe(0);
	});
});
