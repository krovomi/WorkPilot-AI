/** A chain's card read from the board: waiting, running, done, or gone. */
import { describe, expect, it } from "vitest";
import type { Task } from "../../../shared/types";
import { chainStepState, findCard } from "../chain-state";

const card = (status: string, metadata: Record<string, unknown> = {}) =>
	({ id: "t", specId: "001-a", status, metadata }) as unknown as Task;

describe("chainStepState", () => {
	it("reads the column of the card", () => {
		expect(chainStepState(undefined)).toBe("missing");
		expect(chainStepState(card("backlog"))).toBe("waiting");
		expect(chainStepState(card("queue"))).toBe("waiting");
		expect(chainStepState(card("in_progress"))).toBe("running");
		expect(chainStepState(card("human_review"))).toBe("running");
		expect(chainStepState(card("done"))).toBe("done");
		expect(chainStepState(card("done", { archivedAt: "2026-12-01" }))).toBe("done");
	});

	it("counts an archived or abandoned card as gone", () => {
		expect(chainStepState(card("backlog", { archivedAt: "2026-12-01" }))).toBe("missing");
		expect(chainStepState(card("human_review", { abandoned: true }))).toBe("missing");
	});

	it("finds a card by spec id or by id", () => {
		const tasks = [card("backlog")];
		expect(findCard(tasks, "001-a")).toBe(tasks[0]);
		expect(findCard(tasks, "t")).toBe(tasks[0]);
		expect(findCard(tasks, "002")).toBeUndefined();
	});
});
