/**
 * Small renderer stores on their edges: the prompt optimizer reopened on a
 * run it keeps, the rate-limit modal reopened on what is pending, the Team
 * Bot when the main process fails, and the bounty board without its API.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useAuthStore } from "../auth-store";
import { useBountyBoardStore } from "../bounty-board-store";
import { openPromptOptimizerDialog, refineFromResult, usePromptOptimizerStore } from "../prompt-optimizer-store";
import { LEGACY_STORAGE_KEY, useTeamBotStore } from "../team-bot-store";

afterEach(() => vi.unstubAllGlobals());

describe("prompt optimizer", () => {
	const store = () => usePromptOptimizerStore.getState();
	beforeEach(() => store().reset());

	it("refines nothing without a result", () => {
		store().openDialog("draft", "general");
		refineFromResult();
		expect(store().initialPrompt).toBe("draft");
	});

	it("reopens on a running or finished run, and starts fresh otherwise", () => {
		usePromptOptimizerStore.setState({ phase: "optimizing", initialPrompt: "kept", isOpen: false, applyTarget: "x" as never });
		openPromptOptimizerDialog();
		expect(store()).toMatchObject({ isOpen: true, initialPrompt: "kept", applyTarget: null });

		usePromptOptimizerStore.setState({ phase: "complete", isOpen: false });
		openPromptOptimizerDialog();
		expect(store()).toMatchObject({ isOpen: true, phase: "complete" });

		usePromptOptimizerStore.setState({ phase: "error" as never, isOpen: false, initialPrompt: "old" });
		openPromptOptimizerDialog();
		expect(store()).toMatchObject({ isOpen: true, phase: "idle", initialPrompt: "", agentType: "general" });
	});
});

describe("rate-limit modal", () => {
	const store = () => useAuthStore.getState();
	beforeEach(() => store().rateLimit_clearPending());

	it("reopens the modal of what is pending, and nothing without it", () => {
		store().rateLimit_reopenModal();
		expect(store()).toMatchObject({ rateLimit_isModalOpen: false, rateLimit_isSDKModalOpen: false });

		store().rateLimit_showModal({ resetTime: "soon" } as never);
		store().rateLimit_hideModal();
		store().rateLimit_reopenModal();
		expect(store().rateLimit_isModalOpen).toBe(true);

		store().rateLimit_showSDKModal({ source: "task" } as never);
		store().rateLimit_hideSDKModal();
		store().rateLimit_reopenModal();
		expect(store().rateLimit_isSDKModalOpen).toBe(true);
	});
});

describe("Team Bot", () => {
	const api = {
		teamBotGetConfig: vi.fn(),
		teamBotSaveConfig: vi.fn(),
		teamBotSend: vi.fn(),
		teamBotTest: vi.fn(),
	};
	const store = () => useTeamBotStore.getState();

	beforeEach(() => {
		for (const fn of Object.values(api)) fn.mockReset();
		(window as unknown as { electronAPI: typeof api }).electronAPI = api;
		localStorage.clear();
		useTeamBotStore.setState({ config: { kind: "slack", webhook_url: "" } as never, loaded: false, lastError: null, lastResult: null });
	});

	it("ignores an unreadable legacy copy and reads the main process", async () => {
		localStorage.setItem(LEGACY_STORAGE_KEY, "{not json");
		api.teamBotGetConfig.mockResolvedValueOnce({ kind: "teams", webhook_url: "••" });
		await store().load();
		expect(store()).toMatchObject({ loaded: true, config: { kind: "teams" } });
	});

	it("says why the config could not be read, saved or tested", async () => {
		api.teamBotGetConfig.mockRejectedValueOnce(new Error("main gone"));
		await store().load();
		expect(store()).toMatchObject({ loaded: true, lastError: "main gone" });

		api.teamBotSaveConfig.mockRejectedValueOnce(new Error("disk full"));
		store().setConfig({ kind: "teams" } as never);
		await vi.waitFor(() => expect(store()).toMatchObject({ lastResult: "error", lastError: "disk full" }));

		api.teamBotTest.mockRejectedValueOnce(new Error("webhook 404"));
		await store().sendTest();
		expect(store()).toMatchObject({ testing: false, lastResult: "error", lastError: "webhook 404" });
	});

	it("reports a notification that could not be sent", async () => {
		api.teamBotSend.mockRejectedValueOnce(new Error("offline"));
		await expect(store().notify({ text: "hi" } as never)).resolves.toBe(false);
	});
});

describe("bounty board", () => {
	const store = () => useBountyBoardStore.getState();
	beforeEach(() => useBountyBoardStore.setState({ error: null, archives: [], loading: false }));

	it("says the board cannot run without its API, and lists nothing", async () => {
		vi.stubGlobal("electronAPI", {});
		await store().startBounty("/repo", "001");
		expect(store().error).toBe("Bounty Board API unavailable");
		await store().loadArchives("/repo", "001");
		expect(store().archives).toEqual([]);
	});

	it("says why the archives could not be listed", async () => {
		vi.stubGlobal("electronAPI", { listBountyArchives: vi.fn().mockRejectedValue(new Error("no archive dir")) });
		await store().loadArchives("/repo", "001");
		expect(store().error).toBe("Error: no archive dir");
	});
});
