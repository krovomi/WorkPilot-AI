// @vitest-environment node
/**
 * AgentEvents: what the structured phase markers carry for a paused run, how
 * a paused or unknown phase holds against fallback text, and the roadmap
 * runner's progress steps.
 */
import { describe, expect, it } from "vitest";
import { AgentEvents } from "../agent-events";

const events = new AgentEvents();
const marker = (payload: Record<string, unknown>) => `__EXEC_PHASE__:${JSON.stringify(payload)}`;

describe("parseExecutionPhase", () => {
	it("carries the reset time and the profile of a rate-limit pause", () => {
		const line = marker({
			phase: "rate_limit_paused",
			message: "Paused",
			reset_timestamp: 1_764_400_000,
			profile_id: "work",
		});
		expect(events.parseExecutionPhase(line, "coding", false)).toEqual({
			phase: "rate_limit_paused",
			message: "Paused",
			currentSubtask: undefined,
			resetTimestamp: 1_764_400_000,
			profileId: "work",
		});
	});

	it("keeps a paused run paused whatever its text says", () => {
		expect(events.parseExecutionPhase("Starting coder agent", "auth_failure_paused", false)).toBeNull();
	});

	it("ignores fallback text while the current phase is not one it knows", () => {
		expect(events.parseExecutionPhase("Starting coder agent", "legacy" as never, false)).toBeNull();
	});

	it("reads a build that stopped with subtasks pending as still coding", () => {
		expect(events.parseExecutionPhase("BUILD INCOMPLETE: 2 subtasks still pending", "coding", false)).toEqual({
			phase: "coding",
			message: "Build paused - subtasks still pending",
		});
	});
});

describe("parseRoadmapProgress", () => {
	it.each([
		["PROJECT ANALYSIS", "analyzing", 10],
		["Copied existing project_index.json", "analyzing", 15],
		["Running project analyzer", "analyzing", 20],
		["project_index.json already exists", "analyzing", 22],
		["Created project_index.json", "analyzing", 25],
		["PROJECT DISCOVERY", "discovering", 30],
		["Analyzing project structure", "discovering", 35],
		["Running discovery agent", "discovering", 40],
		["Discovery attempt 1/3", "discovering", 45],
		["Wrote roadmap_discovery.json", "discovering", 50],
		["FEATURE GENERATION", "generating", 55],
		["Generating features", "generating", 60],
		["Features attempt 2/3", "generating", 65],
		["Prioritizing features", "generating", 75],
		["Creating roadmap file", "generating", 85],
		["Created valid roadmap", "generating", 90],
		["ROADMAP GENERATED", "complete", 100],
	])("%s → %s at %i %%", (line, phase, progress) => {
		expect(events.parseRoadmapProgress(line, "idle", 0)).toEqual({ phase, progress });
	});

	it("does not count a failed discovery file as progress", () => {
		expect(events.parseRoadmapProgress("roadmap_discovery.json failed to parse", "analyzing", 25)).toEqual({
			phase: "analyzing",
			progress: 25,
		});
		expect(events.parseRoadmapProgress("Error reading roadmap_discovery.json", "analyzing", 25)).toEqual({
			phase: "analyzing",
			progress: 25,
		});
	});

	it("never moves back to an earlier phase or a lower percentage", () => {
		expect(events.parseRoadmapProgress("PROJECT ANALYSIS", "generating", 60)).toEqual({
			phase: "generating",
			progress: 60,
		});
	});

	it("keeps an unknown phase when a line names a known one", () => {
		expect(events.parseRoadmapProgress("PROJECT ANALYSIS", "custom", 0)).toEqual({ phase: "analyzing", progress: 10 });
	});
});
