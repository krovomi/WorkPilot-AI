/**
 * The capacity stepper of the sprint planning view: one press saves one
 * change, and a second press while the first is saving does nothing.
 */
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Sprint } from "../../../shared/types";
import type { SprintOutcome } from "../../stores/sprint-store";
import { useSprintStore } from "../../stores/sprint-store";
import { SprintCapacity } from "./SprintCapacity";

const { toast } = vi.hoisted(() => ({ toast: vi.fn() }));
vi.mock("../../hooks/use-toast", () => ({ toast }));

const sprint: Sprint = { id: "sp-0000000a", name: "Sprint 1", state: "planned", createdAt: "t" };

let answer: (outcome: SprintOutcome) => void = () => undefined;
const save = vi.fn(
	() =>
		new Promise<SprintOutcome>((resolve) => {
			answer = resolve;
		}),
);

beforeEach(() => {
	save.mockClear();
	toast.mockClear();
	useSprintStore.setState({ sprints: [sprint], save });
});

describe("SprintCapacity", () => {
	it("raises the target by one point, once while the save is under way", async () => {
		render(<SprintCapacity sprint={sprint} points={4} canEdit />);
		const more = screen.getByRole("button", { name: "Raise the capacity" });
		fireEvent.click(more);
		fireEvent.click(more);
		expect(save).toHaveBeenCalledTimes(1);
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ id: sprint.id, capacity: 21 }));
		answer({ ok: true });
		await waitFor(() => expect(more).toBeEnabled());
		expect(toast).not.toHaveBeenCalled();
	});

	it("says so when the new capacity is not saved", async () => {
		render(<SprintCapacity sprint={sprint} points={4} canEdit />);
		fireEvent.click(screen.getByRole("button", { name: "Lower the capacity" }));
		expect(save).toHaveBeenCalledWith(expect.objectContaining({ capacity: 19 }));
		answer({ ok: false, error: "failed" });
		await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ variant: "destructive" })));
	});
});
