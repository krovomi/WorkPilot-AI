import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MASKED_SECRET } from "../../../../shared/constants";
import { useProviderAuth } from "../useProviderAuth";

const api = globalThis.electronAPI as unknown as Record<string, unknown>;
const getClaudeProfiles = vi.fn();
const authenticateClaudeProfile = vi.fn();
const detectWindsurfToken = vi.fn();
const saveDetectedWindsurfToken = vi.fn();

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(api, {
		getClaudeProfiles,
		authenticateClaudeProfile,
		detectWindsurfToken,
		saveDetectedWindsurfToken,
	});
	getClaudeProfiles.mockResolvedValue({
		success: true,
		data: { activeProfileId: "p1" },
	});
	authenticateClaudeProfile.mockResolvedValue({
		success: true,
		data: { terminalId: "auth-claude-1", configDir: "/cfg" },
	});
});

describe("useProviderAuth — OAuth terminals", () => {
	it("opens the login terminal of the active Claude profile", async () => {
		const { result } = renderHook(() => useProviderAuth());
		let outcome: unknown;
		await act(async () => {
			outcome = await result.current.handleOAuthAuth("anthropic", "Claude");
		});
		expect(outcome).toEqual({ success: true });
		expect(authenticateClaudeProfile).toHaveBeenCalledWith("p1");
		expect(result.current.authTerminal).toEqual({
			terminalId: "auth-claude-1",
			configDir: "/cfg",
			profileName: "Claude",
		});
		expect(result.current.isAuthenticating).toBe(true);
		act(() => result.current.handleAuthTerminalClose());
		expect(result.current.authTerminal).toBeNull();
		expect(result.current.isAuthenticating).toBe(false);
	});

	it.each([
		[{ success: false }, "No Claude profile found. Please restart the application."],
		[{ success: true, data: {} }, "No Claude profile found. Please restart the application."],
	])("refuses without an active Claude profile (%j)", async (profiles, error) => {
		getClaudeProfiles.mockResolvedValue(profiles);
		const { result } = renderHook(() => useProviderAuth());
		let outcome: unknown;
		await act(async () => {
			outcome = await result.current.handleOAuthAuth("claude", "Claude");
		});
		expect(outcome).toEqual({ success: false, error });
		expect(result.current.isAuthenticating).toBe(false);
	});

	it("reports the main process refusal, a default one, and a thrown error", async () => {
		const { result } = renderHook(() => useProviderAuth());
		authenticateClaudeProfile.mockResolvedValueOnce({ success: false, error: "locked" });
		await act(async () => {
			expect(await result.current.handleOAuthAuth("claude", "C")).toEqual({
				success: false,
				error: "locked",
			});
		});
		authenticateClaudeProfile.mockResolvedValueOnce({ success: true });
		await act(async () => {
			expect(await result.current.handleOAuthAuth("claude", "C")).toEqual({
				success: false,
				error: "Failed to prepare authentication",
			});
		});
		authenticateClaudeProfile.mockRejectedValueOnce(new Error("ipc down"));
		await act(async () => {
			expect(await result.current.handleOAuthAuth("claude", "C")).toEqual({
				success: false,
				error: "ipc down",
			});
		});
		authenticateClaudeProfile.mockRejectedValueOnce("odd");
		await act(async () => {
			expect(await result.current.handleOAuthAuth("claude", "C")).toEqual({
				success: false,
				error: "Unknown error",
			});
		});
	});

	it("opens a Codex terminal for OpenAI and a plain one for other providers", async () => {
		const { result } = renderHook(() => useProviderAuth());
		await act(async () => {
			await result.current.handleOAuthAuth("openai", "OpenAI");
		});
		expect(result.current.authTerminal?.terminalId).toMatch(/^auth-codex-/);
		expect(result.current.authTerminal?.configDir).toBe("codex-config-openai");
		await act(async () => {
			expect(await result.current.handleOAuthAuth("windsurf", "Windsurf")).toEqual({
				success: true,
			});
		});
		expect(result.current.authTerminal?.terminalId).toMatch(/^auth-windsurf-/);
		expect(result.current.authTerminal?.configDir).toBe("claude-config-windsurf");
		act(() => result.current.handleAuthTerminalError("boom"));
		expect(result.current.authTerminal).toBeNull();
	});

	it("records a successful login for Claude and Codex only", () => {
		const { result } = renderHook(() => useProviderAuth());
		const save = vi.fn();
		act(() =>
			result.current.handleAuthTerminalSuccess("me@x.io", save, { a: 1 }, "claude"),
		);
		expect(save).toHaveBeenLastCalledWith({ a: 1, globalClaudeOAuthToken: "me@x.io" });
		act(() => result.current.handleAuthTerminalSuccess(undefined, save, {}, "anthropic"));
		expect(save).toHaveBeenLastCalledWith({ globalClaudeOAuthToken: "oauth-authenticated" });
		act(() => result.current.handleAuthTerminalSuccess("dev", save, {}, "openai"));
		expect(save).toHaveBeenLastCalledWith({
			globalOpenAICodexOAuthToken: "dev",
			globalOpenAIAuthMode: "codex-cli",
		});
		act(() => result.current.handleAuthTerminalSuccess(undefined, save, {}, "openai"));
		expect(save).toHaveBeenLastCalledWith(
			expect.objectContaining({ globalOpenAICodexOAuthToken: "codex-authenticated" }),
		);
		save.mockClear();
		act(() => result.current.handleAuthTerminalSuccess("x", save, {}, "windsurf"));
		act(() => result.current.handleAuthTerminalSuccess("x", save, undefined, "claude"));
		act(() => result.current.handleAuthTerminalSuccess("x", undefined, {}, "openai"));
		act(() => result.current.handleAuthTerminalSuccess("x", save, {}, undefined));
		expect(save).not.toHaveBeenCalled();
	});
});

