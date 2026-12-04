/**
 * @vitest-environment jsdom
 */
/**
 * The Regression Guardian page: a scan of the project's saved incidents, run,
 * cancelled and reset, then each incident with its severity, its generated
 * test (or the duplicate it would repeat) and the counts at the top.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { Incident, RegressionGuardianResult } from "../../../../shared/types/regression-guardian";
import { useRegressionGuardianStore } from "../../../stores/regression-guardian-store";
import { RegressionGuardianDashboard } from "../RegressionGuardianDashboard";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`regressionGuardian:${key}`, options);
const actions = { startScan: vi.fn(), cancelScan: vi.fn(), reset: vi.fn() };

function incident(id: string, extra: Partial<Incident> = {}): Incident {
	return {
		id,
		source: "sentry",
		title: `Crash ${id}`,
		severity: "critical",
		exceptionType: "KeyError",
		exceptionMessage: "",
		stackFrames: [],
		service: "api",
		environment: "prod",
		faultingFile: null,
		faultingFunction: null,
		...extra,
	};
}

function result(id: string, extra: Partial<RegressionGuardianResult> = {}): RegressionGuardianResult {
	return {
		incident: incident(id),
		generatedTest: null,
		isDuplicate: false,
		duplicatePath: "",
		fixtureData: {},
		...extra,
	};
}

function setStore(state: Partial<ReturnType<typeof useRegressionGuardianStore.getState>>) {
	act(() => useRegressionGuardianStore.setState(state));
}

beforeEach(() => {
	vi.clearAllMocks();
	act(() => {
		void i18n.changeLanguage("en");
	});
	useRegressionGuardianStore.setState({ phase: "idle", status: "", results: [], error: null, ...actions });
});

describe("running a scan", () => {
	it("asks for a project and keeps the scan disabled without one", () => {
		render(<RegressionGuardianDashboard />);

		expect(screen.getByText(tr("errors.noProject"))).toBeTruthy();
		expect(screen.queryByText(tr("automationHint"))).toBeNull();
		const run = screen.getByRole("button", { name: tr("actions.runScan") });
		expect(run).toHaveProperty("disabled", true);
		fireEvent.click(run);
		expect(actions.startScan).not.toHaveBeenCalled();
		expect(screen.getByText(tr("idleTitle"))).toBeTruthy();
	});

	it("scans the selected project and points to the automation rule", () => {
		render(<RegressionGuardianDashboard projectPath="/repo" />);

		expect(screen.getByText(tr("automationHint"))).toBeTruthy();
		expect(screen.queryByText(tr("errors.noProject"))).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.runScan") }));
		expect(actions.startScan).toHaveBeenCalledWith("/repo");
	});

	it("shows the scan's status while it runs and lets it be cancelled", () => {
		setStore({ phase: "scanning", status: "Reading incidents" });
		const { rerender } = render(<RegressionGuardianDashboard projectPath="/repo" />);

		expect(screen.getByText("Reading incidents")).toBeTruthy();
		expect(screen.queryByText(tr("idleTitle"))).toBeNull();
		expect(screen.queryByRole("button", { name: tr("actions.runScan") })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.cancel") }));
		expect(actions.cancelScan).toHaveBeenCalled();

		setStore({ status: "" });
		rerender(<RegressionGuardianDashboard projectPath="/repo" />);
		expect(screen.getByText(tr("actions.scanning"))).toBeTruthy();
	});

	it("says why a scan failed", () => {
		setStore({ phase: "error", error: "no incidents folder" });
		render(<RegressionGuardianDashboard projectPath="/repo" />);

		expect(screen.getByRole("alert").textContent).toBe(tr("errors.failed", { error: "no incidents folder" }));
	});

	it("says a finished scan found nothing, and resets", () => {
		setStore({ phase: "complete" });
		render(<RegressionGuardianDashboard projectPath="/repo" />);

		expect(screen.getByText(tr("emptyTitle"))).toBeTruthy();
		expect(screen.getByText(tr("noData"))).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.reset") }));
		expect(actions.reset).toHaveBeenCalled();
	});
});

describe("the incidents found", () => {
	const results = [
		result("a", {
			incident: incident("a", {
				exceptionMessage: "'user' missing",
				faultingFile: "api/users.py",
			}),
			generatedTest: {
				incidentId: "a",
				framework: "pytest",
				filePath: "tests/test_regression_a.py",
				code: "def test_a():\n    assert True",
				isDuplicate: false,
			},
		}),
		result("b", {
			incident: incident("b", { severity: "warning", exceptionType: "", source: "datadog" }),
			generatedTest: {
				incidentId: "b",
				framework: "jest",
				filePath: "b.test.ts",
				code: "it('b')",
				isDuplicate: true,
			},
			isDuplicate: true,
			duplicatePath: "tests/existing_b.test.ts",
		}),
		result("c", { incident: incident("c", { severity: "info" }) }),
	];

	it("counts the incidents, the new tests and the duplicates skipped", () => {
		setStore({ phase: "complete", results });
		render(<RegressionGuardianDashboard projectPath="/repo" />);

		const stat = (label: string) => screen.getByText(label, { selector: ".wp-stat > span" }).parentElement?.textContent;
		expect(stat(tr("stats.incidents"))).toContain("3");
		expect(stat(tr("stats.testsGenerated"))).toContain("1");
		expect(stat(tr("stats.duplicatesSkipped"))).toContain("1");
		expect(screen.getByText(tr("incidentsDetected", { count: 3 }))).toBeTruthy();
		expect(screen.queryByText(tr("emptyTitle"))).toBeNull();
	});

	it("shows each incident with its source, exception, file and severity", () => {
		setStore({ phase: "complete", results });
		render(<RegressionGuardianDashboard projectPath="/repo" />);

		expect(screen.getByText("Crash a")).toBeTruthy();
		expect(screen.getByText("sentry · KeyError · api/users.py")).toBeTruthy();
		expect(screen.getByText("'user' missing")).toBeTruthy();
		expect(screen.getByText(`datadog · ${tr("unknownException")}`)).toBeTruthy();
		expect(screen.getByText(tr("severities.critical"))).toBeTruthy();
		expect(screen.getByText(tr("severities.warning"))).toBeTruthy();
		expect(screen.getByText(tr("severities.info"))).toBeTruthy();
	});

	it("shows the generated test, a duplicate with the test it repeats, and an incident without test", () => {
		setStore({ phase: "complete", results });
		render(<RegressionGuardianDashboard projectPath="/repo" />);

		expect(screen.getByText(tr("frameworks.pytest"))).toBeTruthy();
		expect(screen.getByText("tests/test_regression_a.py")).toBeTruthy();
		expect(screen.getByText(/def test_a\(\)/)).toBeTruthy();
		expect(screen.getByText(tr("duplicate")).closest("[title]")?.getAttribute("title")).toBe(
			"tests/existing_b.test.ts",
		);
		expect(screen.queryByText("b.test.ts")).toBeNull();
		expect(screen.getByText(tr("noTest"))).toBeTruthy();
		expect(screen.getAllByText(tr("viewTest"), { exact: false })).toHaveLength(1);
	});

	it("names a severity or framework it does not know as it came", () => {
		setStore({
			phase: "complete",
			results: [
				result("d", {
					incident: incident("d", { severity: "fatal" as Incident["severity"] }),
					generatedTest: {
						incidentId: "d",
						framework: "kotest" as never,
						filePath: "d.kt",
						code: "",
						isDuplicate: false,
					},
				}),
			],
		});
		render(<RegressionGuardianDashboard projectPath="/repo" />);

		expect(screen.getByText("fatal")).toBeTruthy();
		expect(screen.getByText("kotest")).toBeTruthy();
		const stat = (label: string) => screen.getByText(label, { selector: ".wp-stat > span" }).parentElement?.textContent;
		expect(stat(tr("stats.duplicatesSkipped"))).toContain("0");
	});

	it("gives no hint on a duplicate whose existing test has no path", () => {
		setStore({ phase: "complete", results: [result("e", { isDuplicate: true })] });
		render(<RegressionGuardianDashboard projectPath="/repo" />);

		expect(screen.getByText(tr("duplicate")).closest("[title]")).toBeNull();
	});

	it("is translated", async () => {
		setStore({ phase: "complete", results });
		await act(() => i18n.changeLanguage("fr"));
		render(<RegressionGuardianDashboard projectPath="/repo" />);

		expect(screen.getByText(tr("incidentsDetected", { count: 3 }))).toBeTruthy();
		expect(tr("incidentsDetected", { count: 3 })).not.toBe(i18n.getFixedT("en")("regressionGuardian:incidentsDetected", { count: 3 }));
	});
});
