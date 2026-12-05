/** @vitest-environment jsdom */
/**
 * A screenshot name typed in the capture bar reaches the main process in the
 * charset it accepts.
 */
import "@testing-library/jest-dom/vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { useBrowserAgentStore } from "../../../stores/browser-agent-store";
import { BrowserTab } from "../BrowserTab";

const capture = vi.fn();

beforeEach(async () => {
	await i18n.changeLanguage("en");
	capture.mockReset();
	useBrowserAgentStore.setState({
		currentUrl: "http://localhost:3000",
		isCapturing: false,
		captureScreenshot: capture,
	});
});

afterEach(cleanup);

function captureAs(typed: string) {
	render(<BrowserTab projectPath="/projects/demo" />);
	fireEvent.click(screen.getByRole("button", { name: i18n.t("browserAgent:browser.captureScreenshot") }));
	fireEvent.change(screen.getByLabelText(i18n.t("browserAgent:browser.screenshotNamePlaceholder")), {
		target: { value: typed },
	});
	fireEvent.keyDown(screen.getByLabelText(i18n.t("browserAgent:browser.screenshotNamePlaceholder")), {
		key: "Enter",
	});
}

describe("BrowserTab capture name", () => {
	it("sends a typed name reduced to letters, digits, '.', '_' and '-'", () => {
		captureAs("  login page / v2 ");
		expect(capture).toHaveBeenCalledWith("/projects/demo", "login_page___v2", "http://localhost:3000");
	});

	it("names the capture itself when nothing usable was typed", () => {
		captureAs(" -- ");
		expect(capture).toHaveBeenCalledWith(
			"/projects/demo",
			expect.stringMatching(/^capture_\d+$/),
			"http://localhost:3000",
		);
	});
});

