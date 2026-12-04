/**
 * @vitest-environment jsdom
 */
/**
 * The CI/CD pipeline generator page: a project and platforms chosen, a
 * generation run and cancelled, its output streamed, then each platform's
 * pipeline with its line count, where it was saved, and the stack detected.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { PipelineGeneratorResult } from "../../../../main/pipeline-generator-service";
import i18n from "../../../../shared/i18n";
import type { Project } from "../../../../shared/types";
import { usePipelineGeneratorStore } from "../../../stores/pipeline-generator-store";
import { useProjectStore } from "../../../stores/project-store";
import { PipelineGenerator } from "../PipelineGenerator";

vi.mock("../../settings/ProjectSelector", () => ({
	ProjectSelector: ({ onProjectChange }: { onProjectChange: (id: string | null) => void }) => (
		<>
			<button type="button" onClick={() => onProjectChange("p2")}>
				pick p2
			</button>
			<button type="button" onClick={() => onProjectChange(null)}>
				pick none
			</button>
		</>
	),
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`pipelineGenerator:${key}`, options);
const api = { generatePipelines: vi.fn(), cancelPipelineGeneration: vi.fn() };
const setActiveProject = vi.fn();
const writeText = vi.fn(() => Promise.resolve());

const RESULT: PipelineGeneratorResult = {
	status: "ok",
	pipelines: {
		github: "name: CI\non: push\njobs: {}",
		gitlab: "stages:\n  - test",
	} as PipelineGeneratorResult["pipelines"],
	saved_files: { github: ".github/workflows/ci.yml" } as PipelineGeneratorResult["saved_files"],
	stack: { languages: ["C#", "TypeScript"], frameworks: ["ASP.NET Core"], test_runners: [], has_docker: true } as unknown as PipelineGeneratorResult["stack"],
	platforms_generated: ["github", "gitlab"],
};

function setStore(state: Partial<ReturnType<typeof usePipelineGeneratorStore.getState>>) {
	act(() => usePipelineGeneratorStore.setState(state));
}

beforeEach(() => {
	vi.clearAllMocks();
	act(() => {
		void i18n.changeLanguage("en");
	});
	Object.assign(globalThis.electronAPI, api);
	Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });
	useProjectStore.setState({
		projects: [{ id: "p1", name: "Shop", path: "/repo" } as Project],
		activeProjectId: "p1",
		setActiveProject,
	});
	usePipelineGeneratorStore.setState({
		phase: "idle",
		status: "",
		streamingOutput: "",
		result: null,
		error: null,
		selectedPlatforms: ["github", "gitlab"],
		selectedPlatformView: null,
	});
});

describe("setting up a generation", () => {
	it("generates for the active project on the platforms chosen", () => {
		render(<PipelineGenerator />);

		fireEvent.click(screen.getByRole("button", { name: "GitLab CI/CD" }));
		fireEvent.click(screen.getByRole("button", { name: "CircleCI" }));
		expect(usePipelineGeneratorStore.getState().selectedPlatforms).toEqual(["github", "circleci"]);
		expect(screen.getByRole("button", { name: "CircleCI" }).getAttribute("aria-pressed")).toBe("true");

		fireEvent.click(screen.getByRole("button", { name: tr("actions.generate") }));
		expect(api.generatePipelines).toHaveBeenCalledWith(
			expect.objectContaining({ projectDir: "/repo", platforms: ["github", "circleci"] }),
		);
		expect(usePipelineGeneratorStore.getState().phase).toBe("generating");
	});

	it("switches the active project from the selector, ignoring an empty choice", () => {
		render(<PipelineGenerator />);

		fireEvent.click(screen.getByRole("button", { name: "pick p2" }));
		fireEvent.click(screen.getByRole("button", { name: "pick none" }));
		expect(setActiveProject).toHaveBeenCalledTimes(1);
		expect(setActiveProject).toHaveBeenCalledWith("p2");
	});

	it("needs a project and at least one platform", () => {
		useProjectStore.setState({ activeProjectId: null });
		const { rerender } = render(<PipelineGenerator />);
		expect(screen.getByText(tr("errors.noProject"))).toBeTruthy();
		expect(screen.getByRole("button", { name: tr("actions.generate") })).toHaveProperty("disabled", true);

		act(() => useProjectStore.setState({ activeProjectId: "p1" }));
		setStore({ selectedPlatforms: [] });
		rerender(<PipelineGenerator />);
		expect(screen.queryByText(tr("errors.noProject"))).toBeNull();
		expect(screen.getByRole("button", { name: tr("actions.generate") })).toHaveProperty("disabled", true);
		expect(screen.getByText(tr("emptyState.description"))).toBeTruthy();
	});
});

describe("while it generates", () => {
	it("shows its status and output, locks the platforms and can be cancelled", () => {
		setStore({ phase: "generating", status: "Detecting the stack", streamingOutput: "jobs:\n  build:" });
		const { rerender } = render(<PipelineGenerator />);

		expect(screen.getByText("Detecting the stack")).toBeTruthy();
		expect(screen.getByText(/build:/)).toBeTruthy();
		expect(screen.getByText("CircleCI")).toBeTruthy();
		expect(screen.queryByRole("button", { name: "CircleCI" })).toBeNull();

		setStore({ status: "", streamingOutput: "" });
		rerender(<PipelineGenerator />);
		expect(screen.getByText(tr("status.generating"))).toBeTruthy();
		expect(screen.queryByText(tr("emptyState.description"))).toBeNull();

		fireEvent.click(screen.getByRole("button", { name: tr("actions.cancel") }));
		expect(api.cancelPipelineGeneration).toHaveBeenCalled();
		expect(usePipelineGeneratorStore.getState().phase).toBe("idle");
	});

	it("shows a failure instead of the invitation", () => {
		setStore({ phase: "error", error: "No stack detected" });
		render(<PipelineGenerator />);

		expect(screen.getByRole("alert").textContent).toBe("No stack detected");
		expect(screen.queryByText(tr("emptyState.description"))).toBeNull();
	});
});

describe("the pipelines generated", () => {
	it("shows the first platform's pipeline with its line count and where it was saved, and copies it", () => {
		setStore({ phase: "complete", result: RESULT });
		render(<PipelineGenerator />);

		expect(screen.getByText("GitHub Actions", { selector: "h2, h3, .wp-title, [class*='title']" })).toBeTruthy();
		expect(screen.getByText(tr("lineCount", { count: 3 }))).toBeTruthy();
		expect(screen.getByText(/on: push/)).toBeTruthy();
		expect(screen.getByText(".github/workflows/ci.yml").parentElement?.textContent).toContain(tr("savedTo"));
		expect(screen.getByRole("button", { name: tr("actions.regenerate") })).toBeTruthy();

		fireEvent.click(screen.getByRole("button", { name: tr("actions.copy") }));
		expect(writeText).toHaveBeenCalledWith(RESULT.pipelines.github);
	});

	it("switches platform from the tabs, without a saved path when there is none", () => {
		setStore({ phase: "complete", result: RESULT });
		render(<PipelineGenerator />);

		fireEvent.click(screen.getByRole("tab", { name: "GitLab CI/CD" }));
		expect(usePipelineGeneratorStore.getState().selectedPlatformView).toBe("gitlab");
		expect(screen.getByText(/- test/)).toBeTruthy();
		expect(screen.getByText(tr("lineCount", { count: 2 }))).toBeTruthy();
		expect(screen.queryByText(tr("savedTo"), { exact: false })).toBeNull();
	});

	it("shows the first platform when the one picked in an earlier run was not generated", () => {
		setStore({ phase: "complete", result: RESULT, selectedPlatformView: "circleci" });
		render(<PipelineGenerator />);

		expect(screen.getByText(/on: push/)).toBeTruthy();
		expect(screen.getByRole("tab", { name: "GitHub Actions" }).getAttribute("aria-selected")).toBe("true");
	});

	it("shows the stack detected, leaving out what was not found", () => {
		setStore({ phase: "complete", result: RESULT });
		render(<PipelineGenerator />);

		expect(screen.getByText(tr("detectedStack"))).toBeTruthy();
		expect(screen.getByText("C#")).toBeTruthy();
		expect(screen.getByText("ASP.NET Core")).toBeTruthy();
		expect(screen.queryByText(tr("stackInfo.testRunners"))).toBeNull();
		expect(screen.getByText(tr("stackInfo.dockerDetected"))).toBeTruthy();
	});

	it("gives no tabs for a single platform, nor a Docker chip without Docker", () => {
		setStore({
			phase: "complete",
			result: { ...RESULT, platforms_generated: ["github"], stack: { ...RESULT.stack, has_docker: false } },
		});
		render(<PipelineGenerator />);

		expect(screen.queryByRole("tablist")).toBeNull();
		expect(screen.queryByText(tr("stackInfo.dockerDetected"))).toBeNull();
	});

	it("says nothing came out when no platform was generated", () => {
		setStore({ phase: "complete", result: { ...RESULT, platforms_generated: [] } });
		render(<PipelineGenerator />);

		expect(screen.getByText(tr("viewPipeline"), { selector: "h2, h3, .wp-title, [class*='title']" })).toBeTruthy();
		expect(screen.getByText(tr("emptyState.description"))).toBeTruthy();
		expect(screen.queryByRole("button", { name: tr("actions.copy") })).toBeNull();
	});
});
