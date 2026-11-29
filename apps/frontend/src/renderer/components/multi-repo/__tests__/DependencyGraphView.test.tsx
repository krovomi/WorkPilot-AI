/**
 * @vitest-environment jsdom
 */
/**
 * The dependency graph of a multi-repo run: one node per repository, in the
 * run's order when it has one, coloured by its state with the progress of a
 * repository under way, and an arrow per dependency (dashed for an API).
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it } from "vitest";
import i18n from "../../../../shared/i18n";
import type { RepoDependencyGraph, RepoExecutionState } from "../../../../shared/types";
import { DependencyGraphView } from "../DependencyGraphView";

const tr = (key: string) => i18n.t(key);

const graph = {
	nodes: ["org/api", "org/web", "org/a-very-long-repository-name"],
	edges: [
		{ source: "org/web", target: "org/api", type: "api" },
		{ source: "org/api", target: "org/a-very-long-repository-name", type: "package" },
		{ source: "org/web", target: "org/gone", type: "package" },
	],
} as unknown as RepoDependencyGraph;

const states = [
	{ repo: "org/api", status: "coding", progress: 42.4 },
	{ repo: "org/web", status: "completed", progress: 100 },
] as unknown as RepoExecutionState[];

beforeEach(async () => {
	await i18n.changeLanguage("en");
});

describe("DependencyGraphView", () => {
	it("draws each repository with its state, and each dependency", () => {
		const { container } = render(<DependencyGraphView graph={graph} executionOrder={[]} repoStates={states} />);
		expect(screen.getByText(tr("multiRepo:graph.title"))).toBeInTheDocument();
		expect(screen.getByText("api")).toBeInTheDocument();
		expect(screen.getByText("a-very-long-re...")).toBeInTheDocument();
		expect(screen.getByText(`${tr("multiRepo:repoStatus.coding")} 42%`)).toBeInTheDocument();
		expect(screen.getByText(tr("multiRepo:repoStatus.completed"))).toBeInTheDocument();
		expect(screen.getByText(tr("multiRepo:repoStatus.pending"))).toBeInTheDocument();
		// A dependency on a repository outside the graph draws nothing.
		const lines = container.querySelectorAll("line");
		expect(lines).toHaveLength(2);
		expect(lines[0]).toHaveAttribute("stroke-dasharray", "5,3");
		expect(lines[1]).not.toHaveAttribute("stroke-dasharray");
		// Only the repository under way has a progress bar.
		expect(container.querySelectorAll("rect")).toHaveLength(4);
		expect(screen.queryByText(new RegExp(tr("multiRepo:graph.executionOrder")))).toBeNull();
	});

	it("follows the run's order and lists it", () => {
		const { container } = render(
			<DependencyGraphView graph={graph} executionOrder={["org/api", "org/web", "org/x", "org/y", "org/z"]} repoStates={[]} />,
		);
		expect(screen.getByText(new RegExp(tr("multiRepo:graph.executionOrder")))).toBeInTheDocument();
		expect(screen.getAllByText("→")).toHaveLength(4);
		// Four per row: five repositories take two rows.
		expect(container.querySelector("svg")).toHaveAttribute("height", String(2 * (48 + 80) + 80));
	});

	it("says there is no repository", () => {
		render(<DependencyGraphView graph={{ nodes: [], edges: [] } as unknown as RepoDependencyGraph} executionOrder={[]} repoStates={[]} />);
		expect(screen.getByText(tr("multiRepo:graph.noRepos"))).toBeInTheDocument();
	});
});
