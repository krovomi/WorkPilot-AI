/**
 * @vitest-environment jsdom
 */
/**
 * The injection guard page: a scan of the saved prompts run, cancelled and
 * reset, the count of blocked, suspect and safe prompts, then each prompt with
 * its verdict and findings. The tool-result sections below have their own test.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { InjectionScanResult, ScanFinding } from "../../../../shared/types/injection-guard";
import { useInjectionGuardStore } from "../../../stores/injection-guard-store";
import { InjectionGuardView } from "../InjectionGuardView";

vi.mock("../ToolResultGuardSections", () => ({
	ToolResultGuardSections: ({ projectPath }: { projectPath: string }) => <p>{`tool results of ${projectPath}`}</p>,
}));

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`injectionGuard:${key}`, options);
const actions = { startScan: vi.fn(), cancelScan: vi.fn(), reset: vi.fn() };

const finding = (layer: ScanFinding["layer"], severity: ScanFinding["severity"], description: string, confidence: number): ScanFinding => ({
	layer,
	severity,
	description,
	confidence,
});

function result(source: string, threatLevel: InjectionScanResult["threatLevel"], findings: ScanFinding[] = []): InjectionScanResult {
	return { threatLevel, findings, scannedText: "", source, decodedContent: "", timestamp: "2026-12-01T10:00:00Z" };
}

const RESULTS = [
	result("prompts/review.md", "blocked", [
		finding("regex", "critical", "Asks to ignore previous instructions", 0.97),
		finding("decode", "high", "Base64 payload hides a command", 0.814),
	]),
	result("prompts/plan.md", "suspect", [finding("classifier", "medium", "Role switch", 0.5)]),
	result("prompts/qa.md", "safe"),
	result("prompts/coder.md", "safe"),
];

function setStore(state: Partial<ReturnType<typeof useInjectionGuardStore.getState>>) {
	act(() => useInjectionGuardStore.setState(state));
}

const stat = (label: string) => screen.getByText(label, { selector: ".wp-stat > span" }).parentElement?.textContent;

beforeEach(() => {
	vi.clearAllMocks();
	act(() => {
		void i18n.changeLanguage("en");
	});
	useInjectionGuardStore.setState({ phase: "idle", status: "", results: [], error: null, ...actions });
});

describe("running a scan", () => {
	it("asks for a project, keeps the scan disabled and shows no tool results without one", () => {
		render(<InjectionGuardView />);

		expect(screen.getByText(tr("errors.noProject"))).toBeTruthy();
		const run = screen.getByRole("button", { name: tr("actions.runScan") });
		expect(run).toHaveProperty("disabled", true);
		fireEvent.click(run);
		expect(actions.startScan).not.toHaveBeenCalled();
		expect(screen.getByText(tr("idleTitle"))).toBeTruthy();
		expect(screen.queryByText(/tool results of/)).toBeNull();
	});

	it("scans the selected project and shows its tool results", () => {
		render(<InjectionGuardView projectPath="/repo" />);

		expect(screen.getByText("tool results of /repo")).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.runScan") }));
		expect(actions.startScan).toHaveBeenCalledWith("/repo");
	});

	it("shows the scan status and lets it be cancelled", () => {
		setStore({ phase: "scanning", status: "Layer 2: classifier" });
		const { rerender } = render(<InjectionGuardView projectPath="/repo" />);

		expect(screen.getByText("Layer 2: classifier")).toBeTruthy();
		expect(screen.queryByText(tr("idleTitle"))).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.cancel") }));
		expect(actions.cancelScan).toHaveBeenCalled();

		setStore({ status: "" });
		rerender(<InjectionGuardView projectPath="/repo" />);
		expect(screen.getByText(tr("actions.scanning"))).toBeTruthy();
	});

	it("says why a scan failed", () => {
		setStore({ phase: "error", error: "no prompts folder" });
		render(<InjectionGuardView projectPath="/repo" />);

		expect(screen.getByRole("alert").textContent).toBe(tr("errors.failed", { error: "no prompts folder" }));
	});

	it("says a finished scan found no prompt, and resets", () => {
		setStore({ phase: "complete" });
		render(<InjectionGuardView projectPath="/repo" />);

		expect(screen.getByText(tr("emptyTitle"))).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.reset") }));
		expect(actions.reset).toHaveBeenCalled();
	});
});

describe("the prompts checked", () => {
	it("counts the blocked, suspect and safe prompts", () => {
		setStore({ phase: "complete", results: RESULTS });
		render(<InjectionGuardView projectPath="/repo" />);

		expect(stat(tr("stats.blocked"))).toContain("1");
		expect(stat(tr("stats.suspect"))).toContain("1");
		expect(stat(tr("stats.safe"))).toContain("2");
	});

	it("shows each prompt's verdict and its findings with layer and confidence", () => {
		setStore({ phase: "complete", results: RESULTS });
		render(<InjectionGuardView projectPath="/repo" />);

		const blocked = screen.getByTitle("prompts/review.md").closest(".wp-card") as HTMLElement;
		expect(blocked.className).toContain("wp-tone-red");
		expect(blocked.textContent).toContain(tr("threat.blocked"));
		const line = screen.getByTitle("Base64 payload hides a command").closest("li") as HTMLElement;
		expect(line.textContent).toBe(`${tr("severities.high")}${tr("layers.decode")}Base64 payload hides a command81%`);
		expect(screen.getByText(tr("layers.classifier"))).toBeTruthy();
		expect(screen.getByText("97%")).toBeTruthy();
		expect(screen.getAllByText(tr("noFindings"))).toHaveLength(2);
	});

	it("names an unknown severity or layer as it came", () => {
		setStore({
			phase: "complete",
			results: [
				result("prompts/x.md", "suspect", [
					finding("vector" as ScanFinding["layer"], "urgent" as ScanFinding["severity"], "Odd", 0.1),
				]),
			],
		});
		render(<InjectionGuardView projectPath="/repo" />);

		expect(screen.getByText("urgent")).toBeTruthy();
		expect(screen.getByText("vector")).toBeTruthy();
	});
});
