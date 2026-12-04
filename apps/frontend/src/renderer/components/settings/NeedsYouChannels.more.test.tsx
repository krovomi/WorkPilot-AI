/**
 * "Notify me elsewhere", field by field: what each one stores and where, a
 * topic kept when ntfy is switched back on, and a test that failed.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "../../../shared/types";
import { NeedsYouChannels } from "./NeedsYouChannels";

const onChange = vi.fn();
const testNeedsYou = vi.fn();
const ntfyOn = { enabled: true, topic: "workpilot-abcdefghijklmnopqrstuvwx", server: "https://ntfy.acme" };
const telegramOn = { enabled: true, chatId: "42", remoteApproval: false };
const show = (settings: Partial<AppSettings> = {}) =>
	render(<NeedsYouChannels settings={settings as AppSettings} onSettingsChange={onChange} />);
const last = () => onChange.mock.lastCall?.[0] as AppSettings;

let api: Record<string, unknown>;
beforeEach(() => {
	onChange.mockReset();
	testNeedsYou.mockReset();
	api = (globalThis as unknown as { electronAPI: Record<string, unknown> }).electronAPI;
	api.testNeedsYou = testNeedsYou;
});
afterEach(() => {
	delete api.testNeedsYou;
});

describe("NeedsYouChannels — fields", () => {
	it("keeps the topic when ntfy is switched off and back on", () => {
		const { unmount } = show({ needsYou: { ntfy: ntfyOn } });
		fireEvent.click(screen.getByRole("switch", { name: "ntfy" }));
		expect(last().needsYou?.ntfy).toEqual({ ...ntfyOn, enabled: false });
		unmount();
		show({ needsYou: { ntfy: { ...ntfyOn, enabled: false } } });
		expect(screen.queryByLabelText("Topic")).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("switch", { name: "ntfy" }));
		expect(last().needsYou?.ntfy).toEqual(ntfyOn);
	});

	it("stores the ntfy topic, server and token where each belongs", () => {
		show({ needsYou: { ntfy: ntfyOn }, globalNtfyAccessToken: "tk" });
		fireEvent.change(screen.getByLabelText("Topic"), { target: { value: "  my-long-topic  " } });
		expect(last().needsYou?.ntfy?.topic).toBe("my-long-topic");
		fireEvent.click(screen.getByRole("button", { name: "Generate" }));
		expect(last().needsYou?.ntfy?.topic).toMatch(/^workpilot-[\w-]{24}$/);
		expect(last().needsYou?.ntfy?.topic).not.toBe(ntfyOn.topic);
		const server = screen.getByLabelText("Server");
		expect(server).toHaveValue("https://ntfy.acme");
		fireEvent.change(server, { target: { value: " " } });
		expect(last().needsYou?.ntfy?.server).toBeUndefined();
		const token = screen.getByLabelText("Access token (optional)");
		expect(token).toHaveValue("tk");
		fireEvent.change(token, { target: { value: "tk2" } });
		expect(last().globalNtfyAccessToken).toBe("tk2");
		expect(last().needsYou?.ntfy).toEqual(ntfyOn);
	});

	it("shows an ntfy server and token never set as empty", () => {
		show({ needsYou: { ntfy: { enabled: true, topic: "t" } } });
		expect(screen.getByLabelText("Server")).toHaveValue("");
		expect(screen.getByLabelText("Access token (optional)")).toHaveValue("");
	});

	it("turns Telegram on and stores its user id and the remote approval", () => {
		const { unmount } = show();
		fireEvent.click(screen.getByRole("switch", { name: "Telegram" }));
		expect(last().needsYou?.telegram).toEqual({ enabled: true, chatId: "", remoteApproval: false });
		unmount();
		show({ needsYou: { telegram: telegramOn } });
		expect(screen.getByLabelText("Bot token")).toHaveValue("");
		fireEvent.change(screen.getByLabelText("Your user id"), { target: { value: " 1234 " } });
		expect(last().needsYou?.telegram?.chatId).toBe("1234");
		fireEvent.click(screen.getByRole("switch", { name: "Approve plans from Telegram" }));
		expect(last().needsYou?.telegram).toEqual({ ...telegramOn, remoteApproval: true });
	});
});

describe("NeedsYouChannels — test", () => {
	it.each([
		["refused", { success: false, error: "boom" }],
		["answered without results", { success: true }],
	])("counts a test that was %s as failed on both channels", async (_, answer) => {
		testNeedsYou.mockResolvedValue(answer);
		show();
		const button = screen.getByRole("button", { name: "Send a test" });
		await act(async () => fireEvent.click(button));
		expect(screen.getByRole("status")).toHaveTextContent("ntfy: failed · Telegram: failed");
		expect(button).toBeEnabled();
	});

	it("locks the button while the test runs", async () => {
		let answer: (value: unknown) => void = () => undefined;
		testNeedsYou.mockReturnValue(new Promise((resolve) => (answer = resolve)));
		show();
		const button = screen.getByRole("button", { name: "Send a test" });
		fireEvent.click(button);
		expect(button).toBeDisabled();
		await act(async () => answer({ success: true, data: { ntfy: "off", telegram: "sent" } }));
		expect(screen.getByRole("status")).toHaveTextContent("ntfy: not configured · Telegram: sent");
	});
});
