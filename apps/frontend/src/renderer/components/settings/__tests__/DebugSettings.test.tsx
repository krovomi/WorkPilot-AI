import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "../../../../shared/types";
import { EXPERIMENTAL_VIEWS } from "../../sidebar/experimental-views";
import { useSettingsStore } from "../../../stores/settings-store";
import { useViewUsageStore } from "../../../stores/view-usage-store";
import { DebugSettings } from "../DebugSettings";

const api = {
	saveSettings: vi.fn(),
	getDebugInfo: vi.fn(),
	openLogsFolder: vi.fn(),
	copyDebugInfo: vi.fn(),
	notifySentryStateChanged: vi.fn(),
};

const button = (name: RegExp) => screen.getByRole("button", { name });

beforeEach(() => {
	vi.clearAllMocks();
	Object.assign(window.electronAPI, api);
	useSettingsStore.setState({ settings: {} as AppSettings });
	useViewUsageStore.setState({ usage: {}, since: Date.UTC(2026, 10, 1), current: null });
});

describe("DebugSettings — error reporting", () => {
	it("is on by default and saves the change", async () => {
		api.saveSettings.mockResolvedValue({ success: true });
		render(<DebugSettings />);
		const toggle = screen.getByRole("switch");
		expect(toggle).toHaveAttribute("aria-checked", "true");
		await act(async () => fireEvent.click(toggle));
		expect(api.saveSettings).toHaveBeenCalledWith({ sentryEnabled: false });
		expect(useSettingsStore.getState().settings.sentryEnabled).toBe(false);
		expect(api.notifySentryStateChanged).toHaveBeenCalledWith(false);
	});

	it("says when the setting could not be saved", async () => {
		useSettingsStore.setState({ settings: { sentryEnabled: false } as AppSettings });
		api.saveSettings.mockResolvedValueOnce({ success: false });
		render(<DebugSettings />);
		await act(async () => fireEvent.click(screen.getByRole("switch")));
		expect(screen.getByText("Failed to save error reporting setting")).toBeInTheDocument();
		api.saveSettings.mockRejectedValueOnce(new Error("ipc"));
		await act(async () => fireEvent.click(screen.getByRole("switch")));
		expect(screen.getByText("Failed to save error reporting setting")).toBeInTheDocument();
		expect(api.notifySentryStateChanged).not.toHaveBeenCalled();
	});
});

