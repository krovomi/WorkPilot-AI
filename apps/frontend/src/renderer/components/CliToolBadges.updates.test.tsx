/** @vitest-environment jsdom */
/**
 * The « Outils CLI » panel collects each badge's own update: the foot offers
 * « Update all » while one is out, counts them, and drops a badge's offer
 * once it says it has none (or reports the same offer twice).
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom/vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import type { CliUpdateOffer, CliUpdateReporter } from "./cli-update-all";

const reporters: Record<string, CliUpdateReporter> = {};

function Stub({ id, onUpdateChange }: { id: string; onUpdateChange?: CliUpdateReporter }) {
	if (onUpdateChange) reporters[id] = onUpdateChange;
	return <div data-testid="cli-badge">{id}</div>;
}

vi.mock("./ClaudeCodeStatusBadge", () => ({
	ClaudeCodeStatusBadge: (p: { onUpdateChange?: CliUpdateReporter }) => <Stub id="claude-code" {...p} />,
}));
vi.mock("./CopilotCliStatusBadge", () => ({
	CopilotCliStatusBadge: (p: { onUpdateChange?: CliUpdateReporter }) => <Stub id="copilot" {...p} />,
}));
vi.mock("./CodexCliStatusBadge", () => ({
	CodexCliStatusBadge: (p: { onUpdateChange?: CliUpdateReporter }) => <Stub id="codex" {...p} />,
}));
vi.mock("./HermesStatusBadge", () => ({
	HermesStatusBadge: (p: { onUpdateChange?: CliUpdateReporter }) => <Stub id="hermes" {...p} />,
}));
vi.mock("./ReaStatusBadge", () => ({
	ReaStatusBadge: () => <Stub id="rea" />,
}));
vi.mock("./AgentCliStatusBadge", () => ({
	AgentCliStatusBadge: (p: { tool: string; onUpdateChange?: CliUpdateReporter }) => (
		<Stub id={p.tool} onUpdateChange={p.onUpdateChange} />
	),
}));

import { CliToolBadges } from "./CliToolBadges";

afterEach(cleanup);

const offer = (): CliUpdateOffer => ({ run: vi.fn(async () => undefined), isUpdating: false });

describe("CliToolBadges, updates", () => {
	it("offers « Update all » while a badge has an update, and drops it when the badge has none", () => {
		render(<CliToolBadges isCollapsed={false} onNavigateToTerminals={vi.fn()} />);
		expect(screen.queryByTestId("cli-update-all")).not.toBeInTheDocument();

		const codex = offer();
		act(() => reporters.codex(codex));
		act(() => reporters.copilot(offer()));
		expect(screen.getByTestId("cli-update-all")).toHaveTextContent("2");

		// The same offer twice changes nothing; none for a badge without one neither.
		act(() => reporters.codex(codex));
		act(() => reporters.hermes(null));
		expect(screen.getByTestId("cli-update-all")).toHaveTextContent("2");

		act(() => reporters.codex(null));
		act(() => reporters.copilot(null));
		expect(screen.queryByTestId("cli-update-all")).not.toBeInTheDocument();
	});
});
