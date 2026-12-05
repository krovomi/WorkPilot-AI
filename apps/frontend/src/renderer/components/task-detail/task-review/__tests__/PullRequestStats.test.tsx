/**
 * @vitest-environment jsdom
 */
/** The pull request in place of a worktree: its counts, branches, state, and a link to it. */

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../../shared/i18n";
import type { PRData } from "../../../../../shared/types";
import { PullRequestStats } from "../PullRequestStats";

function pr(parts: Partial<PRData>): PRData {
	return {
		url: "https://github.com/o/r/pull/7",
		state: "open",
		source_branch: "workpilot/007",
		target_branch: "develop",
		changed_files: 3,
		additions: 12,
		deletions: 4,
		mergeable: true,
		...parts,
	} as PRData;
}

afterEach(() => {
	vi.unstubAllGlobals();
});

describe("PullRequestStats", () => {
	it("shows the counts, branches and state, and opens the pull request", () => {
		const open = vi.fn();
		vi.stubGlobal("open", open);
		render(<PullRequestStats prData={pr({})} />);
		expect(screen.getByText("3")).toBeInTheDocument();
		expect(screen.getByText("12")).toBeInTheDocument();
		expect(screen.getByText("4")).toBeInTheDocument();
		expect(screen.getByText("workpilot/007")).toBeInTheDocument();
		expect(screen.getByText("develop")).toBeInTheDocument();
		expect(screen.getByText("Open")).toBeInTheDocument();
		expect(screen.queryByText(/Cannot be merged/)).toBeNull();
		fireEvent.click(screen.getByRole("button"));
		expect(open).toHaveBeenCalledWith("https://github.com/o/r/pull/7", "_blank");
	});

	it("reads missing counts as zero and says when the pull request cannot merge", () => {
		render(
			<PullRequestStats
				prData={pr({
					state: "closed",
					changed_files: undefined,
					additions: undefined,
					deletions: undefined,
					mergeable: false,
				} as unknown as Partial<PRData>)}
			/>,
		);
		expect(screen.getAllByText("0")).toHaveLength(3);
		expect(screen.getByText("Closed")).toBeInTheDocument();
		expect(screen.getByText(/Cannot be merged/)).toBeInTheDocument();
	});

	it("does nothing on click where no window can open", () => {
		vi.stubGlobal("open", undefined);
		render(<PullRequestStats prData={pr({})} />);
		expect(() => fireEvent.click(screen.getByRole("button"))).not.toThrow();
	});
});
