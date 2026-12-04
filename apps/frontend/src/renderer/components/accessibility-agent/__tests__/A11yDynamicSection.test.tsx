/**
 * The running-app scan: the address field starts on the App Emulator's URL
 * unless the person already typed one, the scan runs on the address shown,
 * and the page shows its progress, its failure or its findings.
 */
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { A11yViolation } from "../../../../shared/types/accessibility";
import { useAccessibilityStore } from "../../../stores/accessibility-store";
import { A11yDynamicSection } from "../A11yDynamicSection";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`accessibility:${key}`, options);
const startDynamicScan = vi.fn();
const getAccessibilityAppUrl = vi.fn();

function violation(description: string, element: string): A11yViolation {
	return {
		ruleId: "focus-visible",
		description,
		severity: "serious",
		wcagLevel: "AA",
		wcagCriteria: "2.4.7",
		file: "http://localhost:5173/",
		line: 0,
		element,
		suggestion: "",
	} as A11yViolation;
}

function deferred<T>() {
	let resolve: (value: T) => void = () => undefined;
	let reject: (error: unknown) => void = () => undefined;
	const promise = new Promise<T>((res, rej) => {
		resolve = res;
		reject = rej;
	});
	return { promise, resolve, reject };
}

const urlField = () => screen.getByRole("textbox", { name: tr("dynamic.url") }) as HTMLInputElement;

beforeEach(async () => {
	await i18n.changeLanguage("en");
	startDynamicScan.mockReset();
	getAccessibilityAppUrl.mockReset().mockResolvedValue(null);
	Object.assign(window.electronAPI, { getAccessibilityAppUrl });
	act(() => {
		useAccessibilityStore.setState({ dynamicRunning: false, dynamicReport: null, dynamicError: null, startDynamicScan });
	});
});

afterEach(() => {
	vi.restoreAllMocks();
});

describe("A11yDynamicSection", () => {
	it("starts on the App Emulator's URL and scans the address shown", async () => {
		getAccessibilityAppUrl.mockResolvedValue("http://localhost:5173/");
		render(<A11yDynamicSection />);
		await waitFor(() => expect(urlField().value).toBe("http://localhost:5173/"));
		expect(screen.getByText(tr("dynamic.explain"))).toBeInTheDocument();

		fireEvent.change(urlField(), { target: { value: "http://localhost:3000" } });
		fireEvent.click(screen.getByRole("button", { name: tr("dynamic.run") }));
		expect(startDynamicScan).toHaveBeenCalledWith("http://localhost:3000");
	});

	it("keeps an address typed before the App Emulator answered", async () => {
		const appUrl = deferred<string | null>();
		getAccessibilityAppUrl.mockReturnValue(appUrl.promise);
		render(<A11yDynamicSection />);
		fireEvent.change(urlField(), { target: { value: "http://localhost:8080" } });
		await act(async () => appUrl.resolve("http://localhost:5173/"));
		expect(urlField().value).toBe("http://localhost:8080");
	});

	it("leaves the field empty when no app runs, the lookup fails or the page is gone", async () => {
		const view = render(<A11yDynamicSection />);
		await act(async () => undefined);
		expect(urlField().value).toBe("");
		view.unmount();

		getAccessibilityAppUrl.mockRejectedValue(new Error("emulator stopped"));
		const failed = render(<A11yDynamicSection />);
		await act(async () => undefined);
		expect(urlField().value).toBe("");
		failed.unmount();

		const late = deferred<string | null>();
		getAccessibilityAppUrl.mockReturnValue(late.promise);
		const left = render(<A11yDynamicSection />);
		left.unmount();
		await act(async () => late.resolve("http://localhost:5173/"));
		expect(screen.queryByRole("textbox")).toBeNull();
	});

	it("works without the App Emulator bridge", () => {
		const saved = window.electronAPI.getAccessibilityAppUrl;
		Object.assign(window.electronAPI, { getAccessibilityAppUrl: undefined });
		try {
			render(<A11yDynamicSection />);
			expect(urlField().value).toBe("");
		} finally {
			Object.assign(window.electronAPI, { getAccessibilityAppUrl: saved });
		}
	});

	it("shows the scan running and hides the previous findings meanwhile", () => {
		act(() => {
			useAccessibilityStore.setState({
				dynamicRunning: true,
				dynamicReport: { url: "http://localhost:5173/", focusStops: 4, violations: [] },
			});
		});
		render(<A11yDynamicSection />);
		expect(screen.getByText(tr("dynamic.running"))).toBeInTheDocument();
		expect(screen.getByRole("button", { name: tr("dynamic.run") })).toBeDisabled();
		expect(screen.queryByText(/Tab stops/)).toBeNull();
	});

	it("shows why the scan failed, in the app's language", async () => {
		await i18n.changeLanguage("fr");
		act(() => {
			useAccessibilityStore.setState({ dynamicError: "net::ERR_CONNECTION_REFUSED" });
		});
		render(<A11yDynamicSection />);
		expect(screen.getByRole("alert")).toHaveTextContent(tr("dynamic.failed", { error: "net::ERR_CONNECTION_REFUSED" }));
		expect(tr("dynamic.failed", { error: "x" })).not.toBe(i18n.t("accessibility:dynamic.failed", { error: "x", lng: "en" }));
	});

	it("lists every finding of the report with its summary", () => {
		act(() => {
			useAccessibilityStore.setState({
				dynamicReport: {
					url: "http://localhost:5173/",
					focusStops: 7,
					violations: [violation("No visible focus on the menu", "<nav>"), violation("No visible focus on the footer", "<footer>")],
				},
			});
		});
		render(<A11yDynamicSection />);
		expect(screen.getByText(tr("dynamic.summary", { url: "http://localhost:5173/", stops: 7, count: 2 }))).toBeInTheDocument();
		expect(screen.getByText("<nav>")).toBeInTheDocument();
		expect(screen.getByText("<footer>")).toBeInTheDocument();
	});
});
