/**
 * @vitest-environment jsdom
 *
 * The team room, continued: settings read back at startup (unknown or
 * mistyped values refused), a join refused by main, the server's rejections
 * and agent activity as notices, the chat toggle and the room listener.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const SETTINGS_KEY = "workpilot.collaboration.settings";

async function freshStore() {
	vi.resetModules();
	return import("../collaboration-store");
}

beforeEach(() => {
	localStorage.clear();
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
	delete (globalThis as { electronAPI?: unknown }).electronAPI;
});

describe("settings read at startup", () => {
	it("keeps the saved values of the right type and drops the others", async () => {
		localStorage.setItem(
			SETTINGS_KEY,
			JSON.stringify({ chatEnabled: false, notifyTaskLocks: "no", conflictStrategy: "last_write_wins" }),
		);
		const { useCollaborationStore, DEFAULT_COLLABORATION_SETTINGS } = await freshStore();
		expect(useCollaborationStore.getState().settings).toEqual({
			...DEFAULT_COLLABORATION_SETTINGS,
			chatEnabled: false,
			conflictStrategy: "last_write_wins",
		});
	});

	it("falls back to manual for an unknown conflict strategy", async () => {
		localStorage.setItem(SETTINGS_KEY, JSON.stringify({ conflictStrategy: "random" }));
		const { useCollaborationStore } = await freshStore();
		expect(useCollaborationStore.getState().settings.conflictStrategy).toBe("manual");
	});

	it("starts from the defaults when the saved settings are not JSON", async () => {
		localStorage.setItem(SETTINGS_KEY, "{not json");
		const { useCollaborationStore, DEFAULT_COLLABORATION_SETTINGS } = await freshStore();
		expect(useCollaborationStore.getState().settings).toEqual(DEFAULT_COLLABORATION_SETTINGS);
	});

	it("keeps the settings for the session when storage refuses them", async () => {
		const { useCollaborationStore } = await freshStore();
		vi.spyOn(localStorage, "setItem").mockImplementation(() => {
			throw new Error("quota");
		});
		useCollaborationStore.getState().updateSettings({ chatEnabled: false });
		expect(useCollaborationStore.getState().settings.chatEnabled).toBe(false);
	});
});

describe("the room", () => {
	function bridge(joinResult: unknown) {
		const api = {
			joinTeamRoom: vi.fn(async () => joinResult),
			leaveTeamRoom: vi.fn(async () => ({ success: true })),
			sendTeamChat: vi.fn(async () => ({ success: true })),
			releaseCardClaim: vi.fn(async () => ({ success: true })),
			onTeamRoomUpdate: vi.fn(),
		};
		(globalThis as unknown as { electronAPI: typeof api }).electronAPI = api;
		return api;
	}

	it("does not join the same room twice", async () => {
		const api = bridge({ success: true });
		const { useCollaborationStore } = await freshStore();
		await useCollaborationStore.getState().join("p1");
		await useCollaborationStore.getState().join("p1");
		expect(api.joinTeamRoom).toHaveBeenCalledOnce();
	});

	it("forgets a room main refused, unless another was joined meanwhile", async () => {
		bridge({ success: false });
		const { useCollaborationStore } = await freshStore();
		await useCollaborationStore.getState().join("p1");
		expect(useCollaborationStore.getState().projectId).toBe("");

		let answer: (v: unknown) => void = () => undefined;
		const api = bridge({ success: true });
		api.joinTeamRoom.mockImplementationOnce(
			() =>
				new Promise((r) => {
					answer = r;
				}),
		);
		const first = useCollaborationStore.getState().join("p2");
		await useCollaborationStore.getState().join("p3");
		answer({ success: false });
		await first;
		expect(useCollaborationStore.getState().projectId).toBe("p3");
		expect(api.leaveTeamRoom).toHaveBeenCalledWith("p2");
	});

	it("turns a rejection and agent activity into notices, taken once", async () => {
		bridge({ success: true });
		const { useCollaborationStore } = await freshStore();
		const store = () => useCollaborationStore.getState();
		await store().join("p1");
		store().applyUpdate({ kind: "rejected", projectId: "p1", reason: "locked" } as never);
		store().applyUpdate({
			kind: "activity",
			projectId: "p1",
			activity: { kind: "agent", text: "QA passed" },
		} as never);
		expect(store().sendError).toBe("locked");
		const notices = store().takeNotices();
		expect(notices.map((n) => n.kind)).toEqual(["rejected", "activity"]);
		expect(notices[1].seq).toBeGreaterThan(notices[0].seq);
		expect(store().takeNotices()).toEqual([]);
	});

	it("keeps at most the last 50 notices", async () => {
		bridge({ success: true });
		const { useCollaborationStore } = await freshStore();
		const store = () => useCollaborationStore.getState();
		await store().join("p1");
		for (let i = 0; i < 55; i++) {
			store().applyUpdate({ kind: "rejected", projectId: "p1", reason: `r${i}` } as never);
		}
		const notices = store().takeNotices();
		expect(notices).toHaveLength(50);
		expect(notices[0]).toMatchObject({ reason: "r5" });
	});

	it("sends nothing outside a room or when the text is blank", async () => {
		const api = bridge({ success: true });
		const { useCollaborationStore } = await freshStore();
		const store = () => useCollaborationStore.getState();
		await expect(store().sendMessage("hi")).resolves.toBe(false);
		await store().join("p1");
		await expect(store().sendMessage("   ")).resolves.toBe(false);
		expect(api.sendTeamChat).not.toHaveBeenCalled();
	});

	it("toggles the chat and clears the unread count when it opens", async () => {
		bridge({ success: true });
		const { useCollaborationStore } = await freshStore();
		const store = () => useCollaborationStore.getState();
		useCollaborationStore.setState({ unreadChatCount: 3 });
		store().toggleChat();
		expect(store()).toMatchObject({ chatOpen: true, unreadChatCount: 0 });
		store().toggleChat();
		expect(store().chatOpen).toBe(false);
	});

	it("follows the room updates main sends, and has nothing to clean without a bridge", async () => {
		const api = bridge({ success: true });
		const off = vi.fn();
		let push: (u: unknown) => void = () => undefined;
		api.onTeamRoomUpdate.mockImplementation((cb: (u: unknown) => void) => {
			push = cb;
			return off;
		});
		const { useCollaborationStore, setupCollaborationListeners } = await freshStore();
		await useCollaborationStore.getState().join("p1");
		const cleanup = setupCollaborationListeners();
		push({ kind: "rejected", projectId: "p1", reason: "full" });
		expect(useCollaborationStore.getState().sendError).toBe("full");
		cleanup();
		expect(off).toHaveBeenCalledOnce();

		delete (globalThis as { electronAPI?: unknown }).electronAPI;
		expect(() => setupCollaborationListeners()()).not.toThrow();
	});
});

describe("avatar colours", () => {
	it("gives a person the same colour every time, from the palette", async () => {
		const { avatarColor } = await freshStore();
		expect(avatarColor("ann")).toBe(avatarColor("ann"));
		expect(avatarColor("ann")).toMatch(/^#[0-9a-f]{6}$/);
		const colours = new Set(["a", "b", "c", "d", "e", "f", "g"].map(avatarColor));
		expect(colours.size).toBeGreaterThan(1);
	});
});
