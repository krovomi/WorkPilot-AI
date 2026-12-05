import type { PointerEvent as ReactPointerEvent, PointerEventHandler } from "react";

/**
 * Radix menus follow the pointer only when the browser says it is a mouse
 * (`pointerType === "mouse"`): a sub-menu opens on hover and an item lights
 * up under the pointer only then. Some setups report the mouse otherwise
 * (a pen or a touch screen driver, WSLg, a remote desktop), and there the
 * sub-menus only opened on a click.
 *
 * A pointer that moves with no button pressed is hovering, whatever its
 * type: a finger never does that (a touch moves only while it presses).
 * Such a move, and the leave that ends it, reach Radix as a mouse's.
 */
let hoveringPointerId: number | null = null;

function treatAsMouse(event: ReactPointerEvent) {
	Object.defineProperty(event, "pointerType", { value: "mouse", configurable: true });
}

/** Runs before Radix's own handler, which then sees the hover as a mouse's. */
export function hoverMove<T extends Element>(
	handler?: PointerEventHandler<T>,
): PointerEventHandler<T> {
	return (event) => {
		if (event.pointerType !== "mouse") {
			if (event.buttons === 0) {
				hoveringPointerId = event.pointerId;
				treatAsMouse(event);
			} else if (hoveringPointerId === event.pointerId) {
				hoveringPointerId = null;
			}
		}
		handler?.(event);
	};
}

/** The leave that ends a hover seen by `hoverMove`. */
export function hoverLeave<T extends Element>(
	handler?: PointerEventHandler<T>,
): PointerEventHandler<T> {
	return (event) => {
		if (event.pointerType !== "mouse" && event.pointerId === hoveringPointerId) {
			treatAsMouse(event);
		}
		handler?.(event);
	};
}
