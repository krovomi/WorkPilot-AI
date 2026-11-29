/**
 * Unit tests for progress calculation utilities
 * Tests progress percentage calculations and status determination
 */
import { describe, expect, it, } from "vitest";
import {
	calculateOverallProgress,
	calculateProgress,
	isTaskEffectivelyComplete,
	resolveOverallProgress,
} from "../progress";
import type { Subtask, SubtaskStatus } from "../types";

// Helper to create subtasks
function createSubtasks(statuses: SubtaskStatus[]): Subtask[] {
	return statuses.map((status, i) => ({
		id: `subtask-${i}`,
		title: `Subtask ${i}`,
		description: `Description ${i}`,
		status,
		files: [],
	}));
}

describe("isTaskEffectivelyComplete", () => {
	it("is true for done / pr_created", () => {
		expect(isTaskEffectivelyComplete("done")).toBe(true);
		expect(isTaskEffectivelyComplete("pr_created")).toBe(true);
	});
	it("is true for human_review ONLY when the build completed", () => {
		expect(isTaskEffectivelyComplete("human_review", "completed")).toBe(true);
		// plan_review / errors / qa_rejected still have work → NOT complete
		expect(isTaskEffectivelyComplete("human_review", "plan_review")).toBe(false);
		expect(isTaskEffectivelyComplete("human_review", "errors")).toBe(false);
		expect(isTaskEffectivelyComplete("human_review", "qa_rejected")).toBe(false);
		expect(isTaskEffectivelyComplete("human_review", undefined)).toBe(false);
	});
	it("is false for active / non-terminal states", () => {
		expect(isTaskEffectivelyComplete("in_progress")).toBe(false);
		expect(isTaskEffectivelyComplete("backlog")).toBe(false);
		expect(isTaskEffectivelyComplete("build_failed")).toBe(false);
		expect(isTaskEffectivelyComplete(undefined)).toBe(false);
	});
});

describe("calculateProgress", () => {
	describe("with 0 subtasks", () => {
		it("should return 0 for empty array", () => {
			const progress = calculateProgress([]);
			expect(progress).toBe(0);
		});
	});

	describe("with all pending subtasks", () => {
		it("should return 0 when all subtasks are pending", () => {
			const subtasks = createSubtasks(["pending", "pending", "pending"]);
			const progress = calculateProgress(subtasks);
			expect(progress).toBe(0);
		});
	});

	describe("with all completed subtasks", () => {
		it("should return 100 when all subtasks are completed", () => {
			const subtasks = createSubtasks(["completed", "completed", "completed"]);
			const progress = calculateProgress(subtasks);
			expect(progress).toBe(100);
		});

		it("should return 100 for single completed subtask", () => {
			const subtasks = createSubtasks(["completed"]);
			const progress = calculateProgress(subtasks);
			expect(progress).toBe(100);
		});
	});

	describe("with mixed status subtasks", () => {
		it("should calculate correct percentage for mixed statuses", () => {
			// 2 completed out of 4 = 50%
			const subtasks = createSubtasks([
				"completed",
				"completed",
				"pending",
				"pending",
			]);
			const progress = calculateProgress(subtasks);
			expect(progress).toBe(50);
		});

		it("should round to nearest integer", () => {
			// 1 completed out of 3 = 33.33... → 33%
			const subtasks = createSubtasks(["completed", "pending", "pending"]);
			const progress = calculateProgress(subtasks);
			expect(progress).toBe(33);
		});

		it("should handle in_progress as not completed", () => {
			// Only 'completed' status counts
			const subtasks = createSubtasks(["completed", "in_progress", "pending"]);
			const progress = calculateProgress(subtasks);
			expect(progress).toBe(33);
		});

		it("should handle failed as not completed", () => {
			const subtasks = createSubtasks(["completed", "failed", "pending"]);
			const progress = calculateProgress(subtasks);
			expect(progress).toBe(33);
		});

		it("should calculate 25% correctly", () => {
			const subtasks = createSubtasks([
				"completed",
				"pending",
				"pending",
				"pending",
			]);
			const progress = calculateProgress(subtasks);
			expect(progress).toBe(25);
		});

		it("should calculate 75% correctly", () => {
			const subtasks = createSubtasks([
				"completed",
				"completed",
				"completed",
				"pending",
			]);
			const progress = calculateProgress(subtasks);
			expect(progress).toBe(75);
		});

		it("should handle large number of subtasks", () => {
			const statuses: SubtaskStatus[] = Array(100)
				.fill("completed", 0, 73)
				.fill("pending", 73);
			const subtasks = createSubtasks(statuses as SubtaskStatus[]);
			const progress = calculateProgress(subtasks);
			expect(progress).toBe(73);
		});
	});
});

describe("calculateOverallProgress", () => {
	it("ramène une progression de phase dans la bande de cette phase", () => {
		// Le bug signalé : 15% de la phase de planification (bande 0-20) est
		// 3% de la tâche — pas 15%.
		expect(calculateOverallProgress("planning", 15)).toBe(3);
		expect(calculateOverallProgress("planning", 100)).toBe(20);
		expect(calculateOverallProgress("coding", 50)).toBe(50); // 20 + 60*0.5
		expect(calculateOverallProgress("qa_review", 100)).toBe(95);
		expect(calculateOverallProgress("complete", 0)).toBe(100);
	});

	it("borne la progression de phase à 0-100", () => {
		expect(calculateOverallProgress("coding", 150)).toBe(80);
		expect(calculateOverallProgress("coding", -10)).toBe(20);
	});

	it("renvoie null sur une phase inconnue plutôt que d'inventer 0%", () => {
		expect(calculateOverallProgress("hallucinated_phase", 50)).toBeNull();
	});
});

describe("resolveOverallProgress", () => {
	it("utilise overallProgress quand le backend en a émis un", () => {
		expect(
			resolveOverallProgress({
				phase: "planning",
				phaseProgress: 15,
				overallProgress: 3,
			}),
		).toBe(3);
	});

	it("reconstitue le pourcentage global depuis la phase à défaut", () => {
		// Un enregistrement sans overallProgress ne doit jamais faire afficher la
		// progression interne à la phase (15%) comme progression de tâche.
		expect(resolveOverallProgress({ phase: "planning", phaseProgress: 15 })).toBe(
			3,
		);
	});

	it("garde 0 distinct de « rien de connu »", () => {
		expect(
			resolveOverallProgress({ phase: "planning", overallProgress: 0 }),
		).toBe(0);
		expect(resolveOverallProgress({ phase: "planning" })).toBeUndefined();
		expect(resolveOverallProgress(undefined)).toBeUndefined();
	});
});
