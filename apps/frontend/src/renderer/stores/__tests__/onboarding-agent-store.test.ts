/**
 * @vitest-environment jsdom
 *
 * Onboarding page: a scan that resets the tour, a tour made again when the
 * project changed shape, a narrated story, the "skip the tour" choice kept on
 * this computer, and the runner events.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Handler = (value: unknown) => void;
const handlers: Record<string, Handler> = {};
const unsubscribed: string[] = [];
const names = ["onOnboardingAgentEvent", "onOnboardingAgentResult", "onOnboardingAgentError"];
let api: Record<string, ReturnType<typeof vi.fn>>;

async function load() {
	vi.resetModules();
	return import("../onboarding-agent-store");
}

beforeEach(() => {
	api = {
		runOnboardingAgentScan: vi.fn(),
		getOnboardingTourStatus: vi.fn(),
		narrateOnboardingStory: vi.fn(),
		cancelOnboardingAgentScan: vi.fn().mockResolvedValue(undefined),
	};
	for (const name of names) {
		api[name] = vi.fn((cb: Handler) => {
			handlers[name] = cb;
			return () => unsubscribed.push(name);
		});
	}
	unsubscribed.length = 0;
	(globalThis as unknown as { electronAPI: unknown }).electronAPI = api;
	localStorage.clear();
});

afterEach(() => {
	vi.restoreAllMocks();
	delete (globalThis as { electronAPI?: unknown }).electronAPI;
});

describe("scan", () => {
	it("asks for a project first", async () => {
		const { useOnboardingAgentStore } = await load();
		await useOnboardingAgentStore.getState().startScan("");
		expect(useOnboardingAgentStore.getState()).toMatchObject({
			phase: "error",
			error: null,
			errorKey: "errors.noProject",
		});
	});

	it("starts the tour over and keeps the package and what changed", async () => {
		const { useOnboardingAgentStore } = await load();
		const store = () => useOnboardingAgentStore.getState();
		store().setActiveTab("quiz");
		store().answerQuiz(0, 2);
		store().toggleTourStepDone(1);
		api.runOnboardingAgentScan.mockResolvedValue({
			guide: { title: "G" },
			package: { tour: [] },
			freshness: { stale: false, changed: { added: ["api/"], removed: [] } },
		});
		const run = store().startScan("/repo");
		expect(store()).toMatchObject({ phase: "scanning", activeTab: "overview", quizAnswers: {}, completedTourSteps: [] });
		await run;
		expect(store()).toMatchObject({
			phase: "complete",
			guide: { title: "G" },
			pkg: { tour: [] },
			regenerated: { added: ["api/"], removed: [] },
		});
	});

	it("keeps an answer without package or freshness, and shows a failure", async () => {
		const { useOnboardingAgentStore } = await load();
		const store = () => useOnboardingAgentStore.getState();
		api.runOnboardingAgentScan.mockResolvedValueOnce({ guide: { title: "G" } });
		await store().startScan("/repo");
		expect(store()).toMatchObject({ pkg: null, freshness: null, regenerated: null });
		api.runOnboardingAgentScan.mockRejectedValueOnce(new Error("no files"));
		await store().startScan("/repo");
		expect(store()).toMatchObject({ phase: "error", error: "no files" });
		api.runOnboardingAgentScan.mockRejectedValueOnce("refused");
		await store().startScan("/repo");
		expect(store().error).toBe("refused");
	});

	it("goes back to idle on cancel", async () => {
		const { useOnboardingAgentStore } = await load();
		useOnboardingAgentStore.setState({ phase: "scanning", status: "x" });
		await useOnboardingAgentStore.getState().cancelScan();
		expect(api.cancelOnboardingAgentScan).toHaveBeenCalledOnce();
		expect(useOnboardingAgentStore.getState()).toMatchObject({ phase: "idle", status: "" });
	});
});

describe("freshness", () => {
	it("does nothing without a project or during a scan", async () => {
		const { useOnboardingAgentStore } = await load();
		await useOnboardingAgentStore.getState().checkFreshness("");
		useOnboardingAgentStore.setState({ phase: "scanning" });
		await useOnboardingAgentStore.getState().checkFreshness("/repo");
		expect(api.getOnboardingTourStatus).not.toHaveBeenCalled();
	});

	it("makes the tour again when stale, or when a known tour has no package here", async () => {
		const { useOnboardingAgentStore } = await load();
		const store = () => useOnboardingAgentStore.getState();
		api.runOnboardingAgentScan.mockResolvedValue({ guide: {}, package: { tour: [] } });
		api.getOnboardingTourStatus.mockResolvedValueOnce({ stale: true, known: true });
		await store().checkFreshness("/repo");
		expect(api.runOnboardingAgentScan).toHaveBeenCalledOnce();

		api.getOnboardingTourStatus.mockResolvedValueOnce({ stale: false, known: true });
		await store().checkFreshness("/repo");
		expect(api.runOnboardingAgentScan).toHaveBeenCalledOnce();

		useOnboardingAgentStore.setState({ pkg: null });
		api.getOnboardingTourStatus.mockResolvedValueOnce({ stale: false, known: true });
		await store().checkFreshness("/repo");
		expect(api.runOnboardingAgentScan).toHaveBeenCalledTimes(2);

		api.getOnboardingTourStatus.mockResolvedValueOnce({ stale: false, known: false });
		useOnboardingAgentStore.setState({ pkg: null });
		await store().checkFreshness("/repo");
		expect(api.runOnboardingAgentScan).toHaveBeenCalledTimes(2);
		expect(store().freshness).toEqual({ stale: false, known: false });
	});

	it("does not start a second scan when one began while it asked", async () => {
		const { useOnboardingAgentStore } = await load();
		api.getOnboardingTourStatus.mockImplementationOnce(async () => {
			useOnboardingAgentStore.setState({ phase: "scanning" });
			return { stale: true, known: true };
		});
		await useOnboardingAgentStore.getState().checkFreshness("/repo");
		expect(api.runOnboardingAgentScan).not.toHaveBeenCalled();
	});

	it("leaves the page as it is when the status cannot be read", async () => {
		const { useOnboardingAgentStore } = await load();
		api.getOnboardingTourStatus.mockRejectedValueOnce(new Error("gone"));
		await useOnboardingAgentStore.getState().checkFreshness("/repo");
		expect(useOnboardingAgentStore.getState().freshness).toBeNull();
	});
});

describe("narration", () => {
	it("narrates once at a time, in the asked language", async () => {
		const { useOnboardingAgentStore } = await load();
		const store = () => useOnboardingAgentStore.getState();
		await store().narrate("", "fr");
		useOnboardingAgentStore.setState({ narrating: true });
		await store().narrate("/repo", "fr");
		expect(api.narrateOnboardingStory).not.toHaveBeenCalled();

		useOnboardingAgentStore.setState({ narrating: false });
		api.narrateOnboardingStory.mockResolvedValueOnce({ chapters: [] });
		await store().narrate("/repo", "fr");
		expect(api.narrateOnboardingStory).toHaveBeenCalledWith({ projectPath: "/repo", language: "fr" });
		expect(store()).toMatchObject({ narration: { chapters: [] }, narrating: false });
	});

	it("says why the story could not be told", async () => {
		const { useOnboardingAgentStore } = await load();
		const store = () => useOnboardingAgentStore.getState();
		api.narrateOnboardingStory.mockRejectedValueOnce(new Error("no model"));
		await store().narrate("/repo", "en");
		expect(store()).toMatchObject({ narrating: false, narrateError: "no model" });
		api.narrateOnboardingStory.mockRejectedValueOnce("offline");
		await store().narrate("/repo", "en");
		expect(store().narrateError).toBe("offline");
	});
});

describe("the tour", () => {
	it("remembers on this computer that the tour is skipped", async () => {
		localStorage.setItem("workpilot.onboarding.skipTour", "1");
		const { useOnboardingAgentStore } = await load();
		expect(useOnboardingAgentStore.getState().skipTour).toBe(true);
	});

	it("starts without skipping when storage cannot be read", async () => {
		vi.spyOn(localStorage, "getItem").mockImplementation(() => {
			throw new Error("blocked");
		});
		const { useOnboardingAgentStore } = await load();
		expect(useOnboardingAgentStore.getState().skipTour).toBe(false);
	});

	it("leaves the tour and quiz tabs when the tour is skipped", async () => {
		const { useOnboardingAgentStore } = await load();
		const store = () => useOnboardingAgentStore.getState();
		store().setActiveTab("tour");
		store().setSkipTour(true);
		expect(store()).toMatchObject({ skipTour: true, activeTab: "architecture" });
		expect(localStorage.getItem("workpilot.onboarding.skipTour")).toBe("1");
		store().setActiveTab("glossary");
		store().setSkipTour(true);
		expect(store().activeTab).toBe("glossary");
		store().setSkipTour(false);
		expect(localStorage.getItem("workpilot.onboarding.skipTour")).toBe("0");

		vi.spyOn(localStorage, "setItem").mockImplementation(() => {
			throw new Error("quota");
		});
		store().setSkipTour(true);
		expect(store().skipTour).toBe(true);
	});

	it("moves through steps, marks them done and answers the quiz", async () => {
		const { useOnboardingAgentStore } = await load();
		const store = () => useOnboardingAgentStore.getState();
		store().setCurrentTourStep(3);
		store().setRole("backend" as never);
		expect(store()).toMatchObject({ role: "backend", currentTourStep: 0 });
		store().toggleTourStepDone(1);
		store().toggleTourStepDone(2);
		store().toggleTourStepDone(1);
		expect(store().completedTourSteps).toEqual([2]);
		store().answerQuiz(0, 1);
		store().answerQuiz(1, 3);
		expect(store().quizAnswers).toEqual({ 0: 1, 1: 3 });
		store().resetQuiz();
		expect(store().quizAnswers).toEqual({});
		store().reset();
		expect(store()).toMatchObject({ phase: "idle", completedTourSteps: [] });
	});
});

describe("runner events", () => {
	it("follows the runner and unsubscribes", async () => {
		const { useOnboardingAgentStore, setupOnboardingAgentListeners } = await load();
		const store = () => useOnboardingAgentStore.getState();
		const off = setupOnboardingAgentListeners();
		handlers.onOnboardingAgentEvent({ data: { status: "Reading", statusI18n: { key: "k" } } });
		expect(store()).toMatchObject({ status: "Reading", statusI18n: { key: "k" } });
		handlers.onOnboardingAgentEvent({ data: { status: "Writing" } });
		expect(store()).toMatchObject({ status: "Writing", statusI18n: null });
		handlers.onOnboardingAgentEvent({ data: {} });
		handlers.onOnboardingAgentEvent(null);
		expect(store().status).toBe("Writing");
		handlers.onOnboardingAgentResult({ guide: { title: "G" } });
		expect(store()).toMatchObject({ phase: "complete", pkg: null });
		handlers.onOnboardingAgentResult({ guide: { title: "G" }, package: { tour: [1] } });
		expect(store().pkg).toEqual({ tour: [1] });
		handlers.onOnboardingAgentError("crashed");
		expect(store()).toMatchObject({ phase: "error", error: "crashed", errorKey: null });
		off();
		expect(unsubscribed.sort()).toEqual([...names].sort());
	});
});
