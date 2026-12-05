/**
 * Visual regression: screenshots become baselines, a baseline is compared or
 * deleted, and each comparison says whether it passed, by how much and how
 * many pixels differ, written in the app's language.
 */
import type { BaselineInfo, ComparisonResult, ScreenshotInfo } from "@shared/types/browser-agent";
import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import { formatAppDate } from "../../../lib/date-format";
import { useBrowserAgentStore } from "../../../stores/browser-agent-store";
import { VisualRegressionTab } from "../VisualRegressionTab";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`browserAgent:regression.${key}`, options);
const setBaseline = vi.fn();
const compareScreenshot = vi.fn();
const deleteBaseline = vi.fn();

const shot = (name: string, extra: Partial<ScreenshotInfo> = {}): ScreenshotInfo => ({
	name,
	path: `/shots/${name}.png`,
	url: "http://localhost:3000",
	timestamp: "2026-11-02T16:30:00Z",
	width: 1280,
	height: 720,
	...extra,
});
const baseline = (name: string): BaselineInfo => ({
	name,
	path: `/baselines/${name}.png`,
	createdAt: "2026-11-02T16:30:00Z",
	width: 1280,
	height: 720,
});
const comparison = (name: string, extra: Partial<ComparisonResult>): ComparisonResult => ({
	name,
	baselinePath: "",
	currentPath: "",
	diffImagePath: null,
	matchPercentage: 99,
	diffPixels: 0,
	passed: true,
	threshold: 5,
	...extra,
});

function setStore(state: Partial<ReturnType<typeof useBrowserAgentStore.getState>>) {
	act(() => {
		useBrowserAgentStore.setState({
			baselines: [],
			comparisons: [],
			screenshots: [],
			isComparing: false,
			isLoading: false,
			setBaseline,
			compareScreenshot,
			deleteBaseline,
			...state,
		});
	});
}

const panel = (name: string) => screen.getAllByText(name)[0].closest(".wp-panel, [class*='rail']") as HTMLElement;

beforeEach(async () => {
	await i18n.changeLanguage("en");
	for (const fn of [setBaseline, compareScreenshot, deleteBaseline]) fn.mockReset();
	setStore({});
});

describe("VisualRegressionTab", () => {
	it("explains how to start without screenshot or baseline", () => {
		render(<VisualRegressionTab projectPath="/repo" />);
		expect(screen.getByText(tr("noBaselinesTitle"))).toBeInTheDocument();
	});

	it("turns a screenshot into a baseline, and compares one that has a baseline", async () => {
		setStore({ screenshots: [shot("login"), shot("home")], baselines: [baseline("home")] });
		render(<VisualRegressionTab projectPath="/repo" />);
		expect(screen.getByText(tr("screenshotsTitle", { count: 2 }))).toBeInTheDocument();
		expect(screen.getByText(tr("baselinesTitle", { count: 1 }))).toBeInTheDocument();
		expect(screen.getByText(tr("sizeAndDate", { width: 1280, height: 720, date: formatAppDate("2026-11-02T16:30:00Z") }))).toBeInTheDocument();

		await act(async () => {
			fireEvent.click(screen.getByRole("button", { name: tr("setBaseline") }));
		});
		expect(setBaseline).toHaveBeenCalledWith("/repo", "login", "/shots/login.png");

		const compares = screen.getAllByRole("button", { name: tr("compare") });
		expect(compares).toHaveLength(2);
		fireEvent.click(compares[0]);
		fireEvent.click(compares[1]);
		expect(compareScreenshot).toHaveBeenNthCalledWith(1, "/repo", "home");
		expect(compareScreenshot).toHaveBeenNthCalledWith(2, "/repo", "home");

		fireEvent.click(screen.getByRole("button", { name: tr("deleteBaseline") }));
		expect(deleteBaseline).toHaveBeenCalledWith("/repo", "home");
	});

	it("shows only the ten latest screenshots", () => {
		setStore({ screenshots: Array.from({ length: 12 }, (_, i) => shot(`s${i}`)) });
		render(<VisualRegressionTab projectPath="/repo" />);
		expect(screen.getAllByRole("button", { name: tr("setBaseline") })).toHaveLength(10);
		expect(screen.queryByText("s10")).toBeNull();
	});

	it("blocks a second comparison, and the baseline buttons while the list loads", () => {
		setStore({ screenshots: [shot("login")], baselines: [baseline("home")], isComparing: true, isLoading: true });
		render(<VisualRegressionTab projectPath="/repo" />);
		expect(screen.getByRole("button", { name: tr("compare") })).toBeDisabled();
		expect(screen.getByRole("button", { name: tr("deleteBaseline") })).toBeDisabled();
		expect(screen.getByRole("button", { name: tr("setBaseline") })).toBeDisabled();
	});

	it("says whether each comparison passed, with its numbers in the app's language", async () => {
		await i18n.changeLanguage("fr");
		setStore({
			baselines: [baseline("home")],
			comparisons: [
				comparison("home", { matchPercentage: 99.5, diffPixels: 0 }),
				comparison("cart", { matchPercentage: 90, diffPixels: 12345, passed: false }),
				comparison("menu", { matchPercentage: 40, diffPixels: 98765, passed: false }),
			],
		});
		render(<VisualRegressionTab projectPath="/repo" />);
		expect(screen.getByText(tr("resultsTitle"))).toBeInTheDocument();
		const cart = panel("cart");
		expect(within(cart).getByText(tr("failed"))).toBeInTheDocument();
		expect(within(cart).getByText(tr("matchValue", { value: 90 }))).toBeInTheDocument();
		const pixels = (12345).toLocaleString("fr");
		// The French group separator is a narrow no-break space, kept as is.
		expect(within(cart).getByText(/12.345/).textContent).toBe(tr("diffSummary", { pixels, threshold: 5 }));
		expect(pixels).not.toBe("12,345");
		expect(within(panel("home")).getByText(tr("passed"))).toBeInTheDocument();
		expect(within(panel("menu")).getByText(tr("matchValue", { value: 40 }))).toBeInTheDocument();
	});
});
