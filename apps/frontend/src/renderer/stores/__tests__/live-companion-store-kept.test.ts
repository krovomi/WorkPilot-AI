/**
 * @vitest-environment jsdom
 *
 * The Live Companion keeps what the main process sends only for the project on
 * screen, and a read the main process refuses leaves the lists as they were.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../project-store", () => ({
	useProjectStore: {
		getState: () => ({ getActiveProject: () => ({ path: "/work/shop/" }) }),
	},
}));

import {
	loadCompanionState,
	loadSuggestions,
	loadTakeovers,
	setupLiveCompanionListeners,
	useLiveCompanionStore,
} from "../live-companion-store";

type Push = (value: unknown) => void;
const pushes: Record<string, Push> = {};
const on = (name: string) =>
	vi.fn((push: Push) => {
		pushes[name] = push;
		return () => undefined;
	});
const api = {
	liveCompanionGetState: vi.fn(),
	liveCompanionGetSuggestions: vi.fn(),
	liveCompanionGetTakeovers: vi.fn(),
	onLiveCompanionStateChanged: on("state"),
	onLiveCompanionSuggestion: on("suggestion"),
	onLiveCompanionTakeoverProposal: on("takeover"),
	onLiveCompanionFileChange: on("file"),
};
const store = () => useLiveCompanionStore.getState();
const initial = useLiveCompanionStore.getState();

beforeEach(() => {
	useLiveCompanionStore.setState(initial, true);
	(window as unknown as { electronAPI: typeof api }).electronAPI = api;
});

describe("what the main process pushes", () => {
	it("keeps a takeover of the project on screen and drops one of another project", () => {
		setupLiveCompanionListeners();
		pushes.takeover({ proposal_id: "t1", description: "here", project_dir: "/work/shop" });
		pushes.takeover({ proposal_id: "t2", description: "there", project_dir: "/work/blog" });
		expect(store().takeovers.map((t) => t.proposal_id)).toEqual(["t1"]);
	});
});

describe("a refused read", () => {
	it("leaves the state, the suggestions and the takeovers as they were", async () => {
		useLiveCompanionStore.setState({
			suggestions: [{ id: "s1" }] as never,
			takeovers: [{ proposal_id: "t1" }] as never,
		});
		const before = store();
		api.liveCompanionGetState.mockResolvedValue({ success: false, error: "stopped" });
		api.liveCompanionGetSuggestions.mockResolvedValue({ success: true });
		api.liveCompanionGetTakeovers.mockResolvedValue({ success: false });
		await loadCompanionState();
		await loadSuggestions("/work/shop");
		await loadTakeovers("/work/shop");
		expect(store().companionState).toBe(before.companionState);
		expect(store().suggestions).toBe(before.suggestions);
		expect(store().takeovers).toBe(before.takeovers);
	});
});
