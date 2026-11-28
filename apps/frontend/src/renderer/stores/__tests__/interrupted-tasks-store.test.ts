/**
 * @vitest-environment jsdom
 *
 * The interrupted builds offer: an empty offer changes nothing, an answer
 * rereads the board of the project on screen, and an offer sent before this
 * window listened is read once at start (unless one already arrived).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InterruptedTask } from "../../../shared/types/interrupted-tasks";

const { loadTasks } = vi.hoisted(() => ({ loadTasks: vi.fn(async () => undefined) }));
vi.mock("../task-store", () => ({ loadTasks }));

import { setupInterruptedTasksListeners, useInterruptedTasksStore } from "../interrupted-tasks-store";
import { useProjectStore } from "../project-store";

const task = (taskId: string) => ({ taskId, title: taskId }) as unknown as InterruptedTask;
const store = () => useInterruptedTasksStore.getState();
let teardown: (() => void) | null = null;

beforeEach(() => {
	loadTasks.mockClear();
	useInterruptedTasksStore.setState({ offer: null, autoResumed: null });
	useProjectStore.setState({ selectedProjectId: "p1" });
});
afterEach(() => {
	teardown?.();
	teardown = null;
	(globalThis as { electronAPI?: unknown }).electronAPI = undefined;
});

describe("interrupted tasks store", () => {
	it("ignores an empty offer", () => {
		store().receive(null as never);
		store().receive({ mode: "ask", tasks: [] } as never);
		expect(store().offer).toBeNull();
		expect(loadTasks).not.toHaveBeenCalled();
	});

	it("keeps an offer, rereads the board, and rereads it again once answered", () => {
		store().receive({ mode: "ask", tasks: [task("t1")] } as never);
		expect(store().offer).toEqual([task("t1")]);
		expect(loadTasks).toHaveBeenCalledWith("p1", { forceRefresh: true });
		store().close();
		expect(store().offer).toBeNull();
		expect(loadTasks).toHaveBeenCalledTimes(2);
	});

	it("rereads no board while no project is on screen", () => {
		useProjectStore.setState({ selectedProjectId: null });
		store().receive({ mode: "resumed", tasks: [task("t1")] } as never);
		expect(store().autoResumed).toEqual([]);
		expect(loadTasks).not.toHaveBeenCalled();
	});

	it("reads an offer sent before the window listened, and not over one that arrived", async () => {
		let push: (offer: unknown) => void = () => undefined;
		const off = vi.fn();
		let answer: (offer: unknown) => void = () => undefined;
		(globalThis as { electronAPI?: unknown }).electronAPI = {
			onInterruptedTasksOffer: (callback: typeof push) => {
				push = callback;
				return off;
			},
			getInterruptedTasks: () => new Promise((resolve) => {
				answer = resolve;
			}),
		};
		teardown = setupInterruptedTasksListeners();
		expect(setupInterruptedTasksListeners()).toBe(teardown);
		push({ mode: "ask", tasks: [task("pushed")] });
		answer({ mode: "ask", tasks: [task("stale")] });
		await Promise.resolve();
		await Promise.resolve();
		expect(store().offer).toEqual([task("pushed")]);
		teardown();
		teardown = null;
		expect(off).toHaveBeenCalled();
	});

	it("reads the stored offer at start, and survives a failed read or a missing bridge", async () => {
		(globalThis as { electronAPI?: unknown }).electronAPI = {
			getInterruptedTasks: vi.fn().mockResolvedValue({ mode: "ask", tasks: [task("t9")] }),
		};
		teardown = setupInterruptedTasksListeners();
		await vi.waitFor(() => expect(store().offer).toEqual([task("t9")]));
		teardown();

		(globalThis as { electronAPI?: unknown }).electronAPI = {
			getInterruptedTasks: vi.fn().mockRejectedValue(new Error("gone")),
		};
		teardown = setupInterruptedTasksListeners();
		await Promise.resolve();
		teardown();

		(globalThis as { electronAPI?: unknown }).electronAPI = {};
		teardown = setupInterruptedTasksListeners();
		expect(typeof teardown).toBe("function");
	});
});
