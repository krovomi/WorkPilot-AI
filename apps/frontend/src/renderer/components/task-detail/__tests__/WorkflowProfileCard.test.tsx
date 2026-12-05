/**
 * @vitest-environment jsdom
 */
/**
 * La carte du profil d'exécution : ce que le niveau d'effort fait tourner avant
 * le build, les phases sautées à leur place et pourquoi, les portes dures, et
 * la comparaison avec les autres niveaux.
 */

import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import "@testing-library/jest-dom";
import "../../../../shared/i18n";

import type { Task } from "../../../../shared/types";
import type {
	WorkflowPhasePayload,
	WorkflowProfilePayload,
} from "../../../lib/agent-tools-api";
import {
	useWorkflowProfileStore,
	workflowProfileKey,
} from "../../../stores/workflow-profile-store";
import { WorkflowProfileCard } from "../WorkflowProfileCard";

const initial = useWorkflowProfileStore.getState();

const task = {
	id: "task-1",
	specsPath: "/work/app/.specs/001",
	specId: "001",
	metadata: { provider: "anthropic" },
} as Task;
const key = workflowProfileKey({
	taskId: "task-1",
	projectDir: "/work/app",
	specDir: task.specsPath,
	specId: task.specId,
});

function phase(overrides: Partial<WorkflowPhasePayload>): WorkflowPhasePayload {
	return {
		id: "plan",
		impl: "planner",
		pack: "core",
		skill: "plan",
		description: "",
		minEffort: "low",
		hardGate: null,
		always: false,
		gate: null,
		conditional: false,
		whenGlobs: [],
		runs: true,
		dispatch: "inline",
		degradedFrom: null,
		degradedReason: "",
		skipReason: null,
		deterministic: false,
		fallback: null,
		irreversible: false,
		substitutedFrom: null,
		substitutionReason: "",
		...overrides,
	};
}

function profile(
	overrides: Partial<WorkflowProfilePayload> = {},
): WorkflowProfilePayload {
	return {
		workflow: "feature",
		description: "",
		effort: "medium",
		provider: "anthropic",
		enabled: true,
		runCount: 2,
		missing: [],
		phases: [
			phase({ id: "plan", hardGate: "spec gate" }),
			phase({
				id: "code",
				impl: "coder",
				dispatch: "subagent-per-task",
				degradedFrom: "parallel",
				degradedReason: "the provider has no subagents",
				substitutedFrom: "fast-coder",
				substitutionReason: "not installed",
				whenGlobs: ["src/**"],
				whenTask: ["kind == feature"],
				gate: "human",
				irreversible: true,
			}),
			phase({ id: "lint", deterministic: true, dispatch: "my-own" }),
			phase({
				id: "review",
				runs: false,
				skipReason: "effort",
				minEffort: "high",
			}),
			phase({ id: "e2e", runs: false, skipReason: "untouched" }),
			phase({
				id: "docs",
				runs: false,
				skipReason: "task",
				whenTask: ["kind == docs", "size == large"],
			}),
			phase({ id: "audit", runs: false, skipReason: "task" }),
			phase({ id: "bench", runs: false }),
		],
		levels: [
			{ effort: "low", phaseIds: [], count: 2 },
			{ effort: "medium", phaseIds: [], count: 3 },
			{ effort: "high", phaseIds: [], count: 5 },
			{ effort: "ultrathink", phaseIds: [], count: 3 },
		],
		...overrides,
	};
}

/** A level button reads its name and, right after it, what it changes. */
function level(name: string, change: string) {
	return (accessible: string) => accessible === `${name}${change}`;
}

let load: ReturnType<typeof vi.fn<(...args: unknown[]) => Promise<void>>>;
let clear: ReturnType<typeof vi.fn<(...args: unknown[]) => void>>;

function setEntry(entry: Record<string, unknown>) {
	useWorkflowProfileStore.setState({
		byTask: {
			[key]: { profile: null, loading: false, error: null, previewEffort: null, ...entry },
		} as never,
	});
}

beforeEach(() => {
	load = vi.fn<(...args: unknown[]) => Promise<void>>().mockResolvedValue(undefined);
	clear = vi.fn<(...args: unknown[]) => void>();
	useWorkflowProfileStore.setState({ load, clear });
});
afterEach(() => useWorkflowProfileStore.setState(initial, true));