describe("DebugSettings — logs and debug info", () => {
	it("loads and shows the debug info, with its recent errors", async () => {
		api.getDebugInfo.mockResolvedValueOnce({
			systemInfo: { os: "linux", electron: "44" },
			recentErrors: ["boom at a.ts:1"],
			logsPath: "/logs",
			debugReport: "",
		});
		render(<DebugSettings />);
		await act(async () => fireEvent.click(button(/Load Debug Info/)));
		expect(screen.getByText("linux")).toBeInTheDocument();
		expect(screen.getByText("/logs")).toBeInTheDocument();
		expect(screen.getByText("boom at a.ts:1")).toBeInTheDocument();

		api.getDebugInfo.mockResolvedValueOnce({
			systemInfo: {},
			recentErrors: [],
			logsPath: "/logs",
			debugReport: "",
		});
		await act(async () => fireEvent.click(button(/Load Debug Info/)));
		expect(screen.getByText("No recent errors")).toBeInTheDocument();
	});

	it.each([
		[new Error("no access"), "no access"],
		["odd", "Failed to load debug info"],
	])("explains a failed load (%s)", async (failure, message) => {
		api.getDebugInfo.mockRejectedValueOnce(failure);
		render(<DebugSettings />);
		await act(async () => fireEvent.click(button(/Load Debug Info/)));
		expect(screen.getByText(message)).toBeInTheDocument();
	});

	it("opens the logs folder, or says why it could not", async () => {
		render(<DebugSettings />);
		api.openLogsFolder.mockResolvedValueOnce({ success: true });
		await act(async () => fireEvent.click(button(/Open Logs Folder/)));
		expect(api.openLogsFolder).toHaveBeenCalled();

		for (const [outcome, message] of [
			[() => Promise.resolve({ success: false, error: "missing" }), "missing"],
			[() => Promise.resolve({ success: false }), "Failed to open logs folder"],
			[() => Promise.reject(new Error("denied")), "denied"],
		] as const) {
			api.openLogsFolder.mockImplementationOnce(outcome);
			await act(async () => fireEvent.click(button(/Open Logs Folder/)));
			expect(screen.getByText(message)).toBeInTheDocument();
		}
		api.openLogsFolder.mockRejectedValueOnce("odd");
		await act(async () => fireEvent.click(button(/Open Logs Folder/)));
		expect(screen.getByText("Failed to open logs folder")).toBeInTheDocument();
	});

	it("copies the debug info and confirms it for two seconds", async () => {
		vi.useFakeTimers();
		try {
			api.copyDebugInfo.mockResolvedValueOnce({ success: true });
			render(<DebugSettings />);
			await act(async () => fireEvent.click(button(/Copy Debug Info/)));
			expect(button(/Copied!/)).toBeDisabled();
			await act(async () => {
				vi.advanceTimersByTime(2000);
			});
			expect(button(/Copy Debug Info/)).not.toBeDisabled();
		} finally {
			vi.useRealTimers();
		}
	});

	it("says why the debug info could not be copied", async () => {
		render(<DebugSettings />);
		for (const [outcome, message] of [
			[() => Promise.resolve({ success: false, error: "no clipboard" }), "no clipboard"],
			[() => Promise.resolve({ success: false }), "Failed to copy debug info"],
			[() => Promise.reject(new Error("denied")), "denied"],
		] as const) {
			api.copyDebugInfo.mockImplementationOnce(outcome);
			await act(async () => fireEvent.click(button(/Copy Debug Info/)));
			expect(screen.getByText(message)).toBeInTheDocument();
		}
		api.copyDebugInfo.mockRejectedValueOnce("odd");
		await act(async () => fireEvent.click(button(/Copy Debug Info/)));
		await waitFor(() => expect(screen.getByText("Failed to copy debug info")).toBeInTheDocument());
	});
});

describe("DebugSettings — page usage", () => {
	it("lists the visits, the experimental pages never opened, exports and resets", () => {
		useViewUsageStore.setState({
			usage: { kanban: { visits: 3, dwellMs: 180000 }, "team-bot": { visits: 1, dwellMs: 0 } } as never,
		});
		const createObjectURL = vi.fn().mockReturnValue("blob:x");
		const revokeObjectURL = vi.fn();
		Object.assign(URL, { createObjectURL, revokeObjectURL });
		const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => undefined);

		render(<DebugSettings />);
		expect(screen.getByText("3 visits · 3 min")).toBeInTheDocument();
		expect(screen.getByText(/agent-debugger/)).not.toHaveTextContent("team-bot");

		fireEvent.click(button(/Export JSON/));
		expect(createObjectURL).toHaveBeenCalledWith(expect.any(Blob));
		expect(click).toHaveBeenCalled();
		expect(revokeObjectURL).toHaveBeenCalledWith("blob:x");

		fireEvent.click(button(/^Reset$/));
		expect(useViewUsageStore.getState().usage).toEqual({});
		click.mockRestore();
	});

	it("says when every experimental page was opened", () => {
		const usage = Object.fromEntries(
			[...EXPERIMENTAL_VIEWS].map((view) => [view, { visits: 1, dwellMs: 1 }]),
		);
		useViewUsageStore.setState({ usage: usage as never });
		render(<DebugSettings />);
		expect(
			screen.getByText("Every experimental page has been opened at least once."),
		).toBeInTheDocument();
	});
});
