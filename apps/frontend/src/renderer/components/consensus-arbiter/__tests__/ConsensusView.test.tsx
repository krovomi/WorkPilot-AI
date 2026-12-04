/**
 * @vitest-environment jsdom
 */
/**
 * The consensus arbiter page: an arbitration run, cancelled and reset, then
 * the agents' disagreements counted, each with the opinions, the strategy
 * that settled it and the resolution, or the conflicts left to a human.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import i18n from "../../../../shared/i18n";
import type { Conflict, ConsensusResult } from "../../../../shared/types/consensus-arbiter";
import { useConsensusArbiterStore } from "../../../stores/consensus-arbiter-store";
import { ConsensusView } from "../ConsensusView";

const tr = (key: string, options?: Record<string, unknown>) => i18n.t(`consensusArbiter:${key}`, options);
const actions = { startScan: vi.fn(), cancelScan: vi.fn(), reset: vi.fn() };

function conflict(topic: string, extra: Partial<Conflict> = {}): Conflict {
	return {
		topic,
		severity: "high",
		resolved: true,
		resolution: "Cache with a 5 minute TTL",
		strategyUsed: "domain_authority",
		opinions: [
			{ agentName: "perf-agent", domain: "performance", recommendation: "Cache the query", confidence: 0.9, reasoning: "", affectedFiles: [] },
			{ agentName: "sec-agent", domain: "security", recommendation: "Never cache tokens", confidence: 0.75, reasoning: "", affectedFiles: [] },
		],
		...extra,
	};
}

function result(extra: Partial<ConsensusResult> = {}): ConsensusResult {
	return {
		conflicts: [
			conflict("Caching the session"),
			conflict("Index on users.email", { severity: "low", resolved: false, resolution: "", strategyUsed: null }),
		],
		resolvedCount: 1,
		escalatedCount: 1,
		consensusSummary: "One conflict needs you",
		allResolved: false,
		...extra,
	};
}

function setStore(state: Partial<ReturnType<typeof useConsensusArbiterStore.getState>>) {
	act(() => useConsensusArbiterStore.setState(state));
}

beforeEach(() => {
	vi.clearAllMocks();
	act(() => {
		void i18n.changeLanguage("en");
	});
	useConsensusArbiterStore.setState({ phase: "idle", status: "", result: null, error: null, ...actions });
});

describe("running an arbitration", () => {
	it("asks for a project and keeps the run disabled without one", () => {
		render(<ConsensusView />);

		expect(screen.getByText(tr("errors.noProject"))).toBeTruthy();
		const run = screen.getByRole("button", { name: tr("actions.runScan") });
		expect(run).toHaveProperty("disabled", true);
		fireEvent.click(run);
		expect(actions.startScan).not.toHaveBeenCalled();
	});

	it("arbitrates the selected project", () => {
		render(<ConsensusView projectPath="/repo" />);

		expect(screen.queryByText(tr("errors.noProject"))).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.runScan") }));
		expect(actions.startScan).toHaveBeenCalledWith("/repo");
	});

	it("shows its status while it runs and lets it be cancelled", () => {
		setStore({ phase: "scanning", status: "Asking 4 agents" });
		const { rerender } = render(<ConsensusView projectPath="/repo" />);

		expect(screen.getByText("Asking 4 agents")).toBeTruthy();
		expect(screen.queryByRole("button", { name: tr("actions.runScan") })).toBeNull();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.cancel") }));
		expect(actions.cancelScan).toHaveBeenCalled();

		setStore({ status: "" });
		rerender(<ConsensusView projectPath="/repo" />);
		expect(screen.getByText(tr("actions.scanning"))).toBeTruthy();
	});

	it("says why an arbitration failed, in the app's language", () => {
		setStore({ phase: "error", error: "no agent reports" });
		render(<ConsensusView projectPath="/repo" />);

		expect(screen.getByRole("alert").textContent).toBe(tr("errors.failed", { error: "no agent reports" }));
	});

	it("says a finished arbitration found no conflict, and resets", () => {
		setStore({ phase: "complete", result: result({ conflicts: [] }) });
		render(<ConsensusView projectPath="/repo" />);

		expect(screen.getByText(tr("noData"))).toBeTruthy();
		fireEvent.click(screen.getByRole("button", { name: tr("actions.reset") }));
		expect(actions.reset).toHaveBeenCalled();
	});
});

describe("the conflicts arbitrated", () => {
	it("counts the disagreements, the agreements and those escalated, and what needs a human", () => {
		setStore({ phase: "complete", result: result() });
		render(<ConsensusView projectPath="/repo" />);

		expect(screen.getByText(tr("counts", { disagreements: 2, agreements: 1, escalated: 1 }))).toBeTruthy();
		expect(screen.getByText(`⚠️ ${tr("humanDecision", { count: 1 })}`)).toBeTruthy();
		expect(screen.getByText("One conflict needs you")).toBeTruthy();
	});

	it("shows each conflict's opinions, the strategy that settled it and its resolution", () => {
		setStore({ phase: "complete", result: result() });
		render(<ConsensusView projectPath="/repo" />);

		const settled = screen.getByText("Caching the session").closest(".rounded-lg") as HTMLElement;
		expect(settled.className).toContain("text-orange-400");
		expect(settled.textContent).toContain(tr("strategies.domain_authority"));
		expect(settled.textContent).toContain(tr("resolved"));
		expect(settled.textContent).toContain(`perf-agent${tr("domains.performance")}Cache the query90%`);
		expect(settled.textContent).toContain("75%");
		expect(settled.textContent).toContain("→ Cache with a 5 minute TTL");

		const open = screen.getByText("Index on users.email").closest(".rounded-lg") as HTMLElement;
		expect(open.textContent).toContain(tr("pending"));
		expect(open.textContent).not.toContain("→");
	});

	it("says all is settled, without a summary", () => {
		setStore({
			phase: "complete",
			result: result({ conflicts: [conflict("Caching the session")], escalatedCount: 0, allResolved: true, consensusSummary: "" }),
		});
		render(<ConsensusView projectPath="/repo" />);

		expect(screen.getByText(`✅ ${tr("allConflictsResolved")}`)).toBeTruthy();
		expect(screen.queryByText(/need a human/)).toBeNull();
	});

	it("names an unknown strategy or domain as it came", () => {
		const odd = conflict("Odd", { strategyUsed: "coin_flip" as never });
		odd.opinions = [{ ...odd.opinions[0], domain: "legal" as never }];
		setStore({ phase: "complete", result: result({ conflicts: [odd] }) });
		render(<ConsensusView projectPath="/repo" />);

		expect(screen.getByText("coin flip")).toBeTruthy();
		expect(screen.getByText("legal")).toBeTruthy();
	});

	it("is translated, with French plurals", async () => {
		setStore({ phase: "complete", result: result({ escalatedCount: 2 }) });
		await act(() => i18n.changeLanguage("fr"));
		render(<ConsensusView projectPath="/repo" />);

		expect(screen.getByText("⚠️ 2 conflits attendent une décision humaine")).toBeTruthy();
		expect(screen.getByText(/autorité du domaine/)).toBeTruthy();
	});
});
