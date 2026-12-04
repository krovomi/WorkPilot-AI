/**
 * My notifications from the server, the rest: the message language, a channel
 * switched off before saving, a generated ntfy topic, and each refusal the
 * server can answer, with or without its reason.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ServerNeedsYouSettings } from "./ServerNeedsYouSettings";

const bridge = {
	getNeedsYou: vi.fn(),
	saveNeedsYouChannel: vi.fn(),
	deleteNeedsYouChannel: vi.fn(),
	testNeedsYouChannel: vi.fn(),
	saveNeedsYouPreferences: vi.fn(),
};
const events = {
	plan_review: true,
	review_ready: true,
	failed: true,
	approval_escalated: true,
	review_feedback_held: true,
};
const overview = (locale = "en") => ({
	success: true,
	data: {
		available: true,
		vault: true,
		locale,
		events,
		channels: {
			ntfy: { configured: true, enabled: false, server: "https://ntfy.example" },
			telegram: { configured: false },
			teams: { configured: false },
		},
	},
});

let api: Record<string, unknown>;
beforeEach(() => {
	for (const fn of Object.values(bridge)) fn.mockReset();
	bridge.getNeedsYou.mockResolvedValue(overview());
	bridge.saveNeedsYouChannel.mockResolvedValue({ success: true });
	bridge.testNeedsYouChannel.mockResolvedValue({ success: true, data: "refused" });
	bridge.saveNeedsYouPreferences.mockResolvedValue({ success: true });
	api = (globalThis as unknown as { electronAPI: Record<string, unknown> }).electronAPI;
	api.serverAuth = bridge;
});
afterEach(() => {
	delete api.serverAuth;
});

const show = async () => {
	render(<ServerNeedsYouSettings />);
	await act(async () => undefined);
};
const alert = () => screen.getByRole("alert");

describe("ServerNeedsYouSettings — more", () => {
	it.each([
		["its reason", { success: false, error: "Signed out" }, "Signed out"],
		["a generic message", { success: true }, "The server could not be reached"],
	])("says the settings could not be read, with %s", async (_, answer, shown) => {
		bridge.getNeedsYou.mockResolvedValue(answer);
		await show();
		expect(alert()).toHaveTextContent(shown);
		expect(screen.queryByRole("button", { name: "Save" })).not.toBeInTheDocument();
	});

	it("writes the messages in the language picked", async () => {
		await show();
		const language = screen.getByLabelText("Language of the messages");
		await act(async () => fireEvent.change(language, { target: { value: "fr" } }));
		expect(bridge.saveNeedsYouPreferences).toHaveBeenLastCalledWith({ events, locale: "fr" });
	});

	it("goes back to English from French", async () => {
		bridge.getNeedsYou.mockResolvedValue(overview("fr"));
		await show();
		const language = screen.getByLabelText("Language of the messages");
		await act(async () => fireEvent.change(language, { target: { value: "en" } }));
		expect(bridge.saveNeedsYouPreferences).toHaveBeenLastCalledWith({ events, locale: "en" });
	});

	it("saves a channel switched back on, with a generated topic", async () => {
		await show();
		const on = screen.getByRole("switch", { name: "ntfy on" });
		expect(on).not.toBeChecked();
		fireEvent.click(on);
		expect(on).toBeChecked();
		fireEvent.click(screen.getByRole("button", { name: "Generate" }));
		const topic = (screen.getByLabelText("Topic") as HTMLInputElement).value;
		expect(topic).toMatch(/^workpilot-[\w-]{24}$/);
		await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "Save" })[0]));
		expect(bridge.saveNeedsYouChannel).toHaveBeenCalledWith("ntfy", {
			enabled: true,
			server: "https://ntfy.example",
			topic,
		});
	});

	it.each([
		["its reason", { success: false, error: "Vault locked" }, "Vault locked"],
		["a generic message", { success: false }, "The server could not be reached"],
	])("says a save was refused, with %s", async (_, answer, shown) => {
		bridge.saveNeedsYouChannel.mockResolvedValue(answer);
		await show();
		await act(async () => fireEvent.click(screen.getAllByRole("button", { name: "Save" })[0]));
		expect(alert()).toHaveTextContent(shown);
	});

	it("shows what the test met, or why it could not run", async () => {
		await show();
		const testButton = screen.getByRole("button", { name: "Send a test" });
		await act(async () => fireEvent.click(testButton));
		expect(screen.getByText("The service refused the message")).toBeInTheDocument();
		bridge.testNeedsYouChannel.mockResolvedValueOnce({ success: false, error: "Rate limited" });
		await act(async () => fireEvent.click(testButton));
		expect(alert()).toHaveTextContent("Rate limited");
		bridge.testNeedsYouChannel.mockResolvedValueOnce({ success: true });
		await act(async () => fireEvent.click(testButton));
		expect(alert()).toHaveTextContent("The server could not be reached");
	});
});
