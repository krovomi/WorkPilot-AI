/**
 * @vitest-environment jsdom
 */
/**
 * The i18n page: run, cancel or reset a scan, then its figures, the coverage
 * of each locale (when the report has no completeness per locale), and the
 * issues found, searched, filtered by type and shown a page at a time.
 *
 * The completeness section and the issue card have their own tests.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { I18nIssue, I18nReport } from "../../../../shared/types/i18n-agent";
import { useI18nAgentStore } from "../../../stores/i18n-agent-store";
import { useProjectStore } from "../../../stores/project-store";
import { I18nReportView } from "../I18nReportView";

vi.mock("../../../hooks/useSharedAnalysisReport", () => ({ useSharedAnalysisReport: () => null }));
vi.mock("../../analyses/SharedReportNote", () => ({ SharedReportNote: () => null }));
vi.mock("../I18nCompletenessSection", () => ({
	I18nCompletenessSection: ({ local }: { local: boolean }) => <p>{`completeness local=${local}`}</p>,
}));
vi.mock("../I18nIssueCard", () => ({
	I18nIssueCard: ({ issue }: { issue: I18nIssue }) => <p data-testid="issue">{issue.message}</p>,
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(key, options);
const store = { startScan: vi.fn(), cancelScan: vi.fn(), reset: vi.fn() };

function issue(message: string, extra: Partial<I18nIssue> = {}): I18nIssue {
	return {
		issueType: "missing_key",
		severity: "warning",
		file: "src/a.ts",
		line: 1,
		key: "k",
		locale: "fr",
		message,
		suggestion: "",
		...extra,
	};
}

function report(extra: Partial<I18nReport> = {}): I18nReport {
	return {
		filesScanned: 12,
		localesCompared: ["en", "fr"],
		issues: [
			issue("Hard-coded Save", { issueType: "hardcoded_string", severity: "error", text: "Save", proposedKey: "common.save", line: 2 }),
			issue("Hard-coded Save", { issueType: "hardcoded_string", severity: "error", text: "Save", proposedKey: "common.save", line: 2 }),
			issue("Missing title", { key: "page.title", file: "src/page.tsx", line: 3 }),
			issue("Odd one", { issueType: "brand_new" as I18nIssue["issueType"], locale: "pt-BR", line: 4 }),
		],
		coverageByLocale: { fr: 95, de: 75, ja: 40 },
		summary: "",
		...extra,
	};
}

function setStore(state: Partial<ReturnType<typeof useI18nAgentStore.getState>>) {
	act(() => useI18nAgentStore.setState(state));
}

beforeEach(async () => {
	vi.clearAllMocks();
	useI18nAgentStore.setState({ phase: "idle", status: "", report: null, error: null, ...store });
	useProjectStore.setState({ projects: [{ id: "p1", name: "Shop", path: "/shop", settings: {} } as never] });
	await i18n.changeLanguage("en");
});

describe("running a scan", () => {
	it("scans the project, says it is scanning, and cancels", () => {
		render(<I18nReportView projectPath="/shop" />);
		expect(screen.getByText(tr("i18nAgent:emptyTitle"))).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("i18nAgent:actions.runScan") }));
		expect(store.startScan).toHaveBeenCalledWith("/shop");

		setStore({ phase: "scanning", status: "" });
		expect(screen.getByText(tr("i18nAgent:actions.scanning"))).toBeInTheDocument();
		setStore({ status: "Reading catalogs" });
		expect(screen.getByText("Reading catalogs")).toBeInTheDocument();
		fireEvent.click(screen.getByRole("button", { name: tr("i18nAgent:actions.cancel") }));
		expect(store.cancelScan).toHaveBeenCalled();
	});

	it("cannot scan without a project", () => {
		render(<I18nReportView />);
		expect(screen.getByText(tr("i18nAgent:errors.noProject"))).toBeInTheDocument();
		const run = screen.getByRole("button", { name: tr("i18nAgent:actions.runScan") });
		expect(run).toBeDisabled();
		fireEvent.click(run);
		expect(store.startScan).not.toHaveBeenCalled();
	});

	it("says why the scan failed", () => {
		useI18nAgentStore.setState({ phase: "error", error: "no catalogs" });
		render(<I18nReportView projectPath="/shop" />);
		expect(screen.getByRole("alert")).toHaveTextContent(tr("i18nAgent:errors.failed", { error: "no catalogs" }));
		expect(screen.queryByText(tr("i18nAgent:emptyTitle"))).toBeNull();
	});
});

describe("the report", () => {
	it("totals the issues and colours each locale's coverage", () => {
		useI18nAgentStore.setState({ phase: "complete", report: report() });
		render(<I18nReportView projectPath="/shop" />);
		expect(screen.getByText("12")).toBeInTheDocument();
		expect(screen.getAllByText(tr("i18nAgent:coverage")).length).toBeGreaterThan(0);
		for (const locale of ["fr", "de", "ja"]) expect(screen.getAllByText(locale).length).toBeGreaterThan(0);
		expect(screen.getByText("completeness local=true")).toBeInTheDocument();
		// The same string twice on a line is one card.
		expect(screen.getAllByTestId("issue")).toHaveLength(3);
		fireEvent.click(screen.getByRole("button", { name: tr("i18nAgent:actions.reset") }));
		expect(store.reset).toHaveBeenCalled();
	});

	it("leaves the coverage to the completeness section when the report has it, on a server project too", () => {
		useProjectStore.setState({ projects: [{ id: "p1", name: "Shop", path: "/shop", remote: { serverProjectId: "x" }, settings: {} } as never] });
		useI18nAgentStore.setState({
			phase: "complete",
			report: report({ completeness: [{ locale: "fr" } as never], issues: [] }),
		});
		render(<I18nReportView projectPath="/shop" />);
		expect(screen.queryAllByText(tr("i18nAgent:coverage"))).toHaveLength(0);
		expect(screen.getByText("completeness local=false")).toBeInTheDocument();
		expect(screen.getByText(tr("i18nAgent:search.noResults"))).toBeInTheDocument();
	});

	it("searches the issues by message, file, key, text, proposed key or locale", () => {
		useI18nAgentStore.setState({ phase: "complete", report: report() });
		render(<I18nReportView projectPath="/shop" />);
		const search = screen.getByLabelText(tr("i18nAgent:search.placeholder"));
		const shown = () => screen.queryAllByTestId("issue").map((el) => el.textContent);
		for (const [query, expected] of [
			["MISSING", ["Missing title"]],
			["page.tsx", ["Missing title"]],
			["page.title", ["Missing title"]],
			["save", ["Hard-coded Save"]],
			["common.", ["Hard-coded Save"]],
			["pt-br", ["Odd one"]],
		] as const) {
			fireEvent.change(search, { target: { value: query } });
			expect(shown()).toEqual(expected);
		}
		fireEvent.change(search, { target: { value: "nothing" } });
		expect(screen.getByText(tr("i18nAgent:search.noResults"))).toBeInTheDocument();
	});

	it("filters by type, naming an unknown type by its id", () => {
		useI18nAgentStore.setState({ phase: "complete", report: report() });
		render(<I18nReportView projectPath="/shop" />);
		fireEvent.click(screen.getByRole("button", { name: /brand_new/ }));
		expect(screen.getAllByTestId("issue").map((el) => el.textContent)).toEqual(["Odd one"]);
		fireEvent.click(screen.getByRole("button", { name: new RegExp(tr("i18nAgent:issueType.hardcoded_string")) }));
		expect(screen.getAllByTestId("issue").map((el) => el.textContent)).toEqual(["Hard-coded Save"]);
		fireEvent.click(screen.getByRole("button", { name: new RegExp(`^${tr("i18nAgent:allTypes")}`) }));
		expect(screen.getAllByTestId("issue")).toHaveLength(3);
	});

	it("draws two hundred cards at a time", () => {
		const many = Array.from({ length: 450 }, (_, i) => issue(`Issue ${i}`, { line: i }));
		useI18nAgentStore.setState({ phase: "complete", report: report({ issues: many, coverageByLocale: {} }) });
		render(<I18nReportView projectPath="/shop" />);
		expect(screen.getAllByTestId("issue")).toHaveLength(200);
		fireEvent.click(screen.getByRole("button", { name: tr("i18nAgent:showMore", { count: 250 }) }));
		expect(screen.getAllByTestId("issue")).toHaveLength(400);
		fireEvent.click(screen.getByRole("button", { name: tr("i18nAgent:showMore", { count: 50 }) }));
		expect(screen.getAllByTestId("issue")).toHaveLength(450);
		expect(screen.queryByRole("button", { name: /Show/ })).toBeNull();
	});
});
