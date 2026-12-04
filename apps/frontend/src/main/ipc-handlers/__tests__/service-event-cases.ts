/**
 * The case every "forward a service's events to the main window" setup
 * shares: each event reaches the window on its own channel, and is dropped
 * while there is no window or once it is destroyed.
 */
import type { EventEmitter } from "node:events";
import { expect } from "vitest";
import { fakeWindow } from "./fake-process";

export function expectEventsForwarded(
	service: EventEmitter,
	setup: (getMainWindow: () => never) => void,
	events: [event: string, channel: string][],
): void {
	let win: ReturnType<typeof fakeWindow> | null = fakeWindow();
	setup(() => win as never);
	for (const [event] of events) service.emit(event, { from: event });
	expect(win.sent).toEqual(events.map(([event, channel]) => [channel, { from: event }]));
	const seen = win.sent;
	win = null;
	for (const [event] of events) service.emit(event, "dropped");
	win = fakeWindow();
	win.destroyed = true;
	for (const [event] of events) service.emit(event, "dropped");
	expect(seen).toHaveLength(events.length);
	expect(win.sent).toEqual([]);
}