describe("useProviderAuth — Windsurf", () => {
	it("detects the IDE key and keeps only the mask", async () => {
		detectWindsurfToken.mockResolvedValue({
			success: true,
			userName: "Ada",
			planName: "Pro",
			usageInfo: { usedMessages: 1, totalMessages: 2, usedFlowActions: 0, totalFlowActions: 5 },
		});
		const { result } = renderHook(() => useProviderAuth());
		let outcome: unknown;
		await act(async () => {
			outcome = await result.current.handleWindsurfDetect();
		});
		expect(outcome).toEqual({ success: true, message: "Token detected for Ada", userName: "Ada" });
		expect(result.current.windsurfSsoToken).toBe(MASKED_SECRET);
		expect(result.current.windsurfAccountInfo).toEqual(
			expect.objectContaining({ userName: "Ada", planName: "Pro" }),
		);
		expect(result.current.isAuthenticating).toBe(false);
	});

	it("detects a key without account details", async () => {
		detectWindsurfToken.mockResolvedValue({ success: true });
		const { result } = renderHook(() => useProviderAuth());
		await act(async () => {
			expect(await result.current.handleWindsurfDetect()).toEqual({
				success: true,
				message: "Token detected for user",
				userName: undefined,
			});
		});
		expect(result.current.windsurfAccountInfo).toBeNull();
	});

	it("explains a failed detection", async () => {
		const { result } = renderHook(() => useProviderAuth());
		detectWindsurfToken.mockResolvedValueOnce({ success: false, error: "no IDE" });
		await act(async () => {
			expect(await result.current.handleWindsurfDetect()).toEqual({
				success: false,
				message: "no IDE",
			});
		});
		detectWindsurfToken.mockResolvedValueOnce({ success: false });
		await act(async () => {
			expect((await result.current.handleWindsurfDetect()).message).toBe(
				"Failed to detect Windsurf token",
			);
		});
		detectWindsurfToken.mockRejectedValueOnce(new Error("ipc"));
		await act(async () => {
			expect((await result.current.handleWindsurfDetect()).message).toBe(
				"Failed to detect Windsurf token",
			);
		});
	});

	it("saves the detected key through the main process", async () => {
		const { result } = renderHook(() => useProviderAuth());
		const save = vi.fn();
		const activated = vi.fn();
		const open = vi.fn();
		saveDetectedWindsurfToken.mockResolvedValueOnce({ success: true });
		await act(async () => {
			expect(
				await result.current.handleWindsurfSave(save, { a: 1 }, activated, "windsurf", open),
			).toBe(true);
		});
		expect(save).toHaveBeenCalledWith({
			a: 1,
			globalWindsurfApiKey: MASKED_SECRET,
			globalWindsurfApiKeyEnabled: true,
		});
		expect(activated).toHaveBeenCalledWith("windsurf");
		expect(open).toHaveBeenCalledWith(false);

		saveDetectedWindsurfToken.mockResolvedValueOnce({ success: true });
		await act(async () => {
			expect(await result.current.handleWindsurfSave(save, {}, activated)).toBe(true);
		});
		expect(activated).toHaveBeenLastCalledWith("");

		saveDetectedWindsurfToken.mockRejectedValueOnce(new Error("ipc"));
		save.mockClear();
		await act(async () => {
			expect(await result.current.handleWindsurfSave(save, {})).toBe(false);
		});
		expect(save).not.toHaveBeenCalled();
	});

	it("loads the account shown when the dialog opens, silently on failure", async () => {
		const { result } = renderHook(() => useProviderAuth());
		detectWindsurfToken.mockResolvedValueOnce({ success: true, planName: "Free" });
		await act(async () => result.current.loadWindsurfAccountInfo());
		expect(result.current.windsurfAccountInfo?.planName).toBe("Free");

		act(() => result.current.setWindsurfAccountInfo(null));
		detectWindsurfToken.mockResolvedValueOnce({ success: true });
		await act(async () => result.current.loadWindsurfAccountInfo());
		detectWindsurfToken.mockRejectedValueOnce(new Error("ipc"));
		await act(async () => result.current.loadWindsurfAccountInfo());
		expect(result.current.windsurfAccountInfo).toBeNull();

		api.detectWindsurfToken = undefined;
		await act(async () => result.current.loadWindsurfAccountInfo());
		expect(detectWindsurfToken).toHaveBeenCalledTimes(3);
	});
});