describe("WorkflowProfileCard", () => {
	it("needs a project to resolve anything", () => {
		const { container } = render(<WorkflowProfileCard task={task} />);
		expect(container).toBeEmptyDOMElement();
		expect(load).not.toHaveBeenCalled();
	});

	it("loads the profile for the task and lets go of it when it leaves", () => {
		const { container, unmount } = render(
			<WorkflowProfileCard task={task} projectPath="/work/app" />,
		);
		expect(container).toBeEmptyDOMElement();
		expect(load).toHaveBeenCalledWith({
			taskId: "task-1",
			specDir: task.specsPath,
			projectDir: "/work/app",
			specId: "001",
			provider: "anthropic",
		});
		unmount();
		expect(clear).toHaveBeenCalledWith(key);
	});

	it("says it is resolving, then why it could not", () => {
		setEntry({ loading: true });
		const { rerender } = render(
			<WorkflowProfileCard task={task} projectPath="/work/app" />,
		);
		expect(screen.getByText("Resolving the workflow…")).toBeInTheDocument();

		setEntry({ error: "spec not found" });
		rerender(<WorkflowProfileCard task={task} projectPath="/work/app" />);
		expect(
			screen.getByText("Could not resolve the workflow: spec not found"),
		).toBeInTheDocument();
	});

	it("sums up the level, then lists every phase with its reason", () => {
		setEntry({ profile: profile() });
		render(<WorkflowProfileCard task={task} projectPath="/work/app" />);

		expect(screen.getByText("feature")).toBeInTheDocument();
		expect(screen.getByText("3 of 8 phases")).toBeInTheDocument();
		expect(screen.queryByText("Preview")).not.toBeInTheDocument();
		expect(screen.queryByText("plan")).not.toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Show the pipeline" }));

		expect(screen.getByText("Never skipped — spec gate")).toBeInTheDocument();
		expect(screen.getByText("subagent per task")).toBeInTheDocument();
		expect(
			screen.getByText("Asked for parallel; the provider has no subagents"),
		).toBeInTheDocument();
		expect(
			screen.getByText("Stands in for fast-coder: not installed"),
		).toBeInTheDocument();
		expect(screen.getByText("Only when src/** change")).toBeInTheDocument();
		expect(
			screen.getByText("Only on a task where kind == feature"),
		).toBeInTheDocument();
		expect(screen.getByText("Stops for approval")).toBeInTheDocument();
		expect(screen.getByText("Irreversible")).toBeInTheDocument();
		expect(screen.getByText("No API call")).toBeInTheDocument();
		// A dispatch mode the app has no words for is shown as is.
		expect(screen.getByText("my-own")).toBeInTheDocument();
		expect(
			screen.getByText("needs effort high or above"),
		).toBeInTheDocument();
		expect(screen.getByText("no matching files changed")).toBeInTheDocument();
		expect(
			screen.getByText("not this task — needs kind == docs, size == large"),
		).toBeInTheDocument();
		expect(screen.getByText("not this task — needs")).toBeInTheDocument();
		expect(screen.getByText("bench")).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Hide the pipeline" }));
		expect(screen.queryByText("bench")).not.toBeInTheDocument();
	});

	it("compares the levels and previews one without changing the task", () => {
		setEntry({ profile: profile() });
		const { rerender } = render(
			<WorkflowProfileCard task={task} projectPath="/work/app" />,
		);
		fireEvent.click(screen.getByRole("button", { name: "Show the pipeline" }));

		expect(screen.getByRole("button", { name: level("medium", "current") })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: level("low", "−1 phase") })).toBeInTheDocument();
		expect(screen.getByRole("button", { name: level("high", "+2 phases") })).toBeInTheDocument();
		expect(
			screen.getByRole("button", { name: level("ultrathink", "same phases") }),
		).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: level("high", "+2 phases") }));
		expect(load).toHaveBeenLastCalledWith(
			expect.objectContaining({ taskId: "task-1", effort: "high" }),
		);

		setEntry({ profile: profile({ effort: "high" }), previewEffort: "high" });
		rerender(<WorkflowProfileCard task={task} projectPath="/work/app" />);
		expect(screen.getByText("Preview")).toBeInTheDocument();
		fireEvent.click(
			screen.getByRole("button", { name: "Back to this task's level" }),
		);
		expect(load).toHaveBeenLastCalledWith(
			expect.objectContaining({ effort: undefined }),
		);
	});

	it("counts from zero when the task's level is not in the comparison", () => {
		setEntry({
			profile: profile({
				effort: "custom",
				levels: [{ effort: "low", phaseIds: [], count: 2 }],
			}),
		});
		render(<WorkflowProfileCard task={task} projectPath="/work/app" />);
		fireEvent.click(screen.getByRole("button", { name: "Show the pipeline" }));
		expect(screen.getByRole("button", { name: level("low", "+2 phases") })).toBeInTheDocument();
	});

	it("warns when the engine is off or a phase is not installed", () => {
		setEntry({
			profile: profile({
				enabled: false,
				provider: null,
				levels: undefined,
				missing: [
					{ phaseId: "lint", impl: "linter", pack: "qa", reason: "absent" },
					{ phaseId: "e2e", impl: "pw", pack: "qa", reason: "absent" },
				],
			}),
		});
		render(<WorkflowProfileCard task={task} projectPath="/work/app" />);

		expect(screen.getByText("The workflow engine is off")).toBeInTheDocument();
		expect(screen.getByText("not set")).toBeInTheDocument();
		expect(screen.getByText("Not installed")).toBeInTheDocument();
		expect(
			screen.getByText(/2 phases name implementations this checkout/),
		).toBeInTheDocument();

		fireEvent.click(screen.getByRole("button", { name: "Show the pipeline" }));
		expect(screen.queryByText("What each level buys")).not.toBeInTheDocument();
	});
});
