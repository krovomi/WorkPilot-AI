/**
 * @vitest-environment jsdom
 *
 * The Live Companion's actions as the page calls them: start, stop, config,
 * dismiss and decline, each refused or throwing; a takeover pushed again
 * replaces its earlier copy; with no project shown, every push is kept.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TakeoverProposal } from "../../../shared/types/live-companion";
import { useProjectStore } from "../project-store";
import {
	declineTakeover,
	dismissSuggestion,
	setupLiveCompanionListeners,
	startCompanion,
	stopCompanion,
	updateCompanionConfig,
	useLiveCompanionStore,
} from "../live-companion-store";

const api = {
	liveCompanionStart: vi.fn(),
	liveCompanionStop: vi.fn(),
	liveCompanionUpdateConfig: vi.fn(),
	liveCompanionDismissSuggestion: vi.fn(),
	liveCompanionDeclineTakeover: vi.fn(),
	onLiveCompanionStateChanged: vi.fn(() => () => undefined),
	onLiveCompanionSuggestion: vi.fn(() => () => undefined),
	onLiveCompanionTakeoverProposal: vi.fn((_push: (value: TakeoverProposal) => void) => () => undefined),
	onLiveCompanionFileChange: vi.fn(() => () => undefined),
};
const store = () => useLiveCompanionStore.getState();
const proposal = (id: string, description: string) =>
	({ proposal_id: id, description, project_dir: "/elsewhere" }) as unknown as TakeoverProposal;

beforeEach(() => {
	for (const fn of Object.values(api)) fn.mockReset();
	for (const name of [
		"onLiveCompanionStateChanged",
		"onLiveCompanionSuggestion",
		"onLiveCompanionTakeoverProposal",
		"onLiveCompanionFileChange",
	] as const) {
		api[name].mockImplementation(() => () => undefined);
	}
	(window as unknown as { electronAPI: unknown }).electronAPI = api;
	store().reset();
	vi.spyOn(console, "error").mockImplementation(() => undefined);
});

describe("live companion actions", () => {
	it("starts, keeps the refusal's reason, and keeps what a throw says", async () => {
		api.liveCompanionStart.mockResolvedValueOnce({ success: true });
		expect(await startCompanion("/work/shop")).toBe(true);
		expect(api.liveCompanionStart).toHaveBeenCalledWith("/work/shop");

		api.liveCompanionStart.mockResolvedValueOnce({ success: false, error: "No Python" });
		expect(await startCompanion("/work/shop")).toBe(false);
		expect(store().error).toBe("No Python");
		api.liveCompanionStart.mockResolvedValueOnce({ success: false });
		await startCompanion("/work/shop");
		expect(store().error).toBeNull();

		api.liveCompanionStart.mockRejectedValueOnce(new Error("bridge gone"));
		expect(await startCompanion("/work/shop")).toBe(false);
		expect(store().error).toBe("bridge gone");
		api.liveCompanionStart.mockRejectedValueOnce("plain");
		await startCompanion("/work/shop");
		expect(store().error).toBe("plain");
		expect(store().isLoading).toBe(false);
	});

	it("stops, and says false when stopping throws", async () => {
		api.liveCompanionStop.mockResolvedValueOnce({ success: true });
		expect(await stopCompanion()).toBe(true);
		api.liveCompanionStop.mockRejectedValueOnce(new Error("gone"));
		expect(await stopCompanion()).toBe(false);
	});

	it("keeps the saved config, and nothing on a refusal or a throw", async () => {
		const config = { enabled: true } as never;
		api.liveCompanionUpdateConfig.mockResolvedValueOnce({ success: true, data: config });
		expect(await updateCompanionConfig({ enabled: true } as never)).toBe(true);
		expect(store().config).toBe(config);
		api.liveCompanionUpdateConfig.mockResolvedValueOnce({ success: false });
		expect(await updateCompanionConfig({})).toBe(false);
		api.liveCompanionUpdateConfig.mockRejectedValueOnce(new Error("gone"));
		expect(await updateCompanionConfig({})).toBe(false);
		expect(store().config).toBe(config);
	});

	it("removes a dismissed suggestion only when the companion agrees", async () => {
		useLiveCompanionStore.setState({ suggestions: [{ suggestion_id: "s1" }, { suggestion_id: "s2" }] as never });
		api.liveCompanionDismissSuggestion.mockResolvedValueOnce({ success: false });
		expect(await dismissSuggestion("s1")).toBe(false);
		api.liveCompanionDismissSuggestion.mockRejectedValueOnce(new Error("gone"));
		expect(await dismissSuggestion("s1")).toBe(false);
		expect(store().suggestions).toHaveLength(2);
		api.liveCompanionDismissSuggestion.mockResolvedValueOnce({ success: true });
		expect(await dismissSuggestion("s1")).toBe(true);
		expect(store().suggestions.map((s) => s.suggestion_id)).toEqual(["s2"]);
	});

	it("removes a declined takeover only when the companion agrees", async () => {
		useLiveCompanionStore.setState({ takeovers: [proposal("p1", "A"), proposal("p2", "B")] });
		api.liveCompanionDeclineTakeover.mockResolvedValueOnce({ success: false });
		expect(await declineTakeover("p1")).toBe(false);
		api.liveCompanionDeclineTakeover.mockRejectedValueOnce(new Error("gone"));
		expect(await declineTakeover("p1")).toBe(false);
		expect(store().takeovers).toHaveLength(2);
		api.liveCompanionDeclineTakeover.mockResolvedValueOnce({ success: true });
		expect(await declineTakeover("p1")).toBe(true);
		expect(store().takeovers.map((t) => t.proposal_id)).toEqual(["p2"]);
	});
});

describe("live companion pushes", () => {
	it("keeps every push while no project is shown, a takeover pushed again first and once", () => {
		vi.spyOn(useProjectStore.getState(), "getActiveProject").mockReturnValue(undefined);
		let push: (value: TakeoverProposal) => void = () => undefined;
		api.onLiveCompanionTakeoverProposal.mockImplementation((callback: typeof push) => {
			push = callback;
			return () => undefined;
		});
		const cleanup = setupLiveCompanionListeners();
		push(proposal("p1", "First"));
		push(proposal("p2", "Second"));
		push(proposal("p1", "First, again"));
		expect(store().takeovers.map((t) => t.description)).toEqual(["First, again", "Second"]);
		cleanup();
	});
});
