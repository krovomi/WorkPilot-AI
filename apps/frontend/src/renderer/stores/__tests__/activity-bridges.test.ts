/**
 * The roadmap and ideation generations badge their menu entry from the phase
 * they keep themselves: running while they generate, then success or error
 * with the error as detail, for the project they belong to.
 */
import { act } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { setupActivityBridges } from "../activity-bridges";
import { selectViewBadge, useActivityStore } from "../activity-store";
import { useIdeationStore } from "../ideation-store";
import { useRoadmapStore } from "../roadmap-store";

const badge = (view: "roadmap" | "ideation") =>
	selectViewBadge(useActivityStore.getState().activities, view, "p1");

let teardown: () => void = () => undefined;

beforeEach(() => {
	useActivityStore.setState({ activities: [], activeView: null, attention: null });
	act(() => {
		useRoadmapStore.setState({ currentProjectId: "p1", generationStatus: { phase: "idle" } } as never);
		useIdeationStore.setState({
			currentProjectId: "p1",
			isGenerating: false,
			generationStatus: { phase: "idle" },
		} as never);
	});
	teardown = setupActivityBridges();
});

afterEach(() => teardown());

describe("roadmap generation", () => {
	it("is running while it generates, then succeeds", () => {
		act(() => useRoadmapStore.setState({ generationStatus: { phase: "analyzing" } } as never));
		expect(badge("roadmap")).toMatchObject({ status: "running" });
		act(() => useRoadmapStore.setState({ generationStatus: { phase: "complete" } } as never));
		expect(badge("roadmap")).toMatchObject({ status: "success" });
	});

	it("ends in error with the error as detail", () => {
		act(() => useRoadmapStore.setState({ generationStatus: { phase: "generating" } } as never));
		act(() =>
			useRoadmapStore.setState({ generationStatus: { phase: "error", error: "quota" } } as never),
		);
		expect(badge("roadmap")).toMatchObject({ status: "error", activity: { detail: "quota" } });
	});
});

describe("ideation generation", () => {
	it("is running while it generates, whatever the status says", () => {
		act(() =>
			useIdeationStore.setState({ isGenerating: true, generationStatus: { phase: "complete" } } as never),
		);
		expect(badge("ideation")).toMatchObject({ status: "running" });
		act(() => useIdeationStore.setState({ isGenerating: false } as never));
		expect(badge("ideation")).toMatchObject({ status: "success" });
	});

	it("ends in error when the generation failed or timed out", () => {
		act(() => useIdeationStore.setState({ isGenerating: true } as never));
		act(() =>
			useIdeationStore.setState({
				isGenerating: false,
				generationStatus: { phase: "error", error: "timeout" },
			} as never),
		);
		expect(badge("ideation")).toMatchObject({ status: "error", activity: { detail: "timeout" } });
	});
});
