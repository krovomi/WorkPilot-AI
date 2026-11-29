/**
 * Roadmap loading: a generation still running comes back with its saved
 * progress (or a plain "in progress" when none was saved), an old roadmap is
 * migrated and saved once, and the edits refuse to run without a roadmap.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadRoadmap, useRoadmapStore } from "../roadmap-store";

let api: Record<string, ReturnType<typeof vi.fn>>;
const store = () => useRoadmapStore.getState();
const feature = (extra: Record<string, unknown> = {}) => ({
	id: "f1",
	title: "F",
	status: "planned",
	source: { provider: "internal" },
	...extra,
});

beforeEach(() => {
	api = {
		getRoadmapStatus: vi.fn().mockResolvedValue({ success: true, data: { isRunning: false } }),
		loadRoadmapProgress: vi.fn(),
		getRoadmap: vi.fn().mockResolvedValue({ success: false }),
		saveRoadmap: vi.fn().mockResolvedValue({ success: true }),
	};
	vi.stubGlobal("window", { electronAPI: api });
	useRoadmapStore.setState({ roadmap: null, competitorAnalysis: null });
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("a generation still running", () => {
	beforeEach(() => api.getRoadmapStatus.mockResolvedValue({ success: true, data: { isRunning: true } }));

	it("comes back at its saved phase, progress and times", async () => {
		api.loadRoadmapProgress.mockResolvedValue({
			success: true,
			data: {
				phase: "generating",
				progress: 60,
				message: "Writing features",
				startedAt: "2026-11-29T10:00:00Z",
				lastActivityAt: "2026-11-29T10:05:00Z",
			},
		});
		await loadRoadmap("p1");
		expect(store().generationStatus).toMatchObject({ phase: "generating", progress: 60, message: "Writing features" });
		expect(store().generationStatus.startedAt?.toISOString()).toBe("2026-11-29T10:00:00.000Z");
		expect(store().generationStatus.lastActivityAt?.toISOString()).toBe("2026-11-29T10:05:00.000Z");
	});

	it("reads an idle or unreadable save as just started", async () => {
		api.loadRoadmapProgress.mockResolvedValue({
			success: true,
			data: { phase: "idle", progress: 5, message: "", startedAt: "not a date" },
		});
		await loadRoadmap("p1");
		expect(store().generationStatus).toMatchObject({
			phase: "analyzing",
			progress: 5,
			message: "Roadmap generation in progress...",
		});
		expect(store().generationStatus.startedAt).toBeInstanceOf(Date);
		expect(store().generationStatus.lastActivityAt).toBeInstanceOf(Date);
	});

	it("shows a plain progress when nothing was saved", async () => {
		api.loadRoadmapProgress.mockResolvedValue({ success: false });
		await loadRoadmap("p1");
		expect(store().generationStatus).toMatchObject({ phase: "analyzing", progress: 0 });
	});
});

describe("an old roadmap", () => {
	it("is migrated to the current statuses and sources, then saved", async () => {
		api.getRoadmap.mockResolvedValue({
			success: true,
			data: { features: [feature({ status: "idea" }), feature({ id: "f2", source: undefined })] },
		});
		await loadRoadmap("p1");
		expect(store().roadmap?.features.map((f) => [f.status, f.source])).toEqual([
			["under_review", { provider: "internal" }],
			["planned", { provider: "internal" }],
		]);
		expect(api.saveRoadmap).toHaveBeenCalledWith("p1", store().roadmap);
	});

	it("still shows when the migrated copy cannot be saved", async () => {
		const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
		api.saveRoadmap.mockRejectedValue(new Error("read-only"));
		api.getRoadmap.mockResolvedValue({ success: true, data: { features: [feature({ status: "idea" })] } });
		await loadRoadmap("p1");
		await vi.waitFor(() => expect(error).toHaveBeenCalledWith("[Roadmap] Failed to save migrated roadmap:", expect.any(Error)));
		expect(store().roadmap?.features[0].status).toBe("under_review");
	});

	it("is left as is, and not saved, when it is current", async () => {
		const data = { features: [feature()] };
		api.getRoadmap.mockResolvedValue({ success: true, data });
		await loadRoadmap("p1");
		expect(store().roadmap).toBe(data);
		expect(api.saveRoadmap).not.toHaveBeenCalled();
	});
});

describe("edits without a roadmap", () => {
	it("change nothing", () => {
		store().updateFeatureStatus("f1", "done" as never);
		store().updateFeatureLinkedSpec("f1", "001");
		store().deleteFeature("f1");
		expect(store().roadmap).toBeNull();
	});
});
