import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { AppSettings } from "@shared/types";
import { AdvancedSettings } from "../AdvancedSettings";

type Listener = (payload?: unknown) => void;

const listeners: Record<string, Listener> = {};
const unsubscribed: string[] = [];

function on(name: string) {
	return vi.fn((cb: Listener) => {
		listeners[name] = cb;
		return () => unsubscribed.push(name);
	});
}

const api = {
	getDownloadedAppUpdate: vi.fn(),
	checkAppUpdate: vi.fn(),
	downloadAppUpdate: vi.fn(),
	downloadStableUpdate: vi.fn(),
	installAppUpdate: vi.fn(),
	testNeedsYou: vi.fn(),
	onAppUpdateAvailable: on("available"),
	onAppUpdateDownloaded: on("downloaded"),
	onAppUpdateProgress: on("progress"),
	onAppUpdateStableDowngrade: on("stable"),
	onAppUpdateReadOnlyVolume: on("readOnly"),
	onAppUpdateError: on("error"),
};

const settings = {
	autoUpdateAutoBuild: false,
	betaUpdates: true,
	notifications: {
		onTaskComplete: true,
		onTaskFailed: false,
		onReviewNeeded: true,
		sound: false,
	},
} as unknown as AppSettings;

function renderUpdates(change = vi.fn(), extra: Partial<AppSettings> = {}) {
	return render(
		<AdvancedSettings
			settings={{ ...settings, ...extra }}
			onSettingsChange={change}
			section="updates"
			version="1.6.1"
		/>,
	);
}

const update = {
	version: "1.7.0",
	releaseDate: "2026-11-20T10:00:00Z",
	releaseNotes:
		'<p>Fixed <a href="https://example.com/notes">notes</a> and <a href="#local">anchor</a></p>',
};

beforeEach(() => {
	for (const fn of Object.values(api)) {
		if (vi.isMockFunction(fn)) fn.mockClear();
	}
	unsubscribed.length = 0;
	api.getDownloadedAppUpdate.mockResolvedValue({ success: true, data: null });
	api.checkAppUpdate.mockResolvedValue({ success: true, data: null });
	api.downloadAppUpdate.mockResolvedValue({ success: true });
	api.downloadStableUpdate.mockResolvedValue({ success: true });
	Object.assign(window.electronAPI, api);
});

