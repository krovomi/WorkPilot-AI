/**
 * One row per channel: its switch, the masked webhook URL, and a test message
 * sent through the main process whose verdict fades after three seconds.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectEnvConfig } from "../../../../../shared/types";
import { ChannelNotificationsIntegration } from "../ChannelNotificationsIntegration";

const testNotificationWebhook = vi.fn();
const update = vi.fn();
const base = { claudeAuthStatus: "not_configured" } as ProjectEnvConfig;

const show = (config: Partial<ProjectEnvConfig> | null = {}) =>
	render(
		<ChannelNotificationsIntegration
			projectId="p1"
			envConfig={config && ({ ...base, ...config } as ProjectEnvConfig)}
			updateEnvConfig={update}
		/>,
	);
const sendTest = () => screen.getByRole("button", { name: "Send test message" });

let api: Record<string, unknown>;
beforeEach(() => {
	api = (globalThis as unknown as { electronAPI: Record<string, unknown> }).electronAPI;
	api.testNotificationWebhook = testNotificationWebhook;
	testNotificationWebhook.mockReset();
	update.mockReset();
});
afterEach(() => {
	delete api.testNotificationWebhook;
	vi.useRealTimers();
});

describe("ChannelNotificationsIntegration — channels", () => {
	it("renders nothing until the project's configuration is read", () => {
		const { container } = show(null);
		expect(container).toBeEmptyDOMElement();
	});

	it("lists every channel, off, and turns one on", () => {
		show();
		for (const name of ["Microsoft Teams", "Slack", "Discord", "Google Chat"]) {
			expect(screen.getByRole("switch", { name })).not.toBeChecked();
		}
		expect(screen.queryByRole("button", { name: "Send test message" })).not.toBeInTheDocument();
		fireEvent.click(screen.getByRole("switch", { name: "Google Chat" }));
		expect(update).toHaveBeenCalledWith({ googleChatNotificationsEnabled: true });
	});

	it("edits a masked webhook URL that can be shown", () => {
		show({ slackNotificationsEnabled: true, slackWebhookUrl: "https://hooks.slack.com/services/x" });
		const url = screen.getByLabelText("Webhook URL (Slack)");
		expect(url).toHaveAttribute("type", "password");
		expect(url).toHaveValue("https://hooks.slack.com/services/x");
		fireEvent.click(screen.getByRole("button", { name: "Show the value" }));
		expect(url).toHaveAttribute("type", "text");
		fireEvent.click(screen.getByRole("button", { name: "Hide the value" }));
		expect(url).toHaveAttribute("type", "password");
		fireEvent.change(url, { target: { value: "https://hooks.slack.com/services/y" } });
		expect(update).toHaveBeenCalledWith({ slackWebhookUrl: "https://hooks.slack.com/services/y" });
		expect(screen.getByRole("link", { name: "How to create a webhook" })).toHaveAttribute(
			"href",
			"https://api.slack.com/messaging/webhooks",
		);
	});

	it("cannot test a channel without a URL, and the generic webhook has no guide", () => {
		show({ notifyWebhookEnabled: true });
		expect(screen.getByLabelText("Webhook URL (Generic webhook)")).toHaveValue("");
		expect(sendTest()).toBeDisabled();
		expect(screen.queryByRole("link", { name: "How to create a webhook" })).not.toBeInTheDocument();
	});

	it("sends a test message under the channel's API id, then forgets the verdict", async () => {
		vi.useFakeTimers();
		let answer: (value: { success: boolean }) => void = () => undefined;
		testNotificationWebhook.mockReturnValue(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		show({ googleChatNotificationsEnabled: true, googleChatWebhookUrl: "https://chat.googleapis.com/v1/spaces/a" });
		fireEvent.click(sendTest());
		expect(testNotificationWebhook).toHaveBeenCalledWith(
			"p1",
			"google_chat",
			"https://chat.googleapis.com/v1/spaces/a",
		);
		expect(screen.getByRole("button", { name: "Testing..." })).toBeDisabled();
		await act(async () => answer({ success: true }));
		expect(screen.getByText("Message sent!")).toBeInTheDocument();
		act(() => vi.advanceTimersByTime(3000));
		expect(screen.queryByText("Message sent!")).not.toBeInTheDocument();
		expect(sendTest()).toBeEnabled();
	});

	it("says when the webhook refused or could not be reached", async () => {
		testNotificationWebhook.mockResolvedValueOnce({ success: false });
		testNotificationWebhook.mockRejectedValueOnce(new Error("offline"));
		show({ teamsNotificationsEnabled: true, teamsWebhookUrl: "https://x.webhook.office.com/webhookb2/a" });
		await act(async () => fireEvent.click(sendTest()));
		expect(screen.getByText("Failed to reach webhook")).toBeInTheDocument();
		await act(async () => fireEvent.click(sendTest()));
		expect(testNotificationWebhook).toHaveBeenCalledTimes(2);
		expect(screen.getByText("Failed to reach webhook")).toBeInTheDocument();
	});
});
