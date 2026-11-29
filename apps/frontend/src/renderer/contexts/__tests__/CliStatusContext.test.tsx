/**
 * @vitest-environment jsdom
 *
 * The CLI status badges read one shared check: Copilot (installed, outdated,
 * missing, or gh itself missing, plus who is signed in), Claude Code and
 * Codex; a missing bridge reads as "not found", a refusal or a throw as
 * "error", and each CLI can be checked again on its own.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { CliStatusProvider, useCliStatus } from "../CliStatusContext";

const wrapper = ({ children }: { children: ReactNode }) => <CliStatusProvider>{children}</CliStatusProvider>;
const render = () => renderHook(() => useCliStatus(), { wrapper });

afterEach(() => {
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe("CLI status", () => {
	it("reads every CLI once at start", async () => {
		vi.stubGlobal("electronAPI", {
			checkCopilotCliVersion: vi.fn().mockResolvedValue({ success: true, data: { installed: "1.0", ghVersion: "2.0", isOutdated: true } }),
			checkClaudeCodeVersion: vi.fn().mockResolvedValue({ success: true, data: { installed: "2.1", isOutdated: false } }),
			checkOpenAICodexOAuth: vi.fn().mockResolvedValue({ version: "0.9", latest: "1.0", isOutdated: true }),
			checkCopilotAuth: vi.fn().mockResolvedValue({ success: true, data: { authenticated: true, username: "octo" } }),
		});
		const { result } = render();
		await waitFor(() => expect(result.current.isRefreshing).toBe(false));
		await waitFor(() => expect(result.current.data.codex.status).toBe("outdated"));
		expect(result.current.data.copilot).toMatchObject({ status: "outdated", authStatus: { username: "octo" } });
		expect(result.current.data.claude.status).toBe("installed");
		expect(result.current.data.codex.versionInfo).toEqual({ installed: "0.9", latest: "1.0", isOutdated: true });
		expect(result.current.data.claude.lastChecked).toBeInstanceOf(Date);
	});

	it("tells a missing CLI from a missing gh, and an up-to-date Codex", async () => {
		const copilot = vi.fn().mockResolvedValueOnce({ success: true, data: { installed: "", ghVersion: "" } });
		const codex = vi.fn().mockResolvedValueOnce({ version: "" });
		vi.stubGlobal("electronAPI", {
			checkCopilotCliVersion: copilot,
			checkClaudeCodeVersion: vi
				.fn()
				.mockResolvedValueOnce({ success: true, data: { installed: "" } })
				.mockResolvedValueOnce({ success: true, data: { installed: "2.0", isOutdated: true } }),
			checkOpenAICodexOAuth: codex,
		});
		const { result } = render();
		await waitFor(() => expect(result.current.data.copilot.status).toBe("gh-missing"));
		expect(result.current.data.claude.status).toBe("not-found");
		expect(result.current.data.codex).toMatchObject({ status: "not-found", versionInfo: null });

		copilot.mockResolvedValueOnce({ success: true, data: { installed: "", ghVersion: "2.0" } });
		codex.mockResolvedValueOnce({ version: "1.0", isOutdated: false });
		await act(async () => {
			await result.current.refreshCopilot();
			await result.current.refreshCodex();
		});
		expect(result.current.data.copilot.status).toBe("not-found");
		expect(result.current.data.codex.status).toBe("installed");
		await act(() => result.current.refreshClaude());
		expect(result.current.data.claude.status).toBe("outdated");

		copilot.mockResolvedValueOnce({ success: true, data: { installed: "1.1", ghVersion: "2.0", isOutdated: false } });
		await act(() => result.current.refreshCopilot());
		expect(result.current.data.copilot.status).toBe("installed");
	});

	it("reads a missing bridge as not found", async () => {
		vi.stubGlobal("electronAPI", {});
		const { result } = render();
		await waitFor(() => expect(result.current.data.codex.status).toBe("not-found"));
		expect(result.current.data.copilot.status).toBe("not-found");
		expect(result.current.data.claude.status).toBe("not-found");
		expect(result.current.data.copilot.authStatus).toBeNull();
	});

	it("reads a refusal or a failure as an error, and checks Claude again on demand", async () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		const claude = vi.fn().mockResolvedValueOnce({ success: false }).mockRejectedValueOnce(new Error("spawn"));
		vi.stubGlobal("electronAPI", {
			checkCopilotCliVersion: vi.fn().mockResolvedValueOnce({ success: false }).mockRejectedValueOnce(new Error("x")),
			checkClaudeCodeVersion: claude,
			checkOpenAICodexOAuth: vi.fn().mockRejectedValue(new Error("no codex")),
			checkCopilotAuth: vi.fn().mockResolvedValueOnce({ success: false }).mockRejectedValueOnce(new Error("gh")),
		});
		const { result } = render();
		await waitFor(() => expect(result.current.data.codex.status).toBe("error"));
		expect(result.current.data.copilot.status).toBe("error");
		expect(result.current.data.claude.status).toBe("error");

		await act(() => result.current.refreshClaude());
		expect(result.current.data.claude.status).toBe("error");
		await act(() => result.current.refreshCopilot());
		expect(result.current.data.copilot).toMatchObject({ status: "error", authStatus: null });
	});

	it("must be read inside its provider", () => {
		vi.spyOn(console, "error").mockImplementation(() => undefined);
		expect(() => renderHook(() => useCliStatus())).toThrow("useCliStatus must be used within a CliStatusProvider");
	});
});
