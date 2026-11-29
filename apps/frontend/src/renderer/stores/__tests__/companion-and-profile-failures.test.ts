/**
 * The live companion and the Claude profile helpers when the main process
 * fails or refuses: what the page holds stays as it was, an action reports
 * that it did not happen, and loading or switching never stays stuck on.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { loadClaudeProfiles, switchTerminalToProfile, useClaudeProfileStore } from "../claude-profile-store";
import {
	acceptTakeover,
	applySuggestion,
	loadCompanionConfig,
	loadCompanionState,
	loadSuggestions,
	loadTakeovers,
	useLiveCompanionStore,
} from "../live-companion-store";

let api: Record<string, ReturnType<typeof vi.fn>>;
let error: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
	api = {
		liveCompanionGetState: vi.fn(),
		liveCompanionGetConfig: vi.fn(),
		liveCompanionGetSuggestions: vi.fn(),
		liveCompanionApplySuggestion: vi.fn(),
		liveCompanionGetTakeovers: vi.fn(),
		liveCompanionAcceptTakeover: vi.fn(),
		getClaudeProfiles: vi.fn(),
		switchClaudeProfile: vi.fn(),
	};
	vi.stubGlobal("window", { electronAPI: api });
	error = vi.spyOn(console, "error").mockImplementation(() => undefined);
});

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("live companion", () => {
	it("keeps its config when the config is read", async () => {
		api.liveCompanionGetConfig.mockResolvedValueOnce({ success: true, data: { watch: true } });
		await loadCompanionConfig();
		expect(useLiveCompanionStore.getState().config).toEqual({ watch: true });
	});

	it("keeps what the page shows when a read fails", async () => {
		const before = useLiveCompanionStore.getState();
		api.liveCompanionGetState.mockRejectedValueOnce(new Error("ipc closed"));
		api.liveCompanionGetConfig.mockRejectedValueOnce(new Error("ipc closed"));
		api.liveCompanionGetSuggestions.mockRejectedValueOnce(new Error("ipc closed"));
		api.liveCompanionGetTakeovers.mockRejectedValueOnce(new Error("ipc closed"));
		await loadCompanionState();
		await loadCompanionConfig();
		await loadSuggestions("/repo");
		await loadTakeovers("/repo");
		const after = useLiveCompanionStore.getState();
		expect([after.config, after.suggestions, after.takeovers]).toEqual([before.config, before.suggestions, before.takeovers]);
		expect(error).toHaveBeenCalledTimes(4);
	});

	it("keeps a suggestion or a proposal the main process did not mark", async () => {
		useLiveCompanionStore.setState({ suggestions: [{ id: "s1" }] as never, takeovers: [{ id: "t1" }] as never });
		api.liveCompanionApplySuggestion.mockResolvedValueOnce({ success: false });
		api.liveCompanionAcceptTakeover.mockResolvedValueOnce({ success: false });
		await expect(applySuggestion("s1")).resolves.toBe(false);
		await expect(acceptTakeover("t1")).resolves.toBe(false);

		api.liveCompanionApplySuggestion.mockRejectedValueOnce(new Error("gone"));
		api.liveCompanionAcceptTakeover.mockRejectedValueOnce(new Error("gone"));
		await expect(applySuggestion("s1")).resolves.toBe(false);
		await expect(acceptTakeover("t1")).resolves.toBe(false);
		expect(useLiveCompanionStore.getState()).toMatchObject({ suggestions: [{ id: "s1" }], takeovers: [{ id: "t1" }] });
	});
});

describe("Claude profiles", () => {
	beforeEach(() => useClaudeProfileStore.setState({ profiles: [], activeProfileId: "a", isLoading: false, isSwitching: false }));

	it("stops loading when the profiles cannot be read", async () => {
		api.getClaudeProfiles.mockRejectedValueOnce(new Error("keyring locked"));
		await loadClaudeProfiles();
		expect(useClaudeProfileStore.getState()).toMatchObject({ profiles: [], isLoading: false });
		expect(error).toHaveBeenCalledWith("[ClaudeProfileStore] Error loading profiles:", expect.any(Error));
	});

	it("keeps the active profile when a switch fails or is refused", async () => {
		api.switchClaudeProfile.mockRejectedValueOnce(new Error("terminal gone"));
		await expect(switchTerminalToProfile("term-1", "b")).resolves.toBe(false);
		api.switchClaudeProfile.mockResolvedValueOnce({ success: false });
		await expect(switchTerminalToProfile("term-1", "b")).resolves.toBe(false);
		expect(useClaudeProfileStore.getState()).toMatchObject({ activeProfileId: "a", isSwitching: false });
	});
});
