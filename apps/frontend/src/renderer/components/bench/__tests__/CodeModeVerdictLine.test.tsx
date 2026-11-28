/** The bench run's code mode line: shown only for a run that measured code mode. */
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { BenchManifest } from "../../../../shared/types/bench";
import { CodeModeVerdictLine } from "../CodeModeVerdictLine";

const arm = { provider: "openai", model: "g", effort: "high" };

function run(engines: BenchManifest["engines"]): BenchManifest {
	return { runId: "r", createdAt: "", phase: "done", engines, cases: [], builds: [] };
}

describe("CodeModeVerdictLine", () => {
	it("says nothing about a run without a code mode arm", () => {
		const { container } = render(<CodeModeVerdictLine run={run([{ ...arm, id: "v1" }])} />);
		expect(container).toBeEmptyDOMElement();
	});

	it("titles a run that measured code mode, even before a card was judged in both arms", () => {
		render(
			<CodeModeVerdictLine
				run={run([
					{ ...arm, id: "v1" },
					{ ...arm, id: "v2", codeMode: "on" },
				])}
			/>,
		);
		expect(screen.getByText(/code mode/i)).toBeInTheDocument();
	});
});