describe("AdvancedSettings — updates", () => {
	it("says the app is up to date when no update is found", async () => {
		renderUpdates();
		expect(screen.getByText("1.6.1")).toBeInTheDocument();
		await waitFor(() =>
			expect(
				screen.getByText("You're running the latest version."),
			).toBeInTheDocument(),
		);
		expect(api.getDownloadedAppUpdate).toHaveBeenCalled();
		expect(screen.queryByText("App Update Ready")).not.toBeInTheDocument();
	});

	it("shows a loading label without a version and keeps checking when the downloaded check fails", async () => {
		api.getDownloadedAppUpdate.mockRejectedValue(new Error("ipc"));
		api.checkAppUpdate.mockRejectedValue(new Error("offline"));
		render(
			<AdvancedSettings
				settings={settings}
				onSettingsChange={vi.fn()}
				section="updates"
				version=""
			/>,
		);
		expect(screen.getByText("Loading...")).toBeInTheDocument();
		await waitFor(() => expect(api.checkAppUpdate).toHaveBeenCalled());
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: /Check for Updates/ }),
			).not.toBeDisabled(),
		);
	});

	it("shows an update found on mount, its sanitized notes, and downloads then installs it", async () => {
		api.getDownloadedAppUpdate.mockResolvedValue({
			success: true,
			data: { version: "1.7.0" },
		});
		api.checkAppUpdate.mockResolvedValue({ success: true, data: update });
		renderUpdates();
		expect(await screen.findByText("App Update Ready")).toBeInTheDocument();
		expect(screen.getByText("1.7.0")).toBeInTheDocument();
		expect(screen.getByText(/Released/)).toBeInTheDocument();
		const external = screen.getByRole("link", { name: "notes" });
		expect(external).toHaveAttribute("target", "_blank");
		expect(external).toHaveAttribute("rel", "noopener noreferrer");
		expect(screen.getByRole("link", { name: "anchor" })).not.toHaveAttribute(
			"target",
		);

		fireEvent.click(screen.getByRole("button", { name: /Download Update/ }));
		await waitFor(() => expect(api.downloadAppUpdate).toHaveBeenCalled());
		expect(screen.getAllByText("Downloading...").length).toBeGreaterThan(0);

		act(() =>
			listeners.progress({
				percent: 42.4,
				transferred: 2 * 1024 * 1024,
				total: 10 * 1024 * 1024,
			}),
		);
		expect(screen.getByText("42%")).toBeInTheDocument();
		expect(screen.getByText(/2\.00\s+MB \/ 10\.00\s+MB/)).toBeInTheDocument();

		act(() => listeners.downloaded({ version: "1.7.0" }));
		expect(
			screen.getByText(
				"Update downloaded! Click Install to restart and apply the update.",
			),
		).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: /Install and Restart/ }));
		expect(api.installAppUpdate).toHaveBeenCalled();
	});

	it("shows the download error the main process returned, or the default one", async () => {
		api.checkAppUpdate.mockResolvedValue({ success: true, data: update });
		renderUpdates();
		await screen.findByText("App Update Ready");

		api.downloadAppUpdate.mockResolvedValueOnce({
			success: false,
			error: "disk full",
		});
		fireEvent.click(screen.getByRole("button", { name: /Download Update/ }));
		expect(await screen.findByRole("alert")).toHaveTextContent("disk full");

		api.downloadAppUpdate.mockResolvedValueOnce({ success: false });
		fireEvent.click(screen.getByRole("button", { name: /Download Update/ }));
		await waitFor(() =>
			expect(screen.getByRole("alert")).not.toHaveTextContent("disk full"),
		);
		const fallback = screen.getByRole("alert").textContent;

		api.downloadAppUpdate.mockRejectedValueOnce(new Error("ipc"));
		fireEvent.click(screen.getByRole("button", { name: /Download Update/ }));
		await waitFor(() =>
			expect(screen.getByRole("button", { name: /Download Update/ })).not.toBeDisabled(),
		);
		expect(screen.getByRole("alert").textContent).toBe(fallback);

		act(() => listeners.error({ message: "install failed" }));
		expect(screen.getByRole("alert")).toHaveTextContent("install failed");

		act(() => listeners.available(update));
		expect(screen.queryByRole("alert")).not.toBeInTheDocument();
	});

	it("checks again on demand and clears a vanished update", async () => {
		renderUpdates();
		await screen.findByText("You're running the latest version.");
		api.checkAppUpdate.mockResolvedValueOnce({ success: true, data: update });
		fireEvent.click(screen.getByRole("button", { name: /Check for Updates/ }));
		expect(await screen.findByText("App Update Ready")).toBeInTheDocument();

		api.checkAppUpdate.mockResolvedValueOnce({ success: false });
		fireEvent.click(screen.getByRole("button", { name: /Check for Updates/ }));
		await waitFor(() =>
			expect(screen.queryByText("App Update Ready")).not.toBeInTheDocument(),
		);

		api.checkAppUpdate.mockRejectedValueOnce(new Error("offline"));
		fireEvent.click(screen.getByRole("button", { name: /Check for Updates/ }));
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: /Check for Updates/ }),
			).not.toBeDisabled(),
		);
	});

	it("blocks the install from a read-only volume", async () => {
		renderUpdates();
		await screen.findByText("You're running the latest version.");
		act(() => listeners.downloaded({ version: "1.7.0" }));
		act(() => listeners.readOnly());
		expect(screen.getByText("Cannot Install from Disk Image")).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: /Install and Restart/ }),
		).toBeDisabled();
	});

	it("names an unknown version when the downloaded event has none", async () => {
		renderUpdates(vi.fn(), { betaUpdates: undefined });
		expect(screen.getAllByRole("switch")[1]).toHaveAttribute(
			"aria-checked",
			"false",
		);
		await screen.findByText("You're running the latest version.");
		act(() => listeners.downloaded(null));
		expect(screen.getByText("Unknown")).toBeInTheDocument();
	});

	it("offers the stable version after beta is turned off and downloads it", async () => {
		const change = vi.fn();
		api.checkAppUpdate.mockResolvedValue({ success: true, data: update });
		renderUpdates(change);
		await screen.findByText("App Update Ready");

		const [autoUpdate, beta] = screen.getAllByRole("switch");
		fireEvent.click(autoUpdate);
		expect(change).toHaveBeenLastCalledWith(
			expect.objectContaining({ autoUpdateAutoBuild: true }),
		);
		fireEvent.click(beta);
		expect(change).toHaveBeenLastCalledWith(
			expect.objectContaining({ betaUpdates: false }),
		);
		expect(screen.queryByText("App Update Ready")).not.toBeInTheDocument();

		act(() =>
			listeners.stable({
				version: "1.6.0",
				releaseDate: "2026-11-01T00:00:00Z",
				releaseNotes: "**stable** notes",
			}),
		);
		expect(screen.getByText("Stable Version Available")).toBeInTheDocument();
		expect(screen.getByText("1.6.0")).toBeInTheDocument();
		expect(screen.getByText("stable")).toBeInTheDocument();

		api.downloadStableUpdate.mockResolvedValueOnce({
			success: false,
			error: "no stable",
		});
		fireEvent.click(
			screen.getByRole("button", { name: /Download Stable Version/ }),
		);
		await waitFor(() => expect(api.downloadStableUpdate).toHaveBeenCalled());
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: /Download Stable Version/ }),
			).not.toBeDisabled(),
		);

		api.downloadStableUpdate.mockResolvedValueOnce({ success: false });
		fireEvent.click(
			screen.getByRole("button", { name: /Download Stable Version/ }),
		);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: /Download Stable Version/ }),
			).not.toBeDisabled(),
		);

		api.downloadStableUpdate.mockRejectedValueOnce(new Error("ipc"));
		fireEvent.click(
			screen.getByRole("button", { name: /Download Stable Version/ }),
		);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: /Download Stable Version/ }),
			).not.toBeDisabled(),
		);

		fireEvent.click(
			screen.getByRole("button", { name: /Download Stable Version/ }),
		);
		await waitFor(() =>
			expect(
				screen.getByRole("button", { name: /Downloading/ }),
			).toBeDisabled(),
		);
		act(() =>
			listeners.progress({
				percent: 10,
				transferred: 1024 * 1024,
				total: 4 * 1024 * 1024,
			}),
		);
		expect(screen.getByText("10%")).toBeInTheDocument();
	});

	it("dismisses the stable offer with either button, and drops it when beta is back on", async () => {
		const change = vi.fn();
		renderUpdates(change, { betaUpdates: false });
		await screen.findByText("You're running the latest version.");
		act(() => listeners.stable({ version: "1.6.0" }));
		fireEvent.click(screen.getAllByRole("button", { name: "Dismiss" })[0]);
		expect(screen.queryByText("Stable Version Available")).not.toBeInTheDocument();

		act(() => listeners.stable({ version: "1.6.0" }));
		const dismissButtons = screen.getAllByRole("button", { name: /Dismiss/ });
		fireEvent.click(dismissButtons[dismissButtons.length - 1]);
		expect(screen.queryByText("Stable Version Available")).not.toBeInTheDocument();

		act(() => listeners.stable({ version: "1.6.0" }));
		fireEvent.click(screen.getAllByRole("switch")[1]);
		expect(change).toHaveBeenLastCalledWith(
			expect.objectContaining({ betaUpdates: true }),
		);
		expect(screen.queryByText("Stable Version Available")).not.toBeInTheDocument();
	});

	it("ignores a check that answers after the section was left", async () => {
		let answer: (value: unknown) => void = () => undefined;
		api.checkAppUpdate.mockReturnValue(
			new Promise((resolve) => {
				answer = resolve;
			}),
		);
		const view = renderUpdates();
		await waitFor(() => expect(api.checkAppUpdate).toHaveBeenCalled());
		view.unmount();
		await act(async () => answer({ success: true, data: update }));
		expect(unsubscribed).toEqual([
			"available",
			"downloaded",
			"progress",
			"stable",
			"readOnly",
			"error",
		]);
	});

	it("ignores a downloaded check that answers after the section was left", async () => {
		let answer: (value: unknown) => void = () => undefined;
		let fail: (reason: unknown) => void = () => undefined;
		api.getDownloadedAppUpdate
			.mockReturnValueOnce(
				new Promise((resolve) => {
					answer = resolve;
				}),
			)
			.mockReturnValueOnce(
				new Promise((_, reject) => {
					fail = reject;
				}),
			);
		renderUpdates().unmount();
		await act(async () => answer({ success: true, data: null }));
		renderUpdates().unmount();
		await act(async () => fail(new Error("late")));
		expect(api.checkAppUpdate).not.toHaveBeenCalled();
	});
});

describe("AdvancedSettings — notifications", () => {
	it("switches each notification and shows the channels", () => {
		const change = vi.fn();
		render(
			<AdvancedSettings
				settings={settings}
				onSettingsChange={change}
				section="notifications"
				version="1.6.1"
			/>,
		);
		expect(api.getDownloadedAppUpdate).not.toHaveBeenCalled();
		const switches = screen.getAllByRole("switch");
		fireEvent.click(switches[1]);
		expect(change).toHaveBeenCalledWith(
			expect.objectContaining({
				notifications: expect.objectContaining({
					onTaskFailed: true,
					onTaskComplete: true,
				}),
			}),
		);
	});
});
