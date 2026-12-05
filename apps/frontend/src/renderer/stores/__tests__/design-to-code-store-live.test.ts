/** @vitest-environment jsdom */
/**
 * Import Design, the parts a run goes through without the page: the person's
 * choices, the live details a step reports, the end of a run, and the window's
 * single progress listener.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const selected = vi.hoisted(() => ({ id: "p1" as string | null }));
vi.mock("../project-store", () => ({
	useProjectStore: { getState: () => ({ selectedProjectId: selected.id }) },
}));

import type { DesignToCodeResult } from "../../../shared/types/design-to-code";
import {
	detectDesignStack,
	runDesignToCodePipeline,
	setupDesignToCodeListeners,
	useDesignToCodeStore,
	writeDesignFilesToProject,
} from "../design-to-code-store";

const api = {
	runDesignToCodePipeline: vi.fn(),
	detectDesignStack: vi.fn(),
	writeDesignFiles: vi.fn(),
	getDesignLoopStats: vi.fn(),
	onDesignToCodeProgress: vi.fn(),
};
const store = () => useDesignToCodeStore.getState();

beforeEach(() => {
	vi.clearAllMocks();
	selected.id = "p1";
	(globalThis as unknown as { electronAPI: typeof api }).electronAPI = api;
	useDesignToCodeStore.setState({ ...useDesignToCodeStore.getInitialState(), notes: {} });
});

afterEach(() => {
	vi.resetModules();
	localStorage.clear();
});

describe("the person's choices", () => {
	it("drops the web styling for a stack that has none", () => {
		store().setStyle("tailwind" as never);
		expect(store()).toMatchObject({ style: "tailwind", stackChosen: true });
		store().setFramework("vue");
		expect(store()).toMatchObject({ framework: "vue", style: "tailwind" });
		store().setFramework("flutter");
		expect(store()).toMatchObject({ framework: "flutter", style: null });
	});

	it("keeps the source, the folders, the switches and the picked zones", () => {
		store().setSourceType("figma" as never);
		store().setDesignSystemPath("src/ui");
		store().setFigmaUrl("https://www.figma.com/file/x");
		store().setGenerateTests(false);
		store().setUseDesignTokens(false);
		store().setCustomInstructions("Use cards");
		store().setRenderLoop(true);
		store().setLoopOptions({ threshold: 0.9, masks: [{ x: 0, y: 0, width: 1, height: 1 }] as never });
		store().selectIteration(2);
		expect(store()).toMatchObject({
			sourceType: "figma",
			designSystemPath: "src/ui",
			figmaUrl: "https://www.figma.com/file/x",
			generateTests: false,
			useDesignTokens: false,
			customInstructions: "Use cards",
			renderLoop: true,
			selectedIteration: 2,
		});
		expect(store().loopOptions.threshold).toBe(0.9);

		// Zones drawn on one design mean nothing on another.
		store().setImageData("data", "preview", "a.png");
		expect(store()).toMatchObject({ imageData: "data", imageName: "a.png" });
		expect(store().loopOptions.masks).toEqual([]);
		store().setLoopOptions({ masks: [{ x: 1 }] as never });
		store().clearImage();
		expect(store()).toMatchObject({ imageData: null, imagePreview: null, imageName: null });
		expect(store().loopOptions.masks).toEqual([]);
	});

	it("keeps a detection without a stack or a folder as it found them", () => {
		useDesignToCodeStore.setState({ framework: "react" });
		store().applyDetection({ stack: null, style: null, evidence: [], designSystemPath: null } as never);
		expect(store()).toMatchObject({ framework: "react", designSystemPath: "" });
		expect(store().detection).not.toBeNull();
	});
});

describe("a run", () => {
	it("records every live detail a step reports", () => {
		store().startPipeline();
		const loop = { stage: "render", iteration: 1 };
		store().applyProgress({
			phase: "code_generation",
			status: "Writing",
			detail: { tokens_skipped: true, files: ["a.tsx"], tests_supported: false, loop } as never,
		});
		expect(store().live).toMatchObject({ tokensSkipped: true, files: ["a.tsx"], testsSupported: false, loop });
		expect(store().status).toBe("Writing");
		store().applyProgress({ phase: "code_generation", status: "", detail: undefined } as never);
		expect(store().live.files).toEqual(["a.tsx"]);

		store().updatePhase("render_loop" as never, "Looping");
		expect(store()).toMatchObject({ phase: "render_loop", status: "Looping" });
		store().setPipelineResult({ success: true, generated_files: [], errors: [] } as unknown as DesignToCodeResult);
		expect(store()).toMatchObject({ phase: "complete", selectedStep: "code", selectedFilePath: null });

		// The run is over: a late step is not followed any more.
		store().applyProgress({ phase: "code_generation", status: "late", detail: {} });
		expect(store().status).toBe("");
	});

	it("puts a failed result on the step that was running, with its errors", () => {
		store().startPipeline();
		store().selectStep("vision" as never);
		store().applyProgress({ phase: "code_generation", status: "", detail: {} });
		store().setPipelineResult({ success: false, errors: ["a", "b"] } as unknown as DesignToCodeResult);
		expect(store()).toMatchObject({
			phase: "error",
			error: "a; b",
			failedStep: "code",
			selectedStep: "vision",
			selectedFilePath: null,
		});
		expect(store().journal.at(-1)?.phase).toBe("error");
	});

	it("blames the first step for an error that comes before any", () => {
		store().setPipelineError("no image");
		expect(store()).toMatchObject({ phase: "error", error: "no image", failedStep: "vision" });
	});

	it("follows the window's progress listener", () => {
		const off = vi.fn();
		let push: ((p: unknown) => void) | undefined;
		api.onDesignToCodeProgress.mockImplementation((cb) => {
			push = cb;
			return off;
		});
		expect(setupDesignToCodeListeners()).toBe(off);
		store().startPipeline();
		push?.({ phase: "spec_generation", status: "Spec", detail: {} });
		expect(store()).toMatchObject({ phase: "spec_generation", status: "Spec" });
	});

	it("shows a refusal that is not an Error as text", async () => {
		selected.id = null;
		useDesignToCodeStore.setState({ imageData: null, figmaUrl: "https://www.figma.com/file/x", style: null });
		api.runDesignToCodePipeline.mockRejectedValue("quota");
		await runDesignToCodePipeline();
		expect(api.runDesignToCodePipeline).toHaveBeenCalledWith(
			expect.objectContaining({ projectId: undefined, style: undefined, imageData: "" }),
		);
		expect(store()).toMatchObject({ phase: "error", error: "quota" });

		useDesignToCodeStore.setState({ renderLoop: true });
		api.runDesignToCodePipeline.mockRejectedValue(new Error("offline"));
		await runDesignToCodePipeline();
		expect(api.runDesignToCodePipeline).toHaveBeenLastCalledWith(
			expect.objectContaining({ renderLoop: true, renderLoopOptions: store().loopOptions }),
		);
		expect(store().error).toBe("offline");
	});
});

describe("the project", () => {
	it("detects nothing without a project or a detection", async () => {
		await detectDesignStack(null);
		expect(api.detectDesignStack).not.toHaveBeenCalled();
		api.detectDesignStack.mockResolvedValueOnce(null);
		await detectDesignStack("p1");
		expect(store().detection).toBeNull();
		const detection = { stack: "vue", style: null, evidence: ["package.json"], designSystemPath: null };
		api.detectDesignStack.mockResolvedValueOnce(detection);
		await detectDesignStack("p1");
		expect(store()).toMatchObject({ detection, framework: "vue" });
	});

	it("writes nothing without a project or a result", async () => {
		await writeDesignFilesToProject();
		selected.id = null;
		useDesignToCodeStore.setState({ result: { generated_files: [], visual_tests: [] } as never });
		await writeDesignFilesToProject();
		expect(api.writeDesignFiles).not.toHaveBeenCalled();
	});

	it("shows a failed write and stops writing", async () => {
		useDesignToCodeStore.setState({ result: { generated_files: [], visual_tests: [] } as never });
		api.writeDesignFiles.mockRejectedValue("disk full");
		await writeDesignFilesToProject();
		expect(store()).toMatchObject({ error: "disk full", writing: false });
		api.writeDesignFiles.mockRejectedValue(new Error("read-only"));
		await writeDesignFilesToProject();
		expect(store().error).toBe("read-only");
		store().setWriteOutcome({ written: [], refused: [] });
		expect(store().writeOutcome).toEqual({ written: [], refused: [] });
		store().selectFile("src/a.tsx");
		expect(store().selectedFilePath).toBe("src/a.tsx");
	});
});

describe("the notes kept on this computer", () => {
	it("ignores a saved value that is not a list of notes", async () => {
		localStorage.setItem("design-import-notes", "5");
		vi.resetModules();
		const fresh = await import("../design-to-code-store");
		expect(fresh.useDesignToCodeStore.getState().notes).toEqual({});
	});

	it("ignores a saved value it cannot read", async () => {
		localStorage.setItem("design-import-notes", "{");
		vi.resetModules();
		const fresh = await import("../design-to-code-store");
		expect(fresh.useDesignToCodeStore.getState().notes).toEqual({});
	});

	it("reads the saved notes", async () => {
		localStorage.setItem("design-import-notes", JSON.stringify({ 2: "Bigger" }));
		vi.resetModules();
		const fresh = await import("../design-to-code-store");
		expect(fresh.useDesignToCodeStore.getState().notes).toEqual({ 2: "Bigger" });
	});
});
