/**
 * Task store edges: a plan that arrives for a card the board does not hold,
 * or a plan whose phases or subtasks are malformed, leaves the card as it was;
 * a card moved to the top of a column the saved order never listed starts
 * that column.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ImplementationPlan, Task, TaskStatus } from "../../../shared/types";
import { useTaskStore } from "../task-store";

const task = (id: string): Task =>
	({
		id,
		specId: id,
		projectId: "p1",
		title: id,
		description: "",
		status: "backlog" as TaskStatus,
		subtasks: [],
		logs: [],
		createdAt: new Date(),
		updatedAt: new Date(),
	}) as Task;

const plan = (phases: unknown): ImplementationPlan =>
	({ feature: "f", phases }) as unknown as ImplementationPlan;

const store = () => useTaskStore.getState();
let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
	vi.spyOn(console, "error").mockImplementation(() => undefined);
	useTaskStore.setState({ tasks: [task("t1")], taskOrder: null });
});

afterEach(() => vi.restoreAllMocks());

describe("a plan the card cannot take", () => {
	it("is ignored for a card the board does not hold", () => {
		const before = store().tasks;
		store().updateTaskFromPlan("ghost", plan([{ subtasks: [{ id: "s", description: "d" }] }]));
		expect(store().tasks).toBe(before);
	});

	it.each([
		["a phase without a subtask list", [{ name: "p" }], "missing or invalid subtasks array"],
		["a subtask that is not an object", [{ subtasks: [null] }], "not an object"],
		["a subtask with a blank description", [{ subtasks: [{ id: "s", description: "  " }] }], "missing or empty description"],
	])("is refused for %s, with the reason logged", (_name, phases, reason) => {
		const before = store().tasks;
		store().updateTaskFromPlan("t1", plan(phases));
		expect(store().tasks).toBe(before);
		expect(warn).toHaveBeenCalledWith(expect.stringContaining(reason));
	});
});

describe("moving a card to the top of a column", () => {
	it("starts a column the saved order never listed", () => {
		useTaskStore.setState({ taskOrder: { backlog: ["t1"] } as never });
		store().moveTaskToColumnTop("t1", "queue", "backlog");
		expect(store().taskOrder).toMatchObject({ backlog: [], queue: ["t1"] });
	});
});
