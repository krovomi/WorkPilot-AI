/**
 * @vitest-environment jsdom
 */
/**
 * The accessibility page: the WCAG level aimed at, run, cancel or reset a
 * scan in the page's language, then its figures and its findings, searched and
 * filtered by severity or by the rules passed; a fix is ticked only on a local
 * project, which also offers the scan of the running app.
 *
 * The score, the fix bar, the violation card and the running-app scan have
 * their own tests.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { A11yReport, A11yViolation } from "../../../../shared/types/accessibility";
import { useAccessibilityStore } from "../../../stores/accessibility-store";
import { useProjectStore } from "../../../stores/project-store";
import { A11yReportView } from "../A11yReportView";

vi.mock("../../../hooks/useSharedAnalysisReport", () => ({ useSharedAnalysisReport: () => null }));
vi.mock("../../analyses/SharedReportNote", () => ({ SharedReportNote: () => null }));
vi.mock("../A11yDynamicSection", () => ({ A11yDynamicSection: () => <p>running app scan</p> }));
vi.mock("../A11yFixBar", () => ({ A11yFixBar: ({ local }: { local: boolean }) => <p>{`fix bar local=${local}`}</p> }));
vi.mock("../A11yScoreSection", () => ({ A11yScoreSection: () => null }));
vi.mock("../A11yViolationCard", () => ({
	A11yViolationCard: ({ violation, selected, onToggleFix }: { violation: A11yViolation; selected: boolean; onToggleFix?: (id: string) => void }) => (
		<button type="button" data-testid="violation" aria-pressed={selected} disabled={!onToggleFix} onClick={() => onToggleFix?.(violation.fixId ?? "")}>
			{violation.description}
		</button>
	),
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);
const store = { startScan: vi.fn(), cancelScan: vi.fn(), reset: vi.fn(), setTargetLevel: vi.fn(), toggleFix: vi.fn() };

function violation(description: string, extra: Partial<A11yViolation> = {}): A11yViolation {
	return {
		ruleId: "img-alt",
		description,
		severity: "moderate",
		wcagLevel: "A",
		wcagCriteria: "1.1.1",
		file: "src/a.html",
		line: 1,
		element: "<img>",
		suggestion: "",
		...extra,
	} as A11yViolation;
}

function report(extra: Partial<A11yReport> = {}): A11yReport {
	return {
		filesScanned: 7,
		targetLevel: "AA",
		violations: [
			violation("Image without text", { severity: "critical", fixId: "fix-1" }),
			violation("Low contrast", { severity: "serious", ruleId: "color-contrast", file: "src/theme.css", line: 2 }),
			violation("Small target", { ruleId: "target-size", line: 3, fixId: "" }),
		],
		passedRules: ["html-lang", "label"],
		summary: "Three findings",
		...extra,
	};
}

function setStore(state: Partial<ReturnType<typeof useAccessibilityStore.getState>>) {
	act(() => useAccessibilityStore.setState(state));
}

const shown = () => screen.queryAllByTestId("violation").map((el) => el.textContent);

beforeEach(async () => {
	vi.clearAllMocks();
	useAccessibilityStore.setState({ phase: "idle", status: "", report: null, error: null, targetLevel: "AA", selectedFixes: [], ...store });
	useProjectStore.setState({ projects: [{ id: "p1", name: "Shop", path: "/shop", settings: {} } as never] });
	await i18n.changeLanguage("en");
});

describe("running a scan", () => {
	it("aims at a level and scans in the page's language", async () => {
		await i18n.changeLanguage("fr");
		render(<A11yReportView projectPath="/shop" />);
		expect(screen.getByText(tr("accessibility:emptyTitle"))).toBeInTheDocument();
		expect(screen.getByText("running app scan")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("accessibility:wcagLevel", { level: "AAA" }) }));
		expect(store.setTargetLevel).toHaveBeenCalledWith("AAA");
		fireEvent.click(screen.getByRole("button", { name: tr("accessibility:actions.runScan") }));
		expect(store.startScan).toHaveBeenCalledWith("/shop", "fr");
	});

	it("keeps the level while it scans, and cancels", () => {
		useAccessibilityStore.setState({ phase: "scanning", status: "" });
		render(<A11yReportView projectPath="/shop" />);
		expect(screen.getByText(tr("accessibility:actions.scanning"))).toBeInTheDocument();
		fireEvent.click(screen.getByText(tr("accessibility:wcagLevel", { level: "A" })));
		expect(store.setTargetLevel).not.toHaveBeenCalled();
		setStore({ status: "Reading pages" });
		expect(screen.getByText("Reading pages")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("accessibility:actions.cancel") }));
		expect(store.cancelScan).toHaveBeenCalled();
	});

	it("cannot scan without a project, and says why a scan failed", () => {
		useAccessibilityStore.setState({ phase: "error", error: "no markup" });
		render(<A11yReportView />);
		expect(screen.getByText(tr("accessibility:errors.noProject"))).toBeInTheDocument();
		const run = screen.getByRole("button", { name: tr("accessibility:actions.runScan") });
		expect(run).toBeDisabled();
		fireEvent.click(run);
		expect(store.startScan).not.toHaveBeenCalled();
		expect(screen.getByRole("alert")).toHaveTextContent(tr("accessibility:errors.failed", { error: "no markup" }));
	});
});

describe("the report", () => {
	it("totals the findings, ticks a fix and resets", () => {
		useAccessibilityStore.setState({ phase: "complete", report: report(), selectedFixes: ["fix-1"] });
		render(<A11yReportView projectPath="/shop" />);
		expect(screen.getByText(tr("accessibility:targetInfo", { targetLevel: "AA", filesScanned: 7 }))).toBeInTheDocument();
		expect(screen.getByText("Three findings")).toBeInTheDocument();
		expect(screen.getByText("fix bar local=true")).toBeInTheDocument();
		expect(shown()).toEqual(["Image without text", "Low contrast", "Small target"]);
		expect(screen.getByRole("button", { name: "Image without text" })).toHaveAttribute("aria-pressed", "true");
		expect(screen.getByRole("button", { name: "Small target" })).toHaveAttribute("aria-pressed", "false");
		fireEvent.click(screen.getByRole("button", { name: "Image without text" }));
		expect(store.toggleFix).toHaveBeenCalledWith("fix-1");
		fireEvent.click(screen.getByRole("button", { name: tr("accessibility:actions.reset") }));
		expect(store.reset).toHaveBeenCalled();
	});

	it("ticks nothing on a server project and offers no running-app scan", () => {
		useProjectStore.setState({ projects: [{ id: "p1", name: "Shop", path: "/shop", remote: { serverProjectId: "x" }, settings: {} } as never] });
		useAccessibilityStore.setState({ phase: "complete", report: report({ summary: "", violations: [], passedRules: [] }) });
		render(<A11yReportView projectPath="/shop" />);
		expect(screen.queryByText("running app scan")).toBeNull();
		expect(screen.getByText("fix bar local=false")).toBeInTheDocument();
		expect(screen.getByText(tr("accessibility:noMatches"))).toBeInTheDocument();
	});

	it("filters by severity or by the rules passed, and searches both", () => {
		useAccessibilityStore.setState({ phase: "complete", report: report() });
		render(<A11yReportView projectPath="/shop" />);
		const chip = (key: string) => screen.getByRole("button", { name: new RegExp(`^${tr(`accessibility:stats.${key}`)}`) });
		fireEvent.click(chip("critical"));
		expect(shown()).toEqual(["Image without text"]);
		fireEvent.click(chip("serious"));
		expect(shown()).toEqual(["Low contrast"]);
		fireEvent.click(chip("violations"));

		const search = screen.getByLabelText(tr("accessibility:search.placeholder"));
		for (const [query, expected] of [
			["CONTRAST", ["Low contrast"]],
			["target-size", ["Small target"]],
			["theme.css", ["Low contrast"]],
		] as const) {
			fireEvent.change(search, { target: { value: query } });
			expect(shown()).toEqual(expected);
		}

		fireEvent.click(chip("rulesPassed"));
		fireEvent.change(search, { target: { value: "lang" } });
		expect(screen.getByText("html-lang")).toBeInTheDocument();
		expect(screen.queryByText("label")).toBeNull();
		// A search that keeps no passed rule says so, as it does for findings.
		fireEvent.change(search, { target: { value: "nothing" } });
		expect(screen.getByText(tr("accessibility:noMatches"))).toBeInTheDocument();
		fireEvent.change(search, { target: { value: "" } });
		expect(screen.getByText("label")).toBeInTheDocument();
	});
});
