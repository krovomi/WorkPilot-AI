/** @vitest-environment jsdom */
/**
 * BestOfNArbiterPanel, the rest of the verdicts: no arbiter yet, an arbiter
 * that could not be reached, equivalent approaches, a merge or risks naming a
 * variant the run no longer has, a question the main process refused, and a
 * track record that could not be read.
 */
import "@testing-library/jest-dom/vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "../../../../shared/i18n";
import type { BestOfNArbiter, BestOfNState } from "../../../../shared/types";
import { BestOfNArbiterPanel } from "../BestOfNArbiterPanel";

const engineA = { provider: "anthropic", model: "model-a", effort: "high" } as never;

function stateWith(arbiter?: BestOfNArbiter): BestOfNState {
	return {
		parent: "001-login",
		phase: "ranked",
		createdAt: "x",
		variants: [{ index: 1, specId: "001-login-bon1", engine: engineA, exitCode: 0 }],
		arbiter,
	};
}

const api = {
	arbitrateBestOfN: vi.fn(),
	challengeBestOfN: vi.fn(),
	getBestOfNArbiterMetrics: vi.fn(),
};
const original = globalThis.electronAPI;
const call = vi.fn(async (action: () => Promise<{ success: boolean }>) => (await action()).success);

function show(arbiter?: BestOfNArbiter, busy = false) {
	return render(<BestOfNArbiterPanel taskId="001-login" state={stateWith(arbiter)} busy={busy} call={call} />);
}

beforeEach(() => {
	vi.clearAllMocks();
	(globalThis as { electronAPI?: unknown }).electronAPI = api;
});
afterEach(() => {
	cleanup();
	(globalThis as { electronAPI?: unknown }).electronAPI = original;
});

describe("BestOfNArbiterPanel", () => {
	it("renders nothing before the arbiter has a say", () => {
		expect(show().container).toBeEmptyDOMElement();
	});

	it.each([
		["with its reason", "timeout", "The arbiter could not be reached (timeout). Check its model in Settings, then ask again."],
		["without one", undefined, "The arbiter could not be reached (). Check its model in Settings, then ask again."],
	])("says the arbiter could not be reached %s", (_label, reason, text) => {
		show({ status: "unavailable", reason } as BestOfNArbiter);
		expect(screen.getByText(text)).toBeInTheDocument();
		expect(screen.getByRole("button", { name: "Ask the arbiter" })).toBeEnabled();
		expect(screen.queryByText("Ask again")).toBeNull();
	});

	it("does not offer to ask when there is nothing to arbitrate", () => {
		show({
			status: "skipped",
			divergence: { needed: false, reason: "single_candidate", pairs: [], max: 0, threshold: 0.3 },
		} as unknown as BestOfNArbiter);
		expect(screen.getByText("Fewer than two variants finished: there is nothing to arbitrate.")).toBeInTheDocument();
		expect(screen.queryByRole("button", { name: "Ask the arbiter" })).toBeNull();
	});

	it("keeps a variant it cannot name by its id, and says the approaches are equivalent", () => {
		show({
			status: "done",
			choice: "001-login-bon9",
			equivalent: true,
			risks: { "001-login-bon1": [], "001-login-bon7": ["Drops the audit log"] },
		} as BestOfNArbiter);
		expect(screen.getByText("Recommends 001-login-bon9")).toBeInTheDocument();
		expect(screen.getByText("The approaches are equivalent: the simplest one is kept.")).toBeInTheDocument();
		expect(screen.getByText("Risks of 001-login-bon7")).toBeInTheDocument();
		expect(screen.queryByText(/Risks of #1/)).toBeNull();
		// No engine named: no bias warning, no engine line.
		expect(screen.queryByText(/may favour/)).toBeNull();
	});

	it("shows an empty merge table when the arbiter listed no file", () => {
		const { container } = show({ status: "needs_human", choice: "merge" } as BestOfNArbiter);
		expect(screen.getByText(/Recommends a merge/)).toBeInTheDocument();
		expect(container.querySelectorAll("tbody tr")).toHaveLength(0);
	});

	it("names the arbiter's provider alone when it has no model", () => {
		show({ status: "invalid", engine: { provider: "ollama" } } as BestOfNArbiter);
		expect(screen.getByText(/ollama/)).toBeInTheDocument();
	});

	it("keeps a question the main process refused", async () => {
		api.challengeBestOfN.mockResolvedValue({ success: false, error: "busy" });
		show({ status: "done", choice: "001-login-bon1" } as BestOfNArbiter);
		const box = screen.getByLabelText("Question the verdict");
		fireEvent.change(box, { target: { value: "Why?" } });
		fireEvent.click(screen.getByRole("button", { name: "Send" }));
		await waitFor(() => expect(api.challengeBestOfN).toHaveBeenCalledWith("001-login", "Why?"));
		expect(box).toHaveValue("Why?");
	});

	it("holds the question and the buttons while a step runs", () => {
		show({ status: "done", choice: "001-login-bon1" } as BestOfNArbiter, true);
		expect(screen.getByLabelText("Question the verdict")).toBeDisabled();
		expect(screen.getByRole("button", { name: "Ask again" })).toBeDisabled();
	});

	it.each([
		["could not be read", { success: false, error: "no project" }],
		["came back without data", { success: true }],
		["is empty", { success: true, data: [] }],
	])("says there is no track record when it %s", async (_label, answer) => {
		api.getBestOfNArbiterMetrics.mockResolvedValue(answer);
		show({ status: "invalid" } as BestOfNArbiter);
		fireEvent.click(screen.getByRole("button", { name: "Track record" }));
		expect(await screen.findByText("No arbitrated run has been closed yet in this project.")).toBeInTheDocument();
		expect(api.getBestOfNArbiterMetrics).toHaveBeenCalledWith("001-login");
	});
});