describe("BrowserTab navigation and states", () => {
	const tr = (key: string) => i18n.t(`browserAgent:${key}`);
	const setCurrentUrl = vi.fn();

	function show(state: Partial<ReturnType<typeof useBrowserAgentStore.getState>> = {}) {
		useBrowserAgentStore.setState({
			currentUrl: "",
			browserStatus: "idle",
			browserScreenshot: null,
			setCurrentUrl,
			...state,
		});
		return render(<BrowserTab projectPath="/projects/demo" />);
	}

	beforeEach(() => {
		setCurrentUrl.mockReset();
	});

	it("opens a typed address, adding https:// when it has no scheme", () => {
		show();
		expect(screen.getByText(tr("browser.idleTitle"))).toBeInTheDocument();
		const url = screen.getByLabelText(tr("browser.urlPlaceholder"));
		const go = screen.getByRole("button", { name: tr("browser.navigate") });
		expect(go).toBeDisabled();
		fireEvent.change(url, { target: { value: "  example.com/docs " } });
		fireEvent.click(go);
		expect(setCurrentUrl).toHaveBeenCalledWith("https://example.com/docs");
		expect(capture).toHaveBeenCalledWith("/projects/demo", "preview", "https://example.com/docs");

		fireEvent.change(url, { target: { value: "http://localhost:5173" } });
		fireEvent.keyDown(url, { key: "Enter" });
		expect(capture).toHaveBeenLastCalledWith("/projects/demo", "preview", "http://localhost:5173");
		fireEvent.change(url, { target: { value: "https://example.com" } });
		fireEvent.keyDown(url, { key: "Tab" });
		fireEvent.keyDown(url, { key: "Enter" });
		expect(capture).toHaveBeenLastCalledWith("/projects/demo", "preview", "https://example.com");
		expect(capture).toHaveBeenCalledTimes(3);

		// Only spaces: nothing to open.
		fireEvent.change(url, { target: { value: "   " } });
		fireEvent.keyDown(url, { key: "Enter" });
		expect(capture).toHaveBeenCalledTimes(3);
	});

	it("keeps refresh, capture and open outside disabled until a page is open", () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		show();
		expect(screen.getByRole("button", { name: tr("browser.refresh") })).toBeDisabled();
		expect(screen.getByRole("button", { name: tr("browser.captureScreenshot") })).toBeDisabled();
		expect(screen.getByRole("button", { name: tr("browser.openExternal") })).toBeDisabled();
		fireEvent.click(screen.getByRole("button", { name: tr("browser.refresh") }));
		fireEvent.click(screen.getByRole("button", { name: tr("browser.openExternal") }));
		expect(capture).not.toHaveBeenCalled();
		expect(open).not.toHaveBeenCalled();
		open.mockRestore();
	});

	it("captures nothing once the browser was reset under the open capture bar", () => {
		show({ currentUrl: "http://localhost:3000", browserStatus: "ready" });
		fireEvent.click(screen.getByRole("button", { name: tr("browser.captureScreenshot") }));
		act(() => useBrowserAgentStore.setState({ currentUrl: "" }));
		fireEvent.click(screen.getAllByRole("button", { name: tr("browser.captureScreenshot") })[1]);
		expect(capture).not.toHaveBeenCalled();
	});

	it("refreshes the page shown, opens it outside, and toggles the capture bar", () => {
		const open = vi.spyOn(window, "open").mockReturnValue(null);
		show({ currentUrl: "http://localhost:3000", browserStatus: "ready", browserScreenshot: "data:image/png;base64,AAAA" });
		expect(screen.getByRole("img", { name: tr("browser.screenshotAlt") })).toHaveAttribute("src", "data:image/png;base64,AAAA");
		expect(screen.getByText(tr("browser.ready"))).toBeInTheDocument();
		expect(screen.getByText("http://localhost:3000", { selector: "span" })).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: tr("browser.refresh") }));
		expect(capture).toHaveBeenCalledWith("/projects/demo", "preview", "http://localhost:3000");
		fireEvent.click(screen.getByRole("button", { name: tr("browser.openExternal") }));
		expect(open).toHaveBeenCalledWith("http://localhost:3000", "_blank");

		const camera = screen.getByRole("button", { name: tr("browser.captureScreenshot") });
		fireEvent.click(camera);
		expect(camera).toHaveAttribute("aria-pressed", "true");
		fireEvent.click(camera);
		expect(screen.queryByLabelText(tr("browser.screenshotNamePlaceholder"))).toBeNull();
		open.mockRestore();
	});

	it("captures from the button, then closes the bar", () => {
		show({ currentUrl: "http://localhost:3000", browserStatus: "ready" });
		fireEvent.click(screen.getByRole("button", { name: tr("browser.captureScreenshot") }));
		const name = screen.getByLabelText(tr("browser.screenshotNamePlaceholder"));
		fireEvent.change(name, { target: { value: "home" } });
		fireEvent.keyDown(name, { key: "a" });
		expect(capture).not.toHaveBeenCalled();
		fireEvent.click(screen.getAllByRole("button", { name: tr("browser.captureScreenshot") })[1]);
		expect(capture).toHaveBeenCalledWith("/projects/demo", "home", "http://localhost:3000");
		expect(screen.queryByLabelText(tr("browser.screenshotNamePlaceholder"))).toBeNull();
	});

	it("names the capture running", () => {
		show({ currentUrl: "http://localhost:3000", browserStatus: "ready", isCapturing: false });
		fireEvent.click(screen.getByRole("button", { name: tr("browser.captureScreenshot") }));
		act(() => useBrowserAgentStore.setState({ isCapturing: true }));
		expect(screen.getByRole("button", { name: tr("browser.capturing") })).toBeDisabled();
	});

	it("says it launches or navigates, over the last screenshot or alone", () => {
		const view = show({ currentUrl: "http://localhost:3000", browserStatus: "launching" });
		expect(screen.getByText(tr("browser.launching"))).toBeInTheDocument();
		act(() => useBrowserAgentStore.setState({ browserStatus: "navigating" }));
		expect(screen.getByText(tr("browser.navigating"))).toBeInTheDocument();
		expect(screen.queryByText(tr("browser.ready"))).toBeNull();
		act(() => useBrowserAgentStore.setState({ browserScreenshot: "data:image/png;base64,AAAA" }));
		expect(screen.getByText(tr("browser.navigating"))).toBeInTheDocument();
		act(() => useBrowserAgentStore.setState({ browserStatus: "launching" }));
		expect(screen.getByText(tr("browser.launching"))).toBeInTheDocument();
		expect(screen.getByRole("img")).toBeInTheDocument();
		view.unmount();
	});

	it("says the capture failed, under the address that failed", async () => {
		await i18n.changeLanguage("fr");
		show({ currentUrl: "http://localhost:3000", browserStatus: "error" });
		expect(screen.getAllByText(tr("errors.screenshotFailed"))).toHaveLength(2);
		expect(screen.getByText(tr("browser.errorHint"))).toBeInTheDocument();
		cleanup();
		// With an older screenshot, the screenshot stays and only the bar says it failed.
		show({ currentUrl: "http://localhost:3000", browserStatus: "error", browserScreenshot: "data:image/png;base64,AAAA" });
		expect(screen.getAllByText(tr("errors.screenshotFailed"))).toHaveLength(1);
	});
});
