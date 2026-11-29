/**
 * @vitest-environment jsdom
 *
 * A card reaching review, done, PR or error is announced once: a failed build
 * says so in red with the first line of its reason (even when it lands in
 * review), a review without a QA verdict says that, a split card says how many
 * parts it became, and the toast opens the board on the card. Other moves
 * stay silent.
 */
import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("react-i18next", () => ({
	useTranslation: () => ({
		t: (key: string, options?: Record<string, unknown>) => (options ? `${key}:${JSON.stringify(options)}` : key),
	}),
}));

const toast = vi.hoisted(() => vi.fn());
vi.mock("../use-toast", () => ({ toast }));

const board = vi.hoisted(() => {
	const state = {
		tasks: [] as Array<Record<string, unknown>>,
		listener: null as null | ((id: string, from: string, to: string) => void),
		jumpToTask: vi.fn(),
		registerTaskStatusChangeListener: (cb: (id: string, from: string, to: string) => void) => {
			state.listener = cb;
			return () => {
				state.listener = null;
			};
		},
	};
	const useTaskStore = Object.assign((select: (s: typeof state) => unknown) => select(state), { getState: () => state });
	return { state, useTaskStore };
});
vi.mock("../../stores/task-store", () => ({ useTaskStore: board.useTaskStore }));

import { useTaskNotifications } from "../useTaskNotifications";

const move = (id: string, to: string) => board.state.listener?.(id, "in_progress", to);
const lastToast = () => toast.mock.calls.at(-1)?.[0] as Record<string, unknown> & { onClick: () => void; action?: { props: { onClick: (e: unknown) => void } } };

beforeEach(() => {
	toast.mockClear();
	board.state.jumpToTask.mockClear();
	board.state.tasks = [
		{ id: "t1", specId: "001-a", title: "Add SSO" },
		{ id: "t2", specId: "002-b", title: "Fix login", reviewReason: "errors", errorMessage: "  tests failed\nsecond line" },
		{ id: "t3", specId: "003-c", title: "Cache", reviewReason: "qa_unverified", errorMessage: "QA could not run" },
		{ id: "t4", specId: "004-d", title: "Big", metadata: { splitGroup: { children: ["a", "b", "c"] } } },
	];
});

describe("task notifications", () => {
	it("announces a finished card and opens the board on it", () => {
		const onNavigate = vi.fn();
		renderHook(() => useTaskNotifications({ onNavigate }));
		move("t1", "done");
		expect(lastToast()).toMatchObject({ title: "statusNotifications.done.title", description: "Add SSO", variant: "default" });
		lastToast().onClick();
		expect(onNavigate).toHaveBeenCalledWith("kanban");
		expect(board.state.jumpToTask).toHaveBeenCalledWith("t1");

		const stop = vi.fn();
		lastToast().action?.props.onClick({ stopPropagation: stop });
		expect(stop).toHaveBeenCalled();
		expect(board.state.jumpToTask).toHaveBeenCalledTimes(2);
	});

	it("says a build failed, with the first line of its reason, even in review", () => {
		renderHook(() => useTaskNotifications({ onNavigate: vi.fn() }));
		move("t2", "human_review");
		expect(lastToast()).toMatchObject({ title: "statusNotifications.error.title", description: "Fix login — tests failed", variant: "destructive" });
		move("unknown-id", "error");
		expect(lastToast()).toMatchObject({ title: "statusNotifications.error.title", description: "unknown-id" });
	});

	it("says QA reached no verdict, without a red toast", () => {
		renderHook(() => useTaskNotifications({ onNavigate: vi.fn() }));
		move("003-c", "human_review");
		expect(lastToast()).toMatchObject({ title: "statusNotifications.qa_unverified.title", description: "Cache — QA could not run", variant: "default" });
	});

	it("says how many parts a split card became", () => {
		renderHook(() => useTaskNotifications({ onNavigate: vi.fn() }));
		move("t4", "done");
		expect(lastToast()).toMatchObject({
			title: "statusNotifications.split.title",
			description: 'statusNotifications.split.description:{"title":"Big","count":3}',
		});
	});

	it("stays silent for other moves, and stops listening on unmount", () => {
		const { unmount } = renderHook(() => useTaskNotifications({ onNavigate: vi.fn() }));
		move("t1", "queue");
		expect(toast).not.toHaveBeenCalled();
		unmount();
		expect(board.state.listener).toBeNull();
	});
});
